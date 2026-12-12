/** Keep in sync with backend/src/lib/task-estimated-duration.js */
import { resolveCompanyWorkingDays } from "@/lib/company-working-days";
import { parseWorkingHoursWindow, zonedInstant, zonedNowParts } from "@/lib/scheduled-task-window";

export type DurationUnit = "hours" | "days" | "working_days";

export function normalizeDurationUnit(raw?: string | null): DurationUnit {
  const value = String(raw || "hours").toLowerCase().replace(/[\s-]+/g, "_");
  if (value === "day" || value === "days") return "days";
  if (value === "working_day" || value === "working_days") return "working_days";
  return "hours";
}

export function formatDurationUnitLabel(unit?: string | null) {
  const normalized = normalizeDurationUnit(unit);
  if (normalized === "days") return "Days";
  if (normalized === "working_days") return "Working days";
  return "Hours";
}

function formatIsoDate(date: Date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function addCalendarDays(date: Date, days: number) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

function nthWorkingDayEndDate(
  startDate: Date,
  count: number,
  workingDays: number[],
  holidays: Set<string>,
) {
  if (count < 1) return null;
  let cursor = new Date(startDate);
  let found = 0;
  const allowed = new Set(resolveCompanyWorkingDays(workingDays));
  for (let guard = 0; guard < 1200; guard += 1) {
    const iso = formatIsoDate(cursor);
    if (allowed.has(cursor.getDay()) && !holidays.has(iso)) {
      found += 1;
      if (found >= count) return iso;
    }
    cursor = addCalendarDays(cursor, 1);
  }
  return null;
}

export type DurationPreviewInput = {
  scheduledDate: string;
  startTime: string;
  estimatedDurationValue: number;
  durationUnit: DurationUnit | string;
  companyWorkingHours?: string;
  workingDays?: number[];
  holidays?: string[];
};

function resolveEstimatedDurationFromFeatures(features: Record<string, unknown> | null) {
  if (!features) return null;
  const unit = normalizeDurationUnit(String(features.durationUnit || ""));
  const rawValue = Number(features.estimatedDurationValue);
  if (Number.isFinite(rawValue) && rawValue > 0) return { unit, value: rawValue };
  const minutes = Math.max(0, Number(features.estimatedDurationMinutes) || 0);
  if (minutes > 0) return { unit: "hours" as DurationUnit, value: minutes / 60 };
  return null;
}

export function plannedStartInstantFromFeatures(features: Record<string, unknown> | null) {
  if (!features) return null;
  const date = String(features.scheduledDate || "").slice(0, 10);
  const window = parseWorkingHoursWindow(String(features.companyWorkingHours || ""));
  const startTime = String(features.startTime || window.start || "09:00").slice(0, 5);
  return zonedInstant(date, startTime);
}

export function computeExpectedEndForFeatures(features: unknown) {
  const source =
    features && typeof features === "object" && !Array.isArray(features)
      ? (features as Record<string, unknown>)
      : null;
  const spec = resolveEstimatedDurationFromFeatures(source);
  if (!source || !spec) return null;

  const actualStart = source.actualStartAt ? new Date(String(source.actualStartAt)) : null;
  if (source.expectedEndAt && source.expectedEndDate) {
    const stored = new Date(String(source.expectedEndAt));
    if (!Number.isNaN(stored.getTime())) {
      const keepPlannedForStandalone = Boolean(source.standaloneClientTask);
      if (keepPlannedForStandalone || !actualStart) {
        return {
          endAt: stored,
          expectedEndDate: String(source.expectedEndDate).slice(0, 10),
          expectedEndTime: String(source.expectedEndTime || "").slice(0, 5),
        };
      }
    }
  }

  const anchor =
    actualStart && !Number.isNaN(actualStart.getTime())
      ? actualStart
      : plannedStartInstantFromFeatures(source);
  if (!anchor) return null;
  const anchorParts = zonedNowParts(anchor.getTime());

  const preview = previewExpectedEnd({
    scheduledDate: anchorParts.date,
    startTime: anchorParts.time,
    estimatedDurationValue: spec.value,
    durationUnit: spec.unit,
    companyWorkingHours: String(source.companyWorkingHours || ""),
    workingDays: Array.isArray(source.workingDays) ? (source.workingDays as number[]) : [],
    holidays: Array.isArray(source.holidays) ? (source.holidays as string[]) : [],
  });
  if (!preview) return null;
  const endAt = zonedInstant(preview.expectedEndDate, preview.expectedEndTime);
  if (!endAt) return null;
  return {
    endAt,
    expectedEndDate: preview.expectedEndDate,
    expectedEndTime: preview.expectedEndTime,
  };
}

export function previewExpectedEnd(input: DurationPreviewInput) {
  const date = String(input.scheduledDate || "").slice(0, 10);
  const window = parseWorkingHoursWindow(input.companyWorkingHours);
  const startTime = String(input.startTime || window.start).slice(0, 5);
  const anchor = zonedInstant(date, startTime);
  if (!anchor) return null;

  const unit = normalizeDurationUnit(input.durationUnit);
  const amount = Math.max(0, Number(input.estimatedDurationValue) || 0);
  if (amount <= 0) return null;

  const holidays = new Set((input.holidays ?? []).map((d) => String(d).slice(0, 10)));
  const workingDays = input.workingDays ?? [];

  let endAt: Date | null = null;
  if (unit === "hours") {
    endAt = new Date(anchor.getTime() + amount * 60 * 60 * 1000);
  } else if (unit === "days") {
    endAt = zonedInstant(formatIsoDate(addCalendarDays(anchor, Math.ceil(amount))), startTime);
  } else {
    const endDate = nthWorkingDayEndDate(anchor, Math.ceil(amount), workingDays, holidays);
    endAt = endDate ? zonedInstant(endDate, startTime) : null;
  }
  if (!endAt) return null;
  const parts = zonedNowParts(endAt.getTime());
  return {
    expectedEndDate: parts.date,
    expectedEndTime: parts.time,
    expectedEndLabel: `${parts.date} ${parts.time}`,
  };
}