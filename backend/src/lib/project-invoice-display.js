import prisma from "../config/db.js";

export function isLegacyContractInstallmentDescription(text) {
  const value = String(text || "").trim();
  if (!value) return false;
  return (
    /Contract\s+\S+.*Payment\s+\d+/i.test(value)
    || /\bCONTRACT_START\b|\bCONTRACT_COMPLETION\b/i.test(value)
    || /Payment\s+\d+\s*[·\-–]\s*\d+%/i.test(value)
  );
}

function briefSubServiceLabel(sub) {
  const name = String(sub?.name || "").trim();
  if (!name) return "";
  const qty = Math.max(1, Number(sub?.targetQuantity ?? sub?.quantity ?? 1));
  const label = name.charAt(0).toLowerCase() + name.slice(1);
  return qty > 1 ? `${qty} ${label}` : label;
}

/**
 * Build invoice Service Type + line items text from a project's registered services.
 */
export function buildProjectInvoiceDisplay(project) {
  const links = Array.isArray(project?.serviceLinks) ? project.serviceLinks : [];
  const serviceNames = [
    ...new Set(
      links
        .map((link) => String(link?.service?.serviceName || "").trim())
        .filter(Boolean),
    ),
  ];
  const serviceType = serviceNames.length === 1
    ? serviceNames[0]
    : (serviceNames.join(", ") || "Service");

  const itemParts = [];
  for (const link of links) {
    for (const sub of link.subServices || []) {
      const part = briefSubServiceLabel(sub);
      if (part) itemParts.push(part);
    }
  }
  const itemsText = itemParts.join(", ");

  return {
    serviceType,
    itemsText: itemsText || serviceType,
    serviceNames,
  };
}

export async function loadProjectForContract(contractId, projectId = null) {
  const or = [{ contractId: String(contractId) }];
  if (projectId) or.push({ id: String(projectId) });
  return prisma.project.findFirst({
    where: { archived: false, OR: or },
    orderBy: { updatedAt: "desc" },
    include: {
      serviceLinks: {
        include: {
          service: { select: { serviceName: true } },
          subServices: {
            select: {
              name: true,
              quantity: true,
              targetQuantity: true,
              description: true,
            },
          },
        },
      },
    },
  });
}

export async function projectInvoiceDisplayForContract(contractId, projectId = null) {
  const project = await loadProjectForContract(contractId, projectId);
  if (!project) return null;
  return buildProjectInvoiceDisplay(project);
}

export function shouldReplaceWithProjectInvoiceDisplay(meta, invoiceLines = []) {
  const hasContractContext = Boolean(meta?.contract_id || meta?.installment_id || meta?.contract_installment_amount);
  if (!hasContractContext) {
    const line = invoiceLines[0];
    return Boolean(line && isLegacyContractInstallmentDescription(line.description));
  }
  if (!Array.isArray(meta?.items) || meta.items.length === 0) return true;
  return meta.items.every((item) => {
    const desc = String(item?.description || "");
    const type = String(item?.service_type || "");
    if (isLegacyContractInstallmentDescription(desc)) return true;
    return (type === "Service" || !type) && isLegacyContractInstallmentDescription(desc);
  });
}

export function invoiceDisplayItemsFromProject(display, unitPrice) {
  if (!display) return null;
  const rate = Math.round(Number(unitPrice || 0) * 100) / 100;
  return [{
    service_type: display.serviceType,
    description: display.itemsText,
    qty: 1,
    quantity: 1,
    rate,
    unit_price: rate,
    is_free: rate <= 0.005,
    amount: rate,
  }];
}

export async function resolveContractInvoiceDisplayItems(invoice) {
  const lines = invoice?.customer_invoice_lines || [];
  let meta = null;
  try {
    meta = invoice?.notes ? JSON.parse(String(invoice.notes)) : null;
  } catch {
    meta = null;
  }
  if (!shouldReplaceWithProjectInvoiceDisplay(meta, lines)) return null;

  const contractId = meta?.contract_id || null;
  if (!contractId) return null;

  let projectId = null;
  const contract = await prisma.contract.findUnique({
    where: { id: String(contractId) },
    select: { projectId: true },
  });
  projectId = contract?.projectId || null;

  const display = await projectInvoiceDisplayForContract(contractId, projectId);
  if (!display) return null;

  const unitPrice = Number(
    lines[0]?.unit_price
    ?? meta?.contract_installment_amount
    ?? invoice?.amount_untaxed
    ?? 0,
  );
  return invoiceDisplayItemsFromProject(display, unitPrice);
}

export async function loadProjectInvoiceDisplaysByProjectId(projectRows) {
  const ids = [...new Set((projectRows || []).map((row) => row?.id).filter(Boolean))];
  if (!ids.length) return new Map();
  const projects = await prisma.project.findMany({
    where: { id: { in: ids } },
    include: {
      serviceLinks: {
        include: {
          service: { select: { serviceName: true } },
          subServices: {
            select: {
              name: true,
              quantity: true,
              targetQuantity: true,
              description: true,
            },
          },
        },
      },
    },
  });
  return new Map(projects.map((project) => [project.id, buildProjectInvoiceDisplay(project)]));
}