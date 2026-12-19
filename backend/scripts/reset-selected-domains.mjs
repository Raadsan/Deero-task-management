/**
 * Reset ONLY: tasks, projects, contracts, customer invoices, journal entries (+ lines/items).
 * Preserves: clients, staff, services, CoA, journal definitions (journals table), vendors, vendor bills, etc.
 *
 * Usage:
 *   node scripts/reset-selected-domains.mjs           # dry-run counts
 *   node scripts/reset-selected-domains.mjs --confirm # execute
 */

import { PrismaClient } from "../lib/generated/prisma/index.js";
import dotenv from "dotenv";

dotenv.config();

const prisma = new PrismaClient();
const confirm = process.argv.includes("--confirm");

async function count(label, fn) {
  const n = await fn();
  console.log(`  ${label}: ${n}`);
}

async function runStep(label, fn) {
  const result = await fn();
  const n = result?.count ?? 0;
  console.log(`✓ ${label}: ${n}`);
}

async function dryRun() {
  console.log("\n--- Dry run (no changes) ---\n");
  console.log("Tasks:");
  await count("tasks", () => prisma.task.count());
  await count("task_transfer_history", () => prisma.taskTransferHistory.count());
  await count("clienttasks", () => prisma.clientTask.count());
  await count("recurring_task_occurrences", () => prisma.recurringTaskOccurrence.count());

  console.log("\nProjects:");
  await count("projects", () => prisma.project.count());
  await count("project_cycles", () => prisma.projectCycle.count());
  await count("project_service_links", () => prisma.projectServiceLink.count());
  await count("project_sub_services", () => prisma.projectSubService.count());
  await count("project_extra_requests", () => prisma.projectExtraRequest.count());

  console.log("\nContracts:");
  await count("contracts", () => prisma.contract.count());
  await count("contract_documents", () => prisma.contractDocument.count());
  await count("client_installments (contract)", () =>
    prisma.clientInstallment.count({ where: { contractId: { not: null } } }),
  );

  console.log("\nCustomer invoices:");
  await count("customer_invoices", () => prisma.customer_invoices.count());
  await count("customer_invoice_lines", () => prisma.customer_invoice_lines.count());
  await count("receipt_allocations", () => prisma.receipt_allocations.count());

  console.log("\nJournal entries (transactional):");
  await count("journal_entries", () => prisma.journal_entries.count());
  await count("journal_items", () => prisma.journal_items.count());
}

async function resetSelected() {
  const maskedUrl = process.env.DATABASE_URL?.replace(/:[^:@]+@/, ":****@");
  console.log("Database:", maskedUrl ?? "(DATABASE_URL not set)");
  console.log(confirm ? "Mode: LIVE DELETE" : "Mode: dry-run");

  if (!confirm) {
    await dryRun();
    console.log("\nNo data deleted. Re-run with --confirm to execute.\n");
    return;
  }

  console.log("\n--- Reset: tasks, projects, contracts, customer invoices, journal entries ---\n");

  await prisma.$transaction(
    async (tx) => {
      // —— Customer invoices ——
      await runStep("receipt_allocations", () => tx.receipt_allocations.deleteMany({}));
      await runStep("customer_invoice_lines", () => tx.customer_invoice_lines.deleteMany({}));
      await tx.quotations.updateMany({ data: { converted_invoice_id: null } });
      await tx.customer_invoices.updateMany({
        data: { journal_entry_id: null, reversed_invoice_id: null },
      });
      await runStep("customer_invoices", () => tx.customer_invoices.deleteMany({}));

      // —— Journal entries (keep journals / CoA config) ——
      await tx.customer_receipts.updateMany({ data: { journal_entry_id: null } });
      await tx.vendor_bills.updateMany({ data: { journal_entry_id: null } });
      await tx.vendor_payments.updateMany({ data: { journal_entry_id: null } });
      await tx.client.updateMany({ data: { openingJournalEntryId: null } });
      await tx.clientOpeningBalanceHistory.updateMany({ data: { journalEntryId: null } });
      await tx.journal_entries.updateMany({ data: { reversed_entry_id: null } });
      await runStep("journal_items", () => tx.journal_items.deleteMany({}));
      await runStep("journal_entries", () => tx.journal_entries.deleteMany({}));

      // —— Tasks ——
      await runStep("notifications (task-linked)", () =>
        tx.notification.deleteMany({ where: { taskId: { not: null } } }),
      );
      await runStep("recurring_task_occurrences", () => tx.recurringTaskOccurrence.deleteMany({}));
      await runStep("task_transfer_history", () => tx.taskTransferHistory.deleteMany({}));
      await runStep("clienttasks", () => tx.clientTask.deleteMany({}));
      await runStep("tasks", () => tx.task.deleteMany({}));

      // —— Projects ——
      await tx.contentRequest.updateMany({ data: { projectId: null } });
      await runStep("income_service_agreements (project-linked)", () =>
        tx.incomeServiceAgreement.deleteMany({ where: { projectId: { not: null } } }),
      );
      await runStep("project_extra_requests", () => tx.projectExtraRequest.deleteMany({}));
      await runStep("project_sub_services", () => tx.projectSubService.deleteMany({}));
      await runStep("project_service_links", () => tx.projectServiceLink.deleteMany({}));
      await runStep("project_cycles", () => tx.projectCycle.deleteMany({}));

      await tx.project.updateMany({ data: { contractId: null } });
      await tx.contract.updateMany({ data: { projectId: null } });

      // —— Contracts ——
      await runStep("contract_documents", () => tx.contractDocument.deleteMany({}));
      await runStep("client_installments (contract-linked)", () =>
        tx.clientInstallment.deleteMany({ where: { contractId: { not: null } } }),
      );
      await runStep("contracts", () => tx.contract.deleteMany({}));
      await runStep("projects", () => tx.project.deleteMany({}));

      await runStep("counter (tasks/projects/contracts)", () =>
        tx.counter.deleteMany({
          where: { entity: { in: ["tasks", "projects", "contracts"] } },
        }),
      );
    },
    { timeout: 180_000, maxWait: 45_000 },
  );

  console.log("\n==========================================");
  console.log("SUCCESS: Cleared tasks, projects, contracts,");
  console.log("customer invoices, and journal entries.");
  console.log("Preserved: clients, staff, services, journals setup, vendors, vendor bills.");
  console.log("==========================================\n");
}

resetSelected()
  .catch((err) => {
    console.error("Reset failed:", err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());