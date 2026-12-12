/** Multi-day / multi-hour expected end for estimated-duration tasks. Keep in sync with frontend/lib/task-estimated-duration.ts */
import { resolveCompanyWorkingDays } from "./company-working-days.js";
import { objectFeatures, parseWorkingHoursWindow, zonedInstant, zonedNowParts } from "./scheduled-task-window.js";

export function normalizeDurationUnit(raw) {
  const value = String(raw || "hours").toLowerCase().replace(/[\s-]+/g, "_");
  if (value === "day" || value === "days") return "days";
  if (value === "working_day" || value === "working_days") return "working_days";
  return "hours";
}

export function resolveEstimatedDuration(features) {
  const source = objectFeatures(features) || {};
  const unit = normalizeDurationUnit(source.durationUnit);
  const rawValue = Number(source.estimatedDurationValue);
  if (Number.isFinite(rawValue) && rawValue > 0) {
    return { unit, value: rawValue };
  }
  const minutes = Math.max(0, Number(source.estimatedDurationMinutes) || 0);
  if (minutes > 0) {
    return { unit: "hours", value: minutes / 60 };
  }
  return null;
}

function parseIsoDate(value) {
  const iso = String(value || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d, 12, 0, 0, 0);
}

function formatIsoDate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function addCalendarDays(date, days) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

function holidaySet(features) {
  const source = objectFeatures(features) || {};
  const list = Array.isArray(source.holidays) ? source.holidays : [];
  return new Set(list.map((entry) => String(entry || "").slice(0, 10)).filter(Boolean));
}

function workingDaySet(features) {
  const source = objectFeatures(features) || {};
  return new Set(resolveCompanyWorkingDays(source.workingDays));
}

function isHolidayIso(iso, holidays) {
  return holidays.has(String(iso).slice(0, 10));
}

function isConfiguredWorkingDay(date, workingDays) {
  return workingDays.has(date.getDay());
}

export function plannedStartInstant(features) {
  const source = objectFeatures(features) || {};
  const date = String(source.scheduledDate || "").slice(0, 10);
  const window = parseWorkingHoursWindow(source.companyWorkingHours);
  const startTime = String(source.startTime || window.start || "09:00").slice(0, 5);
  return zonedInstant(date, startTime);
}

function nthWorkingDayEndDate(startDate, count, workingDays, holidays) {
  if (!startDate || count < 1) return null;
  let cursor = new Date(startDate);
  let found = 0;
  for (let guard = 0; guard < 1200; guard += 1) {
    const iso = formatIsoDate(cursor);
    if (isConfiguredWorkingDay(cursor, workingDays) && !isHolidayIso(iso, holidays)) {
      found += 1;
      if (found >= count) return iso;
    }
    cursor = addCalendarDays(cursor, 1);
  }
  return null;
}

/**
 * @param {Date} anchor When work is expected to complete relative to (planned or actual start).
 */
export function computeExpectedEndFromAnchor(anchor, spec, features) {
  if (!anchor || Number.isNaN(anchor.getTime()) || !spec?.value) return null;

  const source = objectFeatures(features) || {};
  const startTime = String(source.startTime || zonedNowParts(anchor).time).slice(0, 5);
  const workingDays = workingDaySet(source);
  const holidays = holidaySet(source);
  const unit = normalizeDurationUnit(spec.unit);
  const amount = Math.max(0, Number(spec.value) || 0);
  if (amount <= 0) return null;

  let endAt = null;

  if (unit === "hours") {
    endAt = new Date(anchor.getTime() + amount * 60 * 60 * 1000);
  } else if (unit === "days") {
    const endDate = formatIsoDate(addCalendarDays(anchor, Math.ceil(amount)));
    endAt = zonedInstant(endDate, startTime);
  } else if (unit === "working_days") {
    const endDate = nthWorkingDayEndDate(anchor, Math.ceil(amount), workingDays, holidays);
    endAt = endDate ? zonedInstant(endDate, startTime) : null;
  }

  if (!endAt || Number.isNaN(endAt.getTime())) return null;
  const parts = zonedNowParts(endAt);
  return {
    endAt,
    expectedEndDate: parts.date,
    expectedEndTime: parts.time,
    expectedEndAt: endAt.toISOString(),
  };
}

export function computeExpectedEndForFeatures(features) {
  const source = objectFeatures(features) || {};
  const spec = resolveEstimatedDuration(source);
  if (!spec) return null;

  const actualStart = source.actualStartAt ? new Date(String(source.actualStartAt)) : null;
  const anchor = actualStart && !Number.isNaN(actualStart.getTime())
    ? actualStart
    : plannedStartInstant(source);
  if (!anchor) return null;

  if (source.expectedEndAt && source.expectedEndDate) {
    const stored = new Date(String(source.expectedEndAt));
    if (!Number.isNaN(stored.getTime())) {
      const keepPlannedForStandalone = Boolean(source.standaloneClientTask);
      if (keepPlannedForStandalone || !actualStart) {
        return {
          endAt: stored,
          expectedEndDate: String(source.expectedEndDate).slice(0, 10),
          expectedEndTime: String(source.expectedEndTime || "").slice(0, 5),
          expectedEndAt: stored.toISOString(),
        };
      }
    }
  }

  return computeExpectedEndFromAnchor(anchor, spec, source);
}

export function applyExpectedEndFields(features, scheduleInput, workingDays, holidays) {
  const base = { ...(objectFeatures(features) || {}) };
  const unit = normalizeDurationUnit(scheduleInput.durationUnit || base.durationUnit);
  const value = Number(
    scheduleInput.estimatedDurationValue
    ?? scheduleInput.estimatedDuration
    ?? base.estimatedDurationValue,
  );
  if (scheduleInput.startTime) base.startTime = String(scheduleInput.startTime).slice(0, 5);
  if (unit) base.durationUnit = unit;
  if (Number.isFinite(value) && value > 0) base.estimatedDurationValue = value;
  if (Array.isArray(workingDays)) base.workingDays = resolveCompanyWorkingDays(workingDays);
  if (Array.isArray(holidays)) base.holidays = holidays.map((d) => String(d).slice(0, 10));

  if (unit === "hours" && value > 0) {
    base.estimatedDurationMinutes = Math.round(value * 60);
  }

  const expected = computeExpectedEndForFeatures(base);
  if (expected) {
    base.expectedEndDate = expected.expectedEndDate;
    base.expectedEndTime = expected.expectedEndTime;
    base.expectedEndAt = expected.expectedEndAt;
  }
  return base;
}

export function formatDurationUnitLabel(unit) {
  const normalized = normalizeDurationUnit(unit);
  if (normalized === "days") return "Days";
  if (normalized === "working_days") return "Working days";
  return "Hours";
}