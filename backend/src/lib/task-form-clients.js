/** Clients + selectable services for Tasks Management → Create Task (standalone client tasks). */

function samePortfolio(left, right) {
  if (left == null || right == null || left === "" || right === "") return false;
  return String(left) === String(right);
}

function serviceOptionKey(entry) {
  return [
    entry.source,
    entry.projectId || "",
    entry.agreementId || "",
    entry.serviceId || "",
    entry.subServiceId || "",
    entry.label,
  ].join("|");
}

function featuresFromRaw(rawFeatures) {
  if (Array.isArray(rawFeatures)) {
    return rawFeatures.map((f) =>
      typeof f === "string" ? f : f?.name ?? f?.title ?? String(f),
    );
  }
  if (typeof rawFeatures === "string" && rawFeatures.trim()) {
    try {
      const parsed = JSON.parse(rawFeatures);
      if (Array.isArray(parsed)) {
        return parsed.map((f) =>
          typeof f === "string" ? f : f?.name ?? f?.title ?? String(f),
        );
      }
    } catch {
      return [];
    }
  }
  return [];
}

function agreementMatchesPortfolio(agreement, portfolioId) {
  if (!portfolioId) return true;
  const servicePortfolio =
    agreement?.service?.portfolioId ?? agreement?.service?.portfolio?.id ?? null;
  return samePortfolio(servicePortfolio, portfolioId);
}

function projectMatchesPortfolio(project, portfolioId) {
  if (!portfolioId) return true;
  if (samePortfolio(project.portfolioId, portfolioId)) return true;
  return (project.serviceLinks ?? []).some((link) =>
    samePortfolio(link?.service?.portfolioId, portfolioId),
  );
}

function collectAgreementServices(client, portfolioId) {
  const out = [];
  for (const agreement of client.serviceAgreements ?? []) {
    if (String(agreement.serviceStatus || "pending").toLowerCase() === "completed") continue;
    if (!agreementMatchesPortfolio(agreement, portfolioId)) continue;

    const serviceName = agreement.service?.serviceName ?? "";
    if (!serviceName) continue;
    const subServiceName = agreement.subService?.name ?? "";
    const label = subServiceName ? `${serviceName} — ${subServiceName}` : serviceName;
    const featuresList = featuresFromRaw(
      agreement.contractFeatures ?? agreement.subService?.features,
    );

    out.push({
      source: "agreement",
      agreementId: agreement.id,
      projectId: null,
      subServiceId: agreement.subServiceId ?? agreement.subService?.id ?? null,
      label,
      serviceName,
      subServiceName,
      features: featuresList,
    });
  }
  return out;
}

function collectProjectServices(client, portfolioId) {
  const out = [];
  for (const project of client.projects ?? []) {
    if (project.archived) continue;
    if (project.isDraft) continue;
    const lifecycle = String(project.lifecycleStatus || project.status || "ACTIVE").toUpperCase();
    if (lifecycle === "COMPLETED" || lifecycle === "CANCELLED") continue;
    if (!projectMatchesPortfolio(project, portfolioId)) continue;

    for (const link of project.serviceLinks ?? []) {
      const serviceName = link.service?.serviceName ?? "";
      if (!serviceName) continue;
      if (portfolioId && !samePortfolio(link.service?.portfolioId, portfolioId)
        && !samePortfolio(project.portfolioId, portfolioId)) {
        continue;
      }

      for (const sub of link.subServices ?? []) {
        const subServiceName = sub.name ?? "";
        const label = subServiceName
          ? `${serviceName} — ${subServiceName} (${project.name})`
          : `${serviceName} (${project.name})`;
        out.push({
          source: "project",
          agreementId: null,
          projectId: project.id,
          subServiceId: sub.id,
          label,
          serviceName,
          subServiceName,
          features: [],
        });
      }
    }
  }
  return out;
}

/**
 * Active services from Services Management (same rows as the Services table).
 * Default mainOnly lists one option per service (e.g. Digital Marketing), not every sub-service or project copy.
 */
export function collectCatalogServices(catalogServices, portfolioId, options = {}) {
  const mainOnly = options.mainOnly !== false;
  const out = [];
  for (const service of catalogServices ?? []) {
    if (service.isActive === false) continue;
    if (portfolioId && !samePortfolio(service.portfolioId, portfolioId)) continue;

    const serviceName = String(service.serviceName || "").trim();
    if (!serviceName) continue;
    const subs = Array.isArray(service.subService) ? service.subService : [];
    const serviceCode = String(service.serviceCode || "").trim();

    if (mainOnly) {
      out.push({
        source: "catalog",
        agreementId: null,
        projectId: null,
        serviceId: service.id,
        serviceCode: serviceCode || null,
        subServiceId: null,
        label: serviceName,
        serviceName,
        subServiceName: "",
        features: [],
      });
      continue;
    }

    if (!subs.length) {
      out.push({
        source: "catalog",
        agreementId: null,
        projectId: null,
        serviceId: service.id,
        serviceCode: serviceCode || null,
        subServiceId: null,
        label: serviceName,
        serviceName,
        subServiceName: "",
        features: [],
      });
      continue;
    }

    for (const sub of subs) {
      const subServiceName = String(sub.name || "").trim();
      if (!subServiceName) continue;
      out.push({
        source: "catalog",
        agreementId: null,
        projectId: null,
        serviceId: service.id,
        serviceCode: serviceCode || null,
        subServiceId: sub.id,
        label: `${serviceName} — ${subServiceName}`,
        serviceName,
        subServiceName,
        features: featuresFromRaw(sub.features),
      });
    }
  }
  return out;
}

export function buildTaskFormClientOptions(clients, portfolioId, catalogServices = []) {
  const normalizedPortfolio = portfolioId ? String(portfolioId) : "";
  const portfolioFilter = normalizedPortfolio || null;
  const catalogEntries = collectCatalogServices(catalogServices, portfolioFilter, { mainOnly: true });
  const catalogServiceNames = new Set(
    catalogEntries.map((entry) => entry.serviceName.toLowerCase()),
  );

  return clients
    .map((client) => {
      const pendingServices = [];
      const seen = new Set();

      const agreementEntries = collectAgreementServices(client, portfolioFilter).filter(
        (entry) => !catalogServiceNames.has(entry.serviceName.toLowerCase()),
      );

      for (const entry of [...catalogEntries, ...agreementEntries]) {
        const key = serviceOptionKey(entry);
        if (seen.has(key)) continue;
        seen.add(key);
        pendingServices.push(entry);
      }

      pendingServices.sort((a, b) => a.label.localeCompare(b.label));

      return {
        id: String(client.id),
        institution: client.institution,
        pendingServices,
      };
    })
    .filter((client) => Boolean(client.institution))
    .sort((a, b) => a.institution.localeCompare(b.institution));
}

export function taskFormClientInclude() {
  return {
    serviceAgreements: {
      where: { serviceStatus: { not: "completed" } },
      include: {
        service: { include: { portfolio: { select: { id: true, name: true } } } },
        subService: true,
      },
      orderBy: { createdAt: "desc" },
    },
    projects: {
      where: {
        archived: false,
        isDraft: false,
        lifecycleStatus: { notIn: ["COMPLETED", "CANCELLED"] },
      },
      select: {
        id: true,
        name: true,
        portfolioId: true,
        lifecycleStatus: true,
        status: true,
        archived: true,
        isDraft: true,
        serviceLinks: {
          include: {
            service: { select: { id: true, serviceName: true, portfolioId: true } },
            subServices: {
              select: { id: true, name: true, description: true },
            },
          },
        },
      },
      orderBy: { createdAt: "desc" },
    },
  };
}

/** Active clients for the task form (same basis as Clients Management). Portfolio is applied when building services, not when listing clients. */
export function taskFormClientWhere() {
  return {
    isActive: true,
    isDraft: false,
  };
}