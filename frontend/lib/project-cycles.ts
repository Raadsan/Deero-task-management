function addMonths(iso: string, months: number) {
  const [year, month, day] = iso.split("-").map(Number);
  const index = month - 1 + months;
  const nextYear = year + Math.floor(index / 12);
  const nextMonth = ((index % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(nextYear, nextMonth + 1, 0)).getUTCDate();
  return `${nextYear}-${String(nextMonth + 1).padStart(2, "0")}-${String(Math.min(day, lastDay)).padStart(2, "0")}`;
}

function addDays(iso: string, days: number) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || "").slice(0, 10));
  if (!match) return String(iso || "").slice(0, 10);
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  date.setDate(date.getDate() + days);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export type ProjectCycleRange = { id?: string; label: string; startDate: string; endDate: string };

/** Consecutive monthly windows from the contract start through the contract end. */
export function buildMonthlyCycles(startDate: string, endDate: string): ProjectCycleRange[] {
  const start = String(startDate || "").slice(0, 10);
  const end = String(endDate || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || start > end) return [];
  const cycles: ProjectCycleRange[] = [];
  let cursor = start;
  let number = 1;
  while (cursor <= end && number <= 120) {
    const nextStart = addMonths(cursor, 1);
    let cycleEnd = addDays(nextStart, -1);
    if (cycleEnd > end) cycleEnd = end;
    cycles.push({ label: `Month ${number}`, startDate: cursor, endDate: cycleEnd });
    if (cycleEnd >= end) break;
    cursor = addDays(cycleEnd, 1);
    number += 1;
  }
  return cycles;
}

export function contractProjectType(contract?: { contractType?: string | null; paymentTerms?: string | null } | null) {
  if (!contract) return "";
  if (contract.contractType === "ONE_TIME") return "ONE_TIME";
  if (["ADVANCE_70_30", "ADVANCE_50_50", "FULL_ON_COMPLETION"].includes(String(contract.paymentTerms || ""))) {
    return "ONE_TIME";
  }
  return "MONTHLY";
}

export function openingCycle(startDate: string): ProjectCycleRange[] {
  const start = String(startDate || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return [];
  return [{ label: "Month 1", startDate: start, endDate: addDays(addMonths(start, 1), -1) }];
}

export function contractDate(value?: string | null) {
  if (!value) return "";
  const text = String(value);
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : "";
}

/** Calendar date only — avoids timezone shifts from `Date` parsing ISO strings. */
export function normalizeCalendarIsoDate(value?: string | null): string {
  const text = String(value || "");
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : "";
}

function formatCalendarIso(year: number, month: number, day: number) {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** First and last calendar day of a month (monthIndex 0 = January). */
export function calendarMonthBounds(year: number, monthIndex: number) {
  const lastDay = new Date(year, monthIndex + 1, 0).getDate();
  return {
    start: formatCalendarIso(year, monthIndex + 1, 1),
    end: formatCalendarIso(year, monthIndex + 1, lastDay),
  };
}

function clipIsoRange(
  rangeStart: string,
  rangeEnd: string,
  windowStart: string,
  windowEnd: string,
): { start: string; end: string } | null {
  const start = rangeStart > windowStart ? rangeStart : windowStart;
  const end = rangeEnd < windowEnd ? rangeEnd : windowEnd;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || start > end) return null;
  return { start, end };
}

export function isDateInInclusiveRange(iso: string, rangeStart: string, rangeEnd: string): boolean {
  const day = normalizeCalendarIsoDate(iso);
  const start = normalizeCalendarIsoDate(rangeStart);
  const end = normalizeCalendarIsoDate(rangeEnd);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) {
    return false;
  }
  return day >= start && day <= end;
}

/** Index of the contract cycle containing `iso`, or -1. */
export function cycleIndexForDate(cycles: ProjectCycleRange[], iso: string): number {
  const day = normalizeCalendarIsoDate(iso);
  if (!day || !cycles.length) return -1;
  return cycles.findIndex((cycle) => isDateInInclusiveRange(day, cycle.startDate, cycle.endDate));
}

/** Active contract cycle for scheduling (today, or last cycle if past end). */
export function currentContractCycleIndex(cycles: ProjectCycleRange[], todayIso: string): number {
  if (!cycles.length) return 0;
  const today = normalizeCalendarIsoDate(todayIso);
  const open = cycleIndexForDate(cycles, today);
  if (open >= 0) return open;
  if (today < cycles[0].startDate) return 0;
  return cycles.length - 1;
}

/** Task generation / weekly pattern range for the selected contract cycle. */
export function resolveGenerateRangeForContractCycle(
  cycleIndex: number,
  cycles: ProjectCycleRange[],
  projectStart: string,
  projectEnd: string,
): { start: string; end: string; monthLabel: string } | null {
  const cycle = cycles[cycleIndex];
  if (!cycle) return null;
  const pStart = normalizeCalendarIsoDate(projectStart);
  const pEnd = normalizeCalendarIsoDate(projectEnd);
  let start = normalizeCalendarIsoDate(cycle.startDate);
  let end = normalizeCalendarIsoDate(cycle.endDate);
  if (pStart && start < pStart) start = pStart;
  if (pEnd && pEnd >= start && end > pEnd) end = pEnd;
  if (start > end) return null;
  return {
    start,
    end,
    monthLabel: `${cycle.label} · ${start} – ${end}`,
  };
}

/**
 * One-time projects: calendar month clipped to project dates.
 * Monthly projects use {@link resolveGenerateRangeForContractCycle} instead.
 */
export function resolveGenerateRangeForCalendarMonth(
  calendarYear: number,
  calendarMonthIndex: number,
  projectStart: string,
  projectEnd: string,
  _cycles: ProjectCycleRange[],
  _monthly: boolean,
): { start: string; end: string; monthLabel: string } | null {
  const month = calendarMonthBounds(calendarYear, calendarMonthIndex);
  const monthLabel = new Date(calendarYear, calendarMonthIndex, 1).toLocaleString(undefined, {
    month: "long",
    year: "numeric",
  });
  const pStart = normalizeCalendarIsoDate(projectStart);
  const pEnd = normalizeCalendarIsoDate(projectEnd);

  if (!pStart) return null;
  const boundEnd = pEnd && pEnd >= pStart ? pEnd : month.end;
  const clipped = clipIsoRange(pStart, boundEnd, month.start, month.end);
  return clipped ? { ...clipped, monthLabel } : null;
}

/** Inclusive range for recurring date generation (monthly cycle or project dates). */
export function resolveProjectGenerationRange(
  monthly: boolean,
  startDate: string,
  scheduleEnd: string,
  cycles: ProjectCycleRange[],
): { start: string; end: string } {
  const start = normalizeCalendarIsoDate(startDate);
  const end = normalizeCalendarIsoDate(scheduleEnd || startDate);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return { start: "", end: end || "" };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(end)) return { start, end: start };
  const safeEnd = end >= start ? end : start;
  if (!monthly || !cycles.length) return { start, end: safeEnd };
  const cycle = cycles.find((entry) => start >= entry.startDate && start <= entry.endDate) ?? cycles[0];
  return { start: cycle.startDate, end: cycle.endDate >= cycle.startDate ? cycle.endDate : cycle.startDate };
}
