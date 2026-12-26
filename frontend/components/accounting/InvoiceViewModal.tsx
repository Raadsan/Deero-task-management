"use client";

import React, { useMemo, useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { FileText, Printer, X, CreditCard, Send } from "lucide-react";
import { customerInvoiceApi, type CustomerInvoice } from "@/lib/api/accounting/receivables/customerInvoiceApi";
import { accountingToast } from "@/lib/accounting-ui";
import A4InvoiceSheet, { InvoiceLineItem, PaymentMethodEntry } from "./A4InvoiceSheet";
import AccountingConfirmDialog from "./AccountingConfirmDialog";
import { useBranchTheme } from "@/components/branding/BranchThemeProvider";
import { resolveBranchLogoUrl } from "@/lib/portfolio-branding";
import { displayContactEmail } from "@/lib/contact-display";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  invoice: CustomerInvoice | null;
  autoPrint?: boolean;
  onInvoiceUpdated?: () => void;
}

export default function InvoiceViewModal({ open, onOpenChange, invoice, autoPrint = false, onInvoiceUpdated }: Props) {
  const router = useRouter();
  const { primaryColor, secondaryColor, name: branchName, logoUrl: branchLogoUrl } = useBranchTheme();
  const isRaadsan = Boolean(branchName?.toLowerCase().includes("raadsan") || primaryColor?.toLowerCase() === "#0166d2");
  const brandPrimary = isRaadsan ? (primaryColor || "#0166d2") : (primaryColor || "#6e0002");
  const brandSecondary = isRaadsan ? (secondaryColor || "#fdc210") : (secondaryColor || "#ea580c");
  const brandLogo = resolveBranchLogoUrl(branchLogoUrl) || (isRaadsan ? "/logo-02.png" : "/deero-logo.png");

  const [activeInvoice, setActiveInvoice] = useState<CustomerInvoice | null>(invoice);
  const [postConfirmOpen, setPostConfirmOpen] = useState(false);
  const [posting, setPosting] = useState(false);

  useEffect(() => {
    setActiveInvoice(invoice);
    if (invoice?.id && open) {
      customerInvoiceApi
        .getById(invoice.id)
        .then((fresh) => {
          if (fresh) setActiveInvoice(fresh);
        })
        .catch(() => {});
    }
  }, [invoice, open]);

  useEffect(() => {
    if (!open || !autoPrint) return;
    const timer = window.setTimeout(() => {
      const printBtn = document.querySelector("#a4-invoice-sheet-print-btn") as HTMLButtonElement | null;
      printBtn?.click();
    }, 500);
    return () => window.clearTimeout(timer);
  }, [autoPrint, open, invoice?.id]);

  const currentInvoice = activeInvoice || invoice;

  // Parse invoice metadata if stored in notes as JSON
  const meta = useMemo(() => {
    if (!currentInvoice || !currentInvoice.notes) return null;
    try {
      return JSON.parse(String(currentInvoice.notes));
    } catch {
      return null;
    }
  }, [currentInvoice]);

  const customerObj = (currentInvoice?.customers || {}) as any;
  const directClient = (currentInvoice as any)?.client || customerObj?.client;

  // Header & Contact mapping
  const contactPerson =
    meta?.contact_person ||
    customerObj?.contact_person ||
    customerObj?.client?.contactPerson ||
    directClient?.contactPerson ||
    customerObj?.name ||
    "—";

  const invoiceNo = currentInvoice?.invoice_number || (currentInvoice?.id ? `INV-${currentInvoice.id}` : "INV-0000");

  const contactEmail = displayContactEmail(
    meta?.contact_email ||
      customerObj?.email ||
      customerObj?.client?.email ||
      directClient?.email,
  );

  const invoiceTo =
    meta?.invoice_to ||
    meta?.quotation_to ||
    customerObj?.client?.institution ||
    directClient?.institution ||
    customerObj?.name ||
    (currentInvoice?.customer_id ? `Customer #${currentInvoice.customer_id}` : "—");

  const contactPhone =
    meta?.contact_phone ||
    customerObj?.phone ||
    customerObj?.client?.phone ||
    directClient?.phone ||
    "—";

  const dateStr = currentInvoice?.invoice_date
    ? new Date(currentInvoice.invoice_date).toLocaleDateString("en-US", {
        weekday: "long",
        year: "numeric",
        month: "long",
        day: "numeric",
      })
    : "—";

  const dueDateStr = currentInvoice?.due_date
    ? new Date(currentInvoice.due_date).toLocaleDateString("en-US", {
        weekday: "long",
        year: "numeric",
        month: "long",
        day: "numeric",
      })
    : undefined;

  // Lines mapping: check meta.items first for full subservice details, then customer_invoice_lines
  const lines: InvoiceLineItem[] = useMemo(() => {
    if (!currentInvoice) return [];
    const projectItems = (currentInvoice as CustomerInvoice)?.invoice_display_items;
    if (Array.isArray(projectItems) && projectItems.length > 0) {
      return projectItems.map((item: any, idx: number) => ({
        id: idx + 1,
        service_type: item.service_type || "Service",
        description: item.description || "",
        quantity: Number(item.qty || item.quantity || 1),
        rate: Number(item.rate || item.unit_price || 0),
        is_free: Boolean(item.is_free || Number(item.rate || item.unit_price || 0) === 0),
        amount:
          Number(item.qty || item.quantity || 1) *
          Number(item.rate || item.unit_price || 0) *
          (1 - Number(item.discount_percent || 0) / 100),
      }));
    }
    if (Array.isArray(meta?.items) && meta.items.length > 0) {
      return meta.items.map((item: any, idx: number) => ({
        id: idx + 1,
        service_type: item.service_type || "Service",
        description: item.description || "",
        quantity: Number(item.qty || item.quantity || 1),
        rate: Number(item.rate || item.unit_price || 0),
        is_free: Boolean(item.is_free || Number(item.rate || item.unit_price || 0) === 0),
        amount: Number(item.qty || item.quantity || 1) * Number(item.rate || item.unit_price || 0) * (1 - Number(item.discount_percent || 0) / 100),
      }));
    }
    return (currentInvoice?.customer_invoice_lines || []).map((line, idx) => {
      const metaItem = Array.isArray(meta?.items) ? meta.items[idx] : null;
      let sType = metaItem?.service_type || line.products?.name || "Service";
      let desc = metaItem?.description || line.description || "";
      if (desc.includes(":") && !line.products?.name && !metaItem?.service_type) {
        const parts = desc.split(":");
        if (parts.length > 1) {
          sType = parts[0].trim();
          desc = parts.slice(1).join(":").trim();
        }
      }
      return {
        id: line.id || idx + 1,
        service_type: sType,
        description: desc,
        quantity: Number(line.quantity || 1),
        rate: Number(line.unit_price || 0),
        is_free: Number(line.unit_price || 0) === 0,
        amount: Number(line.subtotal || Number(line.quantity || 1) * Number(line.unit_price || 0)),
      };
    });
  }, [currentInvoice, meta, (currentInvoice as CustomerInvoice | null)?.invoice_display_items]);

  const subtotal =
    Number(currentInvoice?.amount_untaxed || 0) ||
    lines.reduce((acc, l) => acc + (l.is_free ? 0 : l.amount), 0);
  const taxAmount = Number(currentInvoice?.amount_tax || 0);
  const grandTotal =
    Number(currentInvoice?.amount_total || 0) || (subtotal + taxAmount);

  const vatPercent =
    meta?.vat_percent !== undefined
      ? Number(meta.vat_percent)
      : subtotal > 0 && taxAmount > 0
      ? Math.round((taxAmount / subtotal) * 100)
      : 5;

  const advanceApplied = Number(currentInvoice?.advance_credit_applied || meta?.advance_credit_applied || 0);
  const previousDebt = Number(currentInvoice?.previous_outstanding_balance || meta?.previous_outstanding_balance || 0);
  const installmentAmount = Number(
    currentInvoice?.contract_installment_amount
    || meta?.contract_installment_amount
    || Math.max(0, grandTotal - previousDebt),
  );
  const invoiceAmount = Number(
    currentInvoice?.invoice_amount ?? Math.max(0, grandTotal - advanceApplied),
  );
  const cashPaid = Math.max(0, Number(currentInvoice?.paid_amount || 0) - advanceApplied);
  const netDue = Number(currentInvoice?.amount_due ?? Math.max(0, grandTotal - Number(currentInvoice?.paid_amount || 0)));
  const contractNumber = currentInvoice?.contract_number || meta?.contract_number || "—";
  const installmentLabel = currentInvoice?.installment_number || meta?.installment_number
    ? `Payment ${String(currentInvoice?.installment_number || meta?.installment_number).padStart(2, "0")}`
    : lines[0]?.description || "—";

  const paymentAdvance =
    meta?.payment_advance || "70% of charge paid in advance.";
  const paymentCompletion =
    meta?.payment_completion || "30% of charge paid after the project Completion";
  const nbText =
    meta?.nb || meta?.nb_text || "NB: the advance amount should be paid when you get the invoice.";

  const paymentMethods: PaymentMethodEntry[] =
    Array.isArray(meta?.payment_methods) && meta.payment_methods.length > 0
      ? meta.payment_methods.map((pm: any) => ({
          label: pm.label || pm.name || "",
          value: pm.value || pm.account_number || "",
        }))
      : [
          { label: "SomBank", value: "1001572624" },
          { label: "Premier Bank", value: "020602086001" },
          { label: "Salaam Bank", value: "36122269" },
          { label: "IBS Bank", value: "59676" },
          { label: "EVC-Plus", value: "0618553839" },
          { label: "E-DAHAB", value: "0628553566" },
        ];

  const pendingPaid =
    currentInvoice?.state === "draft" && meta?.pending_payment?.enabled
      ? Math.min(Number(meta.pending_payment.amount || 0), Number(currentInvoice.amount_total || 0))
      : Number(currentInvoice?.paid_amount || 0);
  const pendingBalance = Math.max(
    0,
    Math.round((Number(currentInvoice?.amount_total || 0) - pendingPaid) * 100) / 100
  );

  const handlePostInvoice = async () => {
    if (!currentInvoice || currentInvoice.state !== "draft" || posting) return;
    setPosting(true);
    try {
      const posted = await customerInvoiceApi.post(currentInvoice.id);
      setActiveInvoice(posted);
      const paid = Number(posted.paid_amount || 0);
      accountingToast(
        paid > 0.005
          ? `Invoice posted. Paid $${paid.toFixed(2)}. Balance $${Number(posted.amount_due || 0).toFixed(2)}.`
          : "Invoice posted successfully"
      );
      setPostConfirmOpen(false);
      if (onInvoiceUpdated) onInvoiceUpdated();
    } catch (err: any) {
      accountingToast(err?.response?.data?.message || err.message || "Failed to post invoice", "error");
    } finally {
      setPosting(false);
    }
  };

  if (!currentInvoice) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="!max-w-[880px] w-full max-h-[96vh] p-0 bg-zinc-100 flex flex-col overflow-hidden rounded-2xl">
        {/* Header bar */}
        <DialogHeader className="px-5 py-3.5 bg-white border-b flex flex-row items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <div className="flex size-9 items-center justify-center rounded-lg bg-orange-50 text-orange-600">
              <FileText className="size-5" />
            </div>
            <div>
              <DialogTitle className="text-base font-bold text-zinc-900 flex items-center gap-2">
                {invoiceNo}
              </DialogTitle>
              <p className="text-xs text-zinc-500">Standard Customer Sales Invoice</p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                // Trigger print from A4InvoiceSheet print logic
                const printBtn = document.querySelector("#a4-invoice-sheet-print-btn") as HTMLButtonElement | null;
                if (printBtn) {
                  printBtn.click();
                } else {
                  window.print();
                }
              }}
              className="gap-1.5 text-xs font-bold text-white bg-[#ea580c] hover:bg-orange-700 border-none shadow-sm"
            >
              <Printer className="size-3.5" /> Print / Download PDF
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onOpenChange(false)}
              className="size-8 p-0 text-zinc-500 hover:text-zinc-900"
            >
              <X className="size-4" />
            </Button>
          </div>
        </DialogHeader>

        {/* Modal Body with A4 Invoice Template Sheet */}
        <InvoiceDetails
          invoice={currentInvoice}
          customerName={invoiceTo}
          contactPerson={contactPerson}
          phone={contactPhone}
          email={contactEmail}
          invoiceTotal={grandTotal}
          previousDebt={previousDebt}
          invoiceAmount={invoiceAmount}
          advance={advanceApplied}
          cashPaid={cashPaid}
          totalPaid={Number(currentInvoice.paid_amount || 0)}
          netDue={netDue}
          installmentLabel={installmentLabel}
        />
        <div className="flex-1 overflow-y-auto bg-zinc-100 p-2 sm:p-4 flex justify-center">
          <div className="w-full">
            <A4InvoiceSheet
              contactPerson={contactPerson}
              invoiceNo={invoiceNo}
              contactEmail={contactEmail}
              invoiceTo={invoiceTo}
              contactPhone={contactPhone}
              date={dateStr}
              dueDate={dueDateStr}
              lines={lines}
              subtotal={subtotal}
              vatPercent={vatPercent}
              taxAmount={taxAmount}
              paidAmount={cashPaid}
              advanceCreditApplied={advanceApplied}
              grandTotal={grandTotal}
              paymentAdvance={paymentAdvance}
              paymentCompletion={paymentCompletion}
              nbText={nbText}
              paymentMethods={paymentMethods}
              showStamp={true}
              brandPrimary={brandPrimary}
              brandSecondary={brandSecondary}
              brandLogo={brandLogo}
            />
          </div>
        </div>

        {/* Footer */}
        <DialogFooter className="px-5 py-3 bg-white border-t flex items-center justify-between shrink-0">
          <div className="text-xs text-zinc-500 font-medium">
            Customer: <strong className="text-zinc-800">{invoiceTo}</strong>
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onOpenChange(false)}
              className="text-xs font-semibold"
            >
              Close
            </Button>
            {currentInvoice.state === "draft" && (
              <Button
                type="button"
                size="sm"
                onClick={() => setPostConfirmOpen(true)}
                className="bg-[#ea580c] hover:bg-orange-700 text-white text-xs font-bold gap-1.5 shadow-sm"
              >
                <Send className="size-3.5" /> Post Invoice
              </Button>
            )}
            {currentInvoice.state === "posted" && currentInvoice.payment_state !== "paid" && (
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  onOpenChange(false);
                  try {
                    sessionStorage.setItem('receiptFromInvoiceId', String(currentInvoice.id));
                  } catch {}
                  router.push('/accounting/customer-receipts');
                }}
                className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold gap-1.5 shadow-sm"
              >
                <CreditCard className="size-3.5" /> Register Payment
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>

      <AccountingConfirmDialog
        open={postConfirmOpen}
        title="Post Invoice"
        description="Confirm posting. Any Receive Payment Now amount already entered will be applied automatically."
        confirmLabel="Post Invoice"
        busy={posting}
        details={
          <div className="space-y-2 text-sm">
            <div className="flex justify-between gap-4"><span className="text-muted-foreground">Invoice Number</span><b>{invoiceNo}</b></div>
            <div className="flex justify-between gap-4"><span className="text-muted-foreground">Customer</span><b>{currentInvoice.customers?.name || invoiceTo}</b></div>
            <div className="flex justify-between gap-4"><span className="text-muted-foreground">Invoice Total</span><b>${Number(currentInvoice.amount_total || 0).toFixed(2)}</b></div>
            <div className="flex justify-between gap-4"><span className="text-muted-foreground">Paid</span><b>${pendingPaid.toFixed(2)}</b></div>
            <div className="my-1 border-t border-zinc-200" />
            <div className="flex justify-between gap-4"><span className="font-semibold text-zinc-800">Balance Due</span><b className="text-emerald-700">${pendingBalance.toFixed(2)}</b></div>
            {pendingPaid > 0.005 ? (
              <p className="pt-1 text-[11px] text-zinc-500">
                The existing Receive Payment Now amount will be applied automatically. No additional payment is required.
              </p>
            ) : (
              <p className="pt-1 text-[11px] text-zinc-500">
                No payment will be recorded. The balance remains Accounts Receivable.
              </p>
            )}
          </div>
        }
        onCancel={() => setPostConfirmOpen(false)}
        onConfirm={() => void handlePostInvoice()}
      />

    </Dialog>
  );
}

function detailDate(value?: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
}

function pillDate(value?: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("en-US", { month: "numeric", day: "numeric", year: "2-digit" });
}

function moneyText(value: number) {
  return `$${Number(value || 0).toFixed(2)}`;
}

function moneyTextOrDash(value: number) {
  return Number(value || 0) > 0.005 ? moneyText(value) : "—";
}

function invoiceDetailStatusLabel(
  invoice: CustomerInvoice,
  netDue: number,
  advance: number,
  cashPaid: number,
): string {
  if (invoice.state === "cancelled") return "Cancelled";
  if (invoice.state !== "posted") return "Draft";
  if (netDue <= 0.005) return "Paid";
  if (advance > 0.005 || cashPaid > 0.005) return "Partial";
  return "Unpaid";
}

function InvoiceDetails({
  invoice,
  customerName,
  contactPerson,
  phone,
  email,
  invoiceTotal,
  previousDebt,
  invoiceAmount,
  advance,
  cashPaid,
  totalPaid,
  netDue,
  installmentLabel,
}: {
  invoice: CustomerInvoice;
  customerName: string;
  contactPerson: string;
  phone: string;
  email: string;
  invoiceTotal: number;
  previousDebt: number;
  invoiceAmount: number;
  advance: number;
  cashPaid: number;
  totalPaid: number;
  netDue: number;
  installmentLabel: string;
}) {
  const payments = invoice.payment_history || [];
  const installmentText = invoice.installment_label || installmentLabel || "—";
  const duration =
    invoice.contract_duration
    || [detailDate(invoice.contract_start), detailDate(invoice.contract_end)]
      .filter((value) => value !== "—")
      .join(" – ")
    || "—";
  const total = Number(invoiceTotal || invoice.amount_total || 0);
  const isFullyPaid = netDue <= 0.005 && total > 0.005;
  const tax = Number(invoice.amount_tax || 0);
  const statusLabel = invoiceDetailStatusLabel(invoice, netDue, advance, cashPaid);
  return (
    <div className="shrink-0 border-b border-zinc-200 bg-white">
      <div className="bg-primary px-5 py-3 text-primary-foreground">
        <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:gap-3">
          <div className="min-w-0 flex-1 lg:max-w-[38%]">
            <p className="text-[9px] font-bold uppercase tracking-[0.18em] text-primary-foreground/75">Bill to</p>
            <p className="mt-0.5 truncate text-base font-bold leading-tight sm:text-lg">{customerName}</p>
            <p className="mt-0.5 truncate text-[11px] text-primary-foreground/88 sm:text-xs">
              {[contactPerson !== customerName ? contactPerson : null, phone !== "—" ? phone : null, email !== "—" ? email : null]
                .filter(Boolean)
                .join(" · ") || "—"}
            </p>
          </div>

          <div className="grid w-full min-w-0 grid-cols-2 gap-px overflow-hidden rounded-md ring-1 ring-primary-foreground/20 sm:grid-cols-4 lg:flex-1 lg:max-w-[26rem]">
            <SummaryPill label="Invoice" value={invoice.invoice_number || "—"} />
            <SummaryPill label="Invoiced" value={pillDate(invoice.invoice_date)} />
            <SummaryPill label="Due" value={pillDate(invoice.due_date)} />
            <SummaryPill label="Status" value={statusLabel} last emphasize={statusLabel} />
          </div>

          <div className="shrink-0 text-left lg:min-w-[6.5rem] lg:text-right">
            <p className="text-[9px] font-bold uppercase tracking-widest text-primary-foreground/75">Invoice total</p>
            <p className="text-2xl font-black tabular-nums leading-none tracking-tight sm:text-[1.65rem]">{moneyText(total)}</p>
            {tax > 0.005 ? (
              <p className="mt-0.5 text-[10px] text-primary-foreground/80">incl. tax {moneyText(tax)}</p>
            ) : null}
            <p className="mt-1 text-[11px] font-semibold leading-snug text-primary-foreground/95">
              {isFullyPaid ? (
                <span className="text-emerald-100">Paid in full</span>
              ) : (
                <>
                  Paid {moneyText(totalPaid)}
                  <span className="opacity-60"> · </span>
                  Due {moneyText(netDue)}
                </>
              )}
            </p>
          </div>
        </div>
      </div>

      <div className="grid max-h-[34vh] grid-cols-1 gap-3 overflow-y-auto border-t border-zinc-100 bg-zinc-50/60 px-5 py-4 sm:grid-cols-2 sm:gap-4">
        <section className="min-w-0 rounded-xl border border-zinc-200/90 bg-white p-3.5 shadow-xs sm:p-4">
          <h4 className="mb-2 text-[10px] font-bold uppercase tracking-wide text-primary">Contract & billing</h4>
          <div className="grid gap-x-4 gap-y-2.5 sm:grid-cols-2">
            <KeyFact label="Contract" value={invoice.contract_number || "—"} />
            <KeyFact label="Title" value={invoice.contract_title || "—"} />
            <KeyFact label="Duration" value={duration} className="sm:col-span-2" noTruncate />
            <KeyFact label="Installment" value={installmentText} className="sm:col-span-2" />
            {invoice.contract_amount != null ? (
              <KeyFact label="Contract total" value={moneyText(Number(invoice.contract_amount))} />
            ) : null}
          </div>
        </section>

        <section className="flex min-w-0 flex-col rounded-xl border border-zinc-200/90 bg-white p-3.5 shadow-xs sm:p-4">
          <h4 className="mb-2 text-[10px] font-bold uppercase tracking-wide text-primary">Payment</h4>
          <ul className="mb-2 divide-y divide-zinc-100 rounded-lg border border-zinc-100 text-xs">
            {previousDebt > 0.005 ? <PaymentRow label="Prior balance" value={moneyText(previousDebt)} /> : null}
            {advance > 0.005 ? <PaymentRow label="Credit applied" value={moneyText(advance)} /> : null}
            <PaymentRow label="Invoice amount" value={moneyText(invoiceAmount)} bold />
            <PaymentRow label="Cash received" value={moneyTextOrDash(cashPaid)} positive={cashPaid > 0.005} />
            <PaymentRow
              label="Balance due"
              value={moneyText(netDue)}
              warn={netDue > 0.005}
              positive={isFullyPaid}
              bold
            />
          </ul>

          {payments.length > 0 ? (
            <div className="min-h-0 flex-1 overflow-hidden rounded-lg border border-zinc-200">
              <table className="w-full text-left text-[11px]">
                <thead className="bg-primary text-[10px] uppercase text-primary-foreground">
                  <tr>
                    <th className="px-2.5 py-1.5 font-semibold">Date</th>
                    <th className="px-2.5 py-1.5 font-semibold">Receipt</th>
                    <th className="px-2.5 py-1.5 text-right font-semibold">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {payments.map((payment, index) => (
                    <tr key={`${payment.receipt_number || "r"}-${index}`} className="border-t border-zinc-100">
                      <td className="px-2.5 py-1.5 text-zinc-600">{detailDate(payment.date)}</td>
                      <td className="px-2.5 py-1.5">
                        <span className="font-mono text-[10px] font-bold">{payment.receipt_number || "—"}</span>
                        {payment.method ? (
                          <span className="ml-1 text-zinc-500">{payment.method}</span>
                        ) : null}
                      </td>
                      <td className="px-2.5 py-1.5 text-right font-bold tabular-nums text-emerald-700">
                        {moneyText(Number(payment.amount || 0))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-center text-[11px] text-zinc-500 py-2">No receipt recorded yet.</p>
          )}
        </section>
      </div>
    </div>
  );
}

function SummaryPill({
  label,
  value,
  last,
  emphasize,
}: {
  label: string;
  value: string;
  last?: boolean;
  emphasize?: string;
}) {
  const statusTone =
    emphasize === "Paid"
      ? "text-emerald-100"
      : emphasize === "Partial"
        ? "text-amber-100"
        : emphasize === "Unpaid"
          ? "text-rose-100"
          : "";
  return (
    <span
      className={`flex min-w-0 flex-col justify-center bg-primary-foreground/10 px-1.5 py-1.5 text-center text-[9px] leading-tight sm:px-2 ${
        last ? "" : "border-r border-primary-foreground/20"
      }`}
    >
      <span className="font-semibold uppercase tracking-wide opacity-75">{label}</span>
      <span className={`mt-px truncate text-[11px] font-bold sm:text-xs ${statusTone}`}>{value}</span>
    </span>
  );
}

function KeyFact({
  label,
  value,
  className,
  noTruncate,
}: {
  label: string;
  value: string;
  className?: string;
  noTruncate?: boolean;
}) {
  return (
    <div className={className}>
      <span className="block text-[10px] font-semibold uppercase tracking-wide text-zinc-400">{label}</span>
      <span
        className={`mt-0.5 block text-sm font-medium text-zinc-900 ${
          noTruncate ? "whitespace-normal break-words leading-snug" : "truncate"
        }`}
      >
        {value}
      </span>
    </div>
  );
}

function PaymentRow({
  label,
  value,
  bold,
  positive,
  warn,
}: {
  label: string;
  value: string;
  bold?: boolean;
  positive?: boolean;
  warn?: boolean;
}) {
  return (
    <li className="flex items-center justify-between gap-2 px-3 py-2">
      <span className="text-zinc-500">{label}</span>
      <span
        className={`tabular-nums ${
          warn ? "font-bold text-[#ea580c]"
          : positive ? "font-semibold text-emerald-700"
          : bold ? "font-bold text-zinc-900"
          : "font-medium text-zinc-800"
        }`}
      >
        {value}
      </span>
    </li>
  );
}


