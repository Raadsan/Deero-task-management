/**
 * Reset: tasks, projects, contracts, clients (+ dependent rows), and related
 * operational reports (contract installment invoices, linked receipts & JEs).
 *
 * PRESERVED (not deleted):
 * - Staff, roles, services, portfolios, companies
 * - Chart of accounts, journals (config), taxes, products, payment terms
 * - Accounting customers/vendors not linked to CRM clients, standalone quotations
 * - Chart of accounts, journal definitions, workflow templates (masters)
 * - Audit logs, nav menus, workflow templates
 *
 * Usage:
 *   node scripts/reset-projects-tasks-contracts.mjs              # dry-run counts
 *   node scripts/reset-projects-tasks-contracts.mjs --confirm    # execute
 */

import { PrismaClient } from "../lib/generated/prisma/index.js";
import dotenv from "dotenv";

dotenv.config();

const prisma = new PrismaClient();
const confirm = process.argv.includes("--confirm");

async function count(label, fn) {
  const n = await fn();
  console.log(`  ${label}: ${n}`);
  return n;
}

async function runStep(label, fn) {
  const result = await fn();
  const n = result?.count ?? result ?? 0;
  console.log(`✓ ${label}: ${n}`);
  return result;
}

async function collectContractReportJeIds(tx) {
  const ids = new Set();
  const invoices = await tx.customer_invoices.findMany({
    where: { client_id: { not: null } },
    select: { journal_entry_id: true },
  });
  for (const row of invoices) {
    if (row.journal_entry_id) ids.add(row.journal_entry_id);
  }
  const receiptJeRows = await tx.customer_receipts.findMany({
    where: {
      OR: [
        { journal_entry_id: { not: null } },
        {
          receipt_allocations: {
            some: { customer_invoices: { client_id: { not: null } } },
          },
        },
      ],
    },
    select: { journal_entry_id: true },
  });
  for (const row of receiptJeRows) {
    if (row.journal_entry_id) ids.add(row.journal_entry_id);
  }
  const clients = await tx.client.findMany({
    where: { openingJournalEntryId: { not: null } },
    select: { openingJournalEntryId: true },
  });
  for (const row of clients) {
    if (row.openingJournalEntryId) ids.add(row.openingJournalEntryId);
  }
  return [...ids];
}

async function dryRunCounts() {
  console.log("\n--- Dry run (no changes) ---\n");

  console.log("Tasks:");
  await count("tasks", () => prisma.task.count());
  await count("task_transfer_history", () => prisma.taskTransferHistory.count());
  await count("clienttasks", () => prisma.clientTask.count());
  await count("recurring_task_occurrences", () => prisma.recurringTaskOccurrence.count());
  await count("task notifications", () =>
    prisma.notification.count({ where: { taskId: { not: null } } }),
  );

  console.log("\nProjects:");
  await count("projects", () => prisma.project.count());
  await count("project_cycles", () => prisma.projectCycle.count());
  await count("project_service_links", () => prisma.projectServiceLink.count());
  await count("project_sub_services", () => prisma.projectSubService.count());
  await count("project_extra_requests", () => prisma.projectExtraRequest.count());
  await count("income_service_agreements (with project)", () =>
    prisma.incomeServiceAgreement.count({ where: { projectId: { not: null } } }),
  );
  await count("content_requests (linked to project)", () =>
    prisma.contentRequest.count({ where: { projectId: { not: null } } }),
  );

  console.log("\nContracts:");
  await count("contracts", () => prisma.contract.count());
  await count("contract_documents", () => prisma.contractDocument.count());
  await count("client_installments (with contract)", () =>
    prisma.clientInstallment.count({ where: { contractId: { not: null } } }),
  );

  console.log("\nRelated reports (operational, not CoA/journal config):");
  await count("customer_invoices (CRM client_id set)", () =>
    prisma.customer_invoices.count({ where: { client_id: { not: null } } }),
  );
  await count("customer_receipts (CRM-linked)", () =>
    prisma.customer_receipts.count({
      where: {
        OR: [
          {
          receipt_allocations: {
            some: { customer_invoices: { client_id: { not: null } } },
          },
        },
          { journal_entry_id: { not: null } },
        ],
      },
    }),
  );
  await count("journal_entries (linked to above)", async () => {
    const ids = await collectContractReportJeIds(prisma);
    return ids.length;
  });

  console.log("\nClients:");
  await count("clients", () => prisma.client.count());
  await count("client_services", () => prisma.clientService.count());
  await count("client_sub_services", () => prisma.clientSubService.count());
  await count("client_installments", () => prisma.clientInstallment.count());
  await count("income_service_agreements", () => prisma.incomeServiceAgreement.count());
  await count("content_requests", () => prisma.contentRequest.count());
  await count("recurring_schedules", () => prisma.recurringSchedule.count());
  await count("quotations (CRM client)", () =>
    prisma.quotations.count({ where: { client_id: { not: null } } }),
  );
  await count("accounting customers (CRM-linked)", () =>
    prisma.customers.count({ where: { clientId: { not: null } } }),
  );
}

async function resetProjectsTasksContracts() {
  const maskedUrl = process.env.DATABASE_URL?.replace(/:[^:@]+@/, ":****@");
  console.log("Database:", maskedUrl ?? "(DATABASE_URL not set)");
  console.log(confirm ? "Mode: LIVE DELETE" : "Mode: dry-run");

  if (!confirm) {
    await dryRunCounts();
    console.log(
      "\nNo data was deleted. Re-run with --confirm to execute the reset.\n",
    );
    return;
  }

  console.log("\n--- Starting reset (tasks, projects, contracts, clients) ---\n");

  await prisma.$transaction(
    async (tx) => {
      // —— Contract-related posted reports (keep accounting masters) ——
      const crmInvoiceIds = (
        await tx.customer_invoices.findMany({
          where: { client_id: { not: null } },
          select: { id: true },
        })
      ).map((r) => r.id);

      const crmReceiptIdSet = new Set(
        crmInvoiceIds.length
          ? (
              await tx.receipt_allocations.findMany({
                where: { invoice_id: { in: crmInvoiceIds } },
                select: { receipt_id: true },
              })
            ).map((r) => r.receipt_id)
          : [],
      );

      let jeIds = await collectContractReportJeIds(tx);

      if (crmReceiptIdSet.size) {
        const receiptRows = await tx.customer_receipts.findMany({
          where: { id: { in: [...crmReceiptIdSet] } },
          select: { id: true, journal_entry_id: true },
        });
        for (const row of receiptRows) {
          if (row.journal_entry_id) jeIds.push(row.journal_entry_id);
        }
      }

      const linkedReceipts = await tx.customer_receipts.findMany({
        where: { journal_entry_id: { in: jeIds } },
        select: { id: true },
      });
      for (const row of linkedReceipts) crmReceiptIdSet.add(row.id);

      jeIds = [...new Set(jeIds)];
      const crmReceiptIds = [...crmReceiptIdSet];

      if (crmInvoiceIds.length) {
        await runStep("receipt_allocations (CRM invoices)", () =>
          tx.receipt_allocations.deleteMany({
            where: { invoice_id: { in: crmInvoiceIds } },
          }),
        );
        await runStep("customer_invoice_lines (CRM)", () =>
          tx.customer_invoice_lines.deleteMany({
            where: { invoice_id: { in: crmInvoiceIds } },
          }),
        );
        await tx.customer_invoices.updateMany({
          where: { id: { in: crmInvoiceIds } },
          data: { journal_entry_id: null, reversed_invoice_id: null },
        });
        await runStep("customer_invoices (CRM / contract)", () =>
          tx.customer_invoices.deleteMany({ where: { id: { in: crmInvoiceIds } } }),
        );
      }

      if (crmReceiptIds.length) {
        await runStep("receipt_allocations (CRM receipts)", () =>
          tx.receipt_allocations.deleteMany({
            where: { receipt_id: { in: crmReceiptIds } },
          }),
        );
        await runStep("customer_receipts (CRM-linked)", () =>
          tx.customer_receipts.deleteMany({ where: { id: { in: crmReceiptIds } } }),
        );
      }

      await tx.client.updateMany({ data: { openingJournalEntryId: null } });
      await runStep("client_opening_balance_history", () =>
        tx.clientOpeningBalanceHistory.deleteMany({}),
      );

      if (jeIds.length) {
        await runStep("journal_items (contract-related)", () =>
          tx.journal_items.deleteMany({ where: { entry_id: { in: jeIds } } }),
        );
        await tx.journal_entries.updateMany({
          where: { id: { in: jeIds } },
          data: { reversed_entry_id: null },
        });
        await runStep("journal_entries (contract-related)", () =>
          tx.journal_entries.deleteMany({ where: { id: { in: jeIds } } }),
        );
      }

      // —— Tasks ——
      await runStep("task notifications", () =>
        tx.notification.deleteMany({ where: { taskId: { not: null } } }),
      );
      await runStep("recurring_task_occurrences", () =>
        tx.recurringTaskOccurrence.deleteMany({}),
      );
      await runStep("task_transfer_history", () =>
        tx.taskTransferHistory.deleteMany({}),
      );
      await runStep("clienttasks", () => tx.clientTask.deleteMany({}));
      await runStep("tasks", () => tx.task.deleteMany({}));

      // —— Projects (detach contracts & content first) ——
      await tx.contentRequest.updateMany({ data: { projectId: null } });
      await runStep("income_service_agreements (project-linked)", () =>
        tx.incomeServiceAgreement.deleteMany({ where: { projectId: { not: null } } }),
      );

      await runStep("project_extra_requests", () =>
        tx.projectExtraRequest.deleteMany({}),
      );
      await runStep("project_sub_services", () => tx.projectSubService.deleteMany({}));
      await runStep("project_service_links", () =>
        tx.projectServiceLink.deleteMany({}),
      );
      await runStep("project_cycles", () => tx.projectCycle.deleteMany({}));

      await tx.project.updateMany({ data: { contractId: null } });
      await tx.contract.updateMany({ data: { projectId: null } });

      // —— Contracts ——
      await runStep("contract_documents", () => tx.contractDocument.deleteMany({}));
      await runStep("client_installments (contract)", () =>
        tx.clientInstallment.deleteMany({ where: { contractId: { not: null } } }),
      );
      await runStep("contracts", () => tx.contract.deleteMany({}));

      await runStep("projects", () => tx.project.deleteMany({}));

      // —— Clients (CRM) and linked operational data ——
      await runStep("content_request_assignees", () =>
        tx.contentRequestAssignee.deleteMany({}),
      );
      await runStep("content_requests", () => tx.contentRequest.deleteMany({}));
      await runStep("recurring_schedule_steps", () =>
        tx.recurringScheduleStep.deleteMany({}),
      );
      await runStep("recurring_schedules", () => tx.recurringSchedule.deleteMany({}));
      await runStep("content_cycles", () => tx.contentCycle.deleteMany({}));

      await runStep("income_transaction_details", () =>
        tx.incomeTransactionDetails.deleteMany({}),
      );
      await runStep("income_transactions", () => tx.incomeTransaction.deleteMany({}));
      await runStep("income_service_agreements", () =>
        tx.incomeServiceAgreement.deleteMany({}),
      );

      const crmQuotationIds = (
        await tx.quotations.findMany({
          where: { client_id: { not: null } },
          select: { id: true },
        })
      ).map((q) => q.id);
      if (crmQuotationIds.length) {
        await runStep("quotation_lines (CRM)", () =>
          tx.quotation_lines.deleteMany({
            where: { quotation_id: { in: crmQuotationIds } },
          }),
        );
        await tx.quotations.updateMany({
          where: { id: { in: crmQuotationIds } },
          data: { converted_invoice_id: null },
        });
        await runStep("quotations (CRM)", () =>
          tx.quotations.deleteMany({ where: { id: { in: crmQuotationIds } } }),
        );
      }

      const crmAccountingCustomerIds = (
        await tx.customers.findMany({
          where: { clientId: { not: null } },
          select: { id: true },
        })
      ).map((c) => c.id);

      if (crmAccountingCustomerIds.length) {
        const acctInvoiceIds = (
          await tx.customer_invoices.findMany({
            where: { customer_id: { in: crmAccountingCustomerIds } },
            select: { id: true, journal_entry_id: true },
          })
        ).map((r) => r.id);

        if (acctInvoiceIds.length) {
          await runStep("receipt_allocations (acct CRM customers)", () =>
            tx.receipt_allocations.deleteMany({
              where: { invoice_id: { in: acctInvoiceIds } },
            }),
          );
          await runStep("customer_invoice_lines (acct CRM)", () =>
            tx.customer_invoice_lines.deleteMany({
              where: { invoice_id: { in: acctInvoiceIds } },
            }),
          );
          await tx.customer_invoices.updateMany({
            where: { id: { in: acctInvoiceIds } },
            data: { journal_entry_id: null, reversed_invoice_id: null },
          });
          await runStep("customer_invoices (acct CRM customers)", () =>
            tx.customer_invoices.deleteMany({ where: { id: { in: acctInvoiceIds } } }),
          );
        }

        await runStep("customer_receipts (acct CRM customers)", () =>
          tx.customer_receipts.deleteMany({
            where: { customer_id: { in: crmAccountingCustomerIds } },
          }),
        );
        await runStep("accounting customers (CRM-linked)", () =>
          tx.customers.deleteMany({ where: { id: { in: crmAccountingCustomerIds } } }),
        );
      }

      await runStep("client_installments", () => tx.clientInstallment.deleteMany({}));
      await runStep("client_sub_services", () => tx.clientSubService.deleteMany({}));
      await runStep("client_services", () => tx.clientService.deleteMany({}));
      await runStep("clients", () => tx.client.deleteMany({}));

      await runStep("counter sequences", () =>
        tx.counter.deleteMany({
          where: { entity: { in: ["tasks", "projects", "contracts", "clients"] } },
        }),
      );
    },
    { timeout: 120_000, maxWait: 30_000 },
  );

  console.log("\n==========================================");
  console.log("SUCCESS: Tasks, projects, contracts, and clients cleared.");
  console.log("Preserved: staff, services, portfolios, CoA, journal setup,");
  console.log("taxes, products, companies, vendors, unrelated quotations.");
  console.log("==========================================\n");
}

resetProjectsTasksContracts()
  .catch((err) => {
    console.error("Reset failed:", err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());