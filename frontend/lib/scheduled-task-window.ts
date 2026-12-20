/** Wall-clock schedule for project tasks. Keep in sync with backend/src/lib/scheduled-task-window.js */

import { fridayScheduleErrorForChange } from "@/lib/company-working-days";
import {
  computeExpectedEndForFeatures,
  formatDurationUnitLabel,
  plannedStartInstantFromFeatures,
} from "@/lib/task-estimated-duration";

export const APP_TIMEZONE = process.env.NEXT_PUBLIC_APP_TIMEZONE || "Africa/Mogadishu";

export type ScheduledEvaluation = {
  scheduled: boolean;
  status: "pending" | "in_progress" | "pending_review" | "completed" | "overdue" | "on_hold" | "excused" | null;
  canUpdateProgress: boolean;
  /** Estimated-duration project tasks: employee must click Start before progress updates. */
  canStartTask?: boolean;
  reason: string;
  startAt: Date | null;
  endAt: Date | null;
  dateLabel: string;
  startLabel: string;
  endLabel: string;
  onHold?: boolean;
};

export function isScheduleManager(role?: string | null) {
  const name = String(role || "").toLowerCase().replace(/[_-]+/g, " ").trim();
  return name === "admin" || name === "superadmin" || name.includes("superadmin") || name.includes("manager");
}

export type HoldEvent = {
  action?: string;
  reason?: string;
  holdStart?: string | null;
  resumeAt?: string | null;
  holdDurationMs?: number | null;
  totalHoldMs?: number | null;
  originalEndTime?: string | null;
  adjustedEndTime?: string | null;
  adjustedEndDate?: string | null;
  userId?: string | null;
  userName?: string | null;
};

export function isTaskHoldActive(features: unknown): boolean {
  return Boolean(objectFeatures(features)?.holdActive);
}

export function holdSnapshot(features: unknown, now: number | Date = Date.now()) {
  const source = objectFeatures(features) || {};
  const history = Array.isArray(source.holdHistory) ? source.holdHistory as HoldEvent[] : [];
  const active = Boolean(source.holdActive);
  const moment = now instanceof Date ? now : new Date(now);
  const started = source.holdStartedAt ? new Date(String(source.holdStartedAt)) : null;
  const openMs = active && started && !Number.isNaN(started.getTime())
    ? Math.max(0, moment.getTime() - started.getTime())
    : 0;
  const completedMs = Math.max(0, Number(source.totalHoldMs) || 0);
  const totalHoldMs = completedMs + openMs;
  const durationBased = String(source.durationMode || "").toLowerCase() === "duration";
  const computedDurationEnd = durationBased && durationTaskActualStart(source)
    ? durationExpectedEndParts(source)
    : null;
  let originalEndTime = String(
    source.originalEndTime || source.expectedEndTime || source.endTime || "",
  ).slice(0, 5);
  let originalEndDate = String(
    source.originalEndDate || source.expectedEndDate || source.endDate || source.scheduledDate || "",
  ).slice(0, 10);
  if (computedDurationEnd) {
    originalEndTime = computedDurationEnd.time;
    originalEndDate = computedDurationEnd.date;
  }
  const shifted = /^\d{2}:\d{2}$/.test(originalEndTime) && /^\d{4}-\d{2}-\d{2}$/.test(originalEndDate)
    ? shiftZonedSlot(originalEndDate, originalEndTime, clockHoldMs(totalHoldMs))
    : null;
  return {
    active,
    reason: String(source.holdReason || ""),
    startedAt: source.holdStartedAt ? String(source.holdStartedAt) : null,
    heldByName: String(source.holdByName || ""),
    originalEndTime,
    originalEndDate,
    adjustedEndTime: shifted?.time || String(source.endTime || ""),
    adjustedEndDate: shifted?.date || String(source.endDate || source.scheduledDate || ""),
    currentHoldMs: openMs,
    totalHoldMs,
    projected: active,
    history,
  };
}

/** Same whole-minute total shown on the hold card, so the clock is not left a minute short. */
export function clockHoldMs(ms: number) {
  return Math.round(Math.max(0, Number(ms) || 0) / 60000) * 60000;
}

export function shiftZonedSlot(dateStr: string, timeStr: string, deltaMs: number, timeZone = APP_TIMEZONE) {
  const start = zonedInstant(dateStr, timeStr, timeZone);
  if (!start || !Number.isFinite(deltaMs)) return null;
  const parts = zonedNowParts(new Date(start.getTime() + deltaMs), timeZone);
  return { date: parts.date, time: parts.time };
}

export function formatHoldDuration(ms: number) {
  const minutes = Math.max(0, Math.round(Number(ms) / 60000));
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours}h ${rest}m` : `${hours}h`;
}

function objectFeatures(features: unknown): Record<string, unknown> | null {
  if (typeof features === "string" && features.trim()) {
    try {
      return objectFeatures(JSON.parse(features));
    } catch {
      return null;
    }
  }
  if (!features || typeof features !== "object" || Array.isArray(features)) return null;
  return features as Record<string, unknown>;
}

export function zonedInstant(dateStr: string, timeStr: string, timeZone = APP_TIMEZONE) {
  const [year, month, day] = dateStr.split("-").map(Number);
  const match = /^(\d{2}):(\d{2})/.exec(timeStr);
  if (!year || !month || !day || !match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const utcGuess = new Date(Date.UTC(year, month - 1, day, hour, minute, 0));
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    } as Intl.DateTimeFormatOptions).formatToParts(utcGuess);
  } catch {
    return new Date(Date.UTC(year, month - 1, day, hour - 3, minute, 0));
  }
  const bag: Record<string, string> = {};
  for (const part of parts) bag[part.type] = part.value;
  const hourPart = Number(bag.hour);
  const asUtc = Date.UTC(
    Number(bag.year),
    Number(bag.month) - 1,
    Number(bag.day),
    hourPart === 24 ? 0 : hourPart,
    Number(bag.minute),
    Number(bag.second),
  );
  return new Date(utcGuess.getTime() - (asUtc - utcGuess.getTime()));
}

export const PAST_SCHEDULE_MESSAGE = "You cannot schedule a task in the past. Please select a future date and time.";

export const OVERDUE_COMPLETE_HINT =
  "Past expected end. Update progress and submit for review when work is complete.";
export const OVERDUE_SUBMIT_HINT =
  "Progress is at 100%. Submit this task for review to finish.";

/** Project register / edit scheduling — past dates + any start/end time on today. */
export const PROJECT_REGISTRATION_SCHEDULE_OPTIONS = {
  allowHistoricalDates: true,
  allowEarlierTodayTimes: true,
} as const;

export type PastScheduleOptions = {
  allowHistoricalDates?: boolean;
  allowEarlierTodayTimes?: boolean;
};

export function isHistoricalScheduledDate(dateStr: string, now: number | Date = Date.now()) {
  const date = String(dateStr || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  return date < zonedNowParts(now).date;
}

export function resolveScheduleOverdueCalendarDay(
  features: unknown,
  fallbackDate = "",
): string {
  const source = objectFeatures(features);
  const day = String(
    source?.expectedEndDate || source?.endDate || source?.scheduledDate || fallbackDate || "",
  ).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : "";
}

export function isPastScheduledCalendarDay(
  scheduledDateIso: string,
  now: number | Date = Date.now(),
  timeZone = APP_TIMEZONE,
  extraTimeMinutes = 0,
): boolean {
  const day = String(scheduledDateIso || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const extraMs = Math.max(0, Number(extraTimeMinutes || 0)) * 60_000;
  const momentMs = typeof now === "number" ? now : now.getTime();
  if (extraMs > 0) {
    const [year, month, dom] = day.split("-").map(Number);
    const nextDay = new Date(Date.UTC(year, month - 1, dom + 1)).toISOString().slice(0, 10);
    const dayAfterStart = zonedInstant(nextDay, "00:00", timeZone);
    if (dayAfterStart) {
      return momentMs >= dayAfterStart.getTime() + extraMs;
    }
  }
  const today = zonedNowParts(now, timeZone).date;
  return today > day;
}

export function getLatestRevisionGraceEndMs(features: unknown): number | null {
  const source = objectFeatures(features) || {};
  const history = Array.isArray(source.scheduleAdjustments) ? source.scheduleAdjustments : [];
  let latestGrantedAt = 0;
  let latestGraceEnd = 0;
  for (const row of history) {
    const entry = row as { type?: string; graceUntil?: string; grantedAt?: string };
    if (String(entry.type || "") !== "extra_time_granted") continue;
    const until = entry.graceUntil ? new Date(entry.graceUntil).getTime() : NaN;
    const grantedAt = entry.grantedAt ? new Date(entry.grantedAt).getTime() : 0;
    if (Number.isNaN(until)) continue;
    if (grantedAt >= latestGrantedAt) {
      latestGrantedAt = grantedAt;
      latestGraceEnd = until;
    }
  }
  return latestGraceEnd || null;
}

export function isWithinRevisionGrace(features: unknown, now: number | Date = Date.now()): boolean {
  const graceEnd = getLatestRevisionGraceEndMs(features);
  if (!graceEnd) return false;
  const momentMs = typeof now === "number" ? now : now.getTime();
  return momentMs < graceEnd;
}

export function scheduleExcuseEntries(features: unknown) {
  const source = objectFeatures(features) || {};
  return Array.isArray(source.scheduleExcuses) ? (source.scheduleExcuses as Record<string, unknown>[]) : [];
}

export function excuseForScheduledDate(features: unknown, scheduledDate: string) {
  const date = String(scheduledDate || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  return scheduleExcuseEntries(features).find(
    (entry) => String(entry.date || "").slice(0, 10) === date,
  ) || null;
}

export function isScheduledDayExcused(features: unknown, scheduledDate: string) {
  return Boolean(excuseForScheduledDate(features, scheduledDate));
}

export function excuseSnapshot(features: unknown, scheduledDate?: string) {
  const source = objectFeatures(features) || {};
  const date = String(scheduledDate || source.scheduledDate || "").slice(0, 10);
  const entry = excuseForScheduledDate(features, date);
  if (!entry) {
    return { active: false, reason: "", excusedAt: null as string | null, excusedByName: "", date: "" };
  }
  return {
    active: true,
    reason: String(entry.reason || ""),
    excusedAt: entry.excusedAt ? String(entry.excusedAt) : null,
    excusedByName: String(entry.userName || ""),
    date: String(entry.date || date),
  };
}

function scheduleExcuseEvaluation(
  features: Record<string, unknown> | null,
  scheduledDate: string,
  base: Partial<ScheduledEvaluation>,
  dbStatus: string,
): ScheduledEvaluation | null {
  const status = String(dbStatus || "").toLowerCase();
  if (status === "completed" || status === "pending_review") return null;
  const excuse = excuseForScheduledDate(features, scheduledDate);
  if (!excuse) return null;
  const reason = String(excuse.reason || "").trim();
  return {
    scheduled: true,
    status: "excused",
    canUpdateProgress: false,
    canStartTask: false,
    reason: reason ? `Excused: ${reason}` : "Excused for this scheduled day.",
    startAt: base.startAt ?? null,
    endAt: base.endAt ?? null,
    dateLabel: base.dateLabel ?? "",
    startLabel: base.startLabel ?? "",
    endLabel: base.endLabel ?? "",
    onHold: false,
  };
}

export function isScheduledTaskOverdue(
  task: { extraTimeMinutes?: number | null },
  features: unknown,
  overdueDay: string,
  now: number | Date = Date.now(),
  timeZone = APP_TIMEZONE,
): boolean {
  if (!overdueDay) return false;
  const scheduledDate = String(objectFeatures(features)?.scheduledDate || "").slice(0, 10);
  if (isScheduledDayExcused(features, scheduledDate)) return false;
  const momentMs = typeof now === "number" ? now : now.getTime();
  const graceEnd = getLatestRevisionGraceEndMs(features);
  if (graceEnd) {
    return momentMs >= graceEnd;
  }
  const extra = Math.max(0, Number(task?.extraTimeMinutes || 0));
  return isPastScheduledCalendarDay(overdueDay, now, timeZone, extra);
}

/** Initial status only — scheduled work period already ended when the project task is first saved. Keep in sync with backend. */
export function shouldAutoCompleteNewProjectTask(
  task: {
    scheduledDate?: string | null;
    endTime?: string | null;
    durationMode?: string;
    features?: unknown;
  },
  now: number | Date = Date.now(),
) {
  const date = String(task?.scheduledDate || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  if (isDurationBasedProjectTask(task)) {
    return isHistoricalScheduledDate(date, now);
  }
  if (isHistoricalScheduledDate(date, now)) return true;

  const current = zonedNowParts(now);
  if (date !== current.date) return false;

  const endMatch = /^(\d{2}:\d{2})/.exec(String(task?.endTime || ""));
  const endTime = endMatch?.[1] || "";
  if (!/^\d{2}:\d{2}$/.test(endTime)) return false;

  if (current.time >= endTime) return true;

  const endAt = zonedInstant(date, endTime);
  if (!endAt) return false;

  const moment = now instanceof Date ? now : new Date(now);
  return moment.getTime() >= endAt.getTime();
}

export function zonedNowParts(now: number | Date = Date.now(), timeZone = APP_TIMEZONE) {
  const instant = now instanceof Date ? now : new Date(now);
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    } as Intl.DateTimeFormatOptions).formatToParts(instant);
    const bag: Record<string, string> = {};
    for (const part of parts) bag[part.type] = part.value;
    const hour = bag.hour === "24" ? "00" : String(bag.hour).padStart(2, "0");
    return {
      date: `${bag.year}-${bag.month}-${bag.day}`,
      time: `${hour}:${String(bag.minute).padStart(2, "0")}`,
    };
  } catch {
    const shifted = new Date(instant.getTime() + 3 * 60 * 60 * 1000);
    return { date: shifted.toISOString().slice(0, 10), time: shifted.toISOString().slice(11, 16) };
  }
}

export function scheduleSignature(task: {
  scheduledDate?: string;
  startTime?: string;
  endTime?: string;
  expectedEndDate?: string;
  expectedEndTime?: string;
  endDate?: string;
}) {
  const endDate = String(task.expectedEndDate || task.endDate || task.scheduledDate || "").slice(0, 10);
  const endTime = String(task.expectedEndTime || task.endTime || "").slice(0, 5);
  return [
    String(task.scheduledDate || "").slice(0, 10),
    String(task.startTime || "").slice(0, 5),
    endDate,
    endTime,
  ].join("|");
}

export function scheduleRangeError(input: {
  scheduledDate?: string;
  startTime?: string;
  expectedEndDate?: string;
  expectedEndTime?: string;
  endDate?: string;
  endTime?: string;
}) {
  const startDate = String(input?.scheduledDate || "").slice(0, 10);
  const endDate = String(input?.expectedEndDate || input?.endDate || startDate).slice(0, 10);
  const startTime = String(input?.startTime || "").slice(0, 5);
  const endTime = String(input?.expectedEndTime || input?.endTime || "").slice(0, 5);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) return "Start date is required.";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(endDate)) return "Expected end date is required.";
  if (!/^\d{2}:\d{2}$/.test(startTime)) return "Start time is required.";
  if (!/^\d{2}:\d{2}$/.test(endTime)) return "Expected end time is required.";
  if (endDate < startDate) return "Expected end date cannot be earlier than the start date.";
  if (endDate === startDate && endTime <= startTime) {
    return "When the start and expected end are on the same day, expected end time must be later than start time.";
  }
  return "";
}

export function isStandaloneManualStartTask(task: {
  features?: unknown;
  durationMode?: string;
} | null | undefined) {
  const features = objectFeatures(task?.features);
  if (!features?.standaloneClientTask) return false;
  return !isDurationBasedProjectTask(task);
}

export function standaloneExpectedEndInstant(
  features: unknown,
  occurrence?: { expectedEndDate?: string; expectedEndTime?: string; endTime?: string; scheduledDate?: string } | null,
): Date | null {
  const f = objectFeatures(features);
  const endDate = String(
    f?.expectedEndDate
    || f?.endDate
    || occurrence?.expectedEndDate
    || occurrence?.scheduledDate
    || "",
  ).slice(0, 10);
  const endTime = String(
    f?.expectedEndTime
    || f?.endTime
    || occurrence?.expectedEndTime
    || occurrence?.endTime
    || "",
  ).slice(0, 5);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(endDate) || !/^\d{2}:\d{2}$/.test(endTime)) return null;
  return zonedInstant(endDate, endTime);
}

export function isStandaloneExpectedEndInPast(
  features: unknown,
  now: number | Date = Date.now(),
  occurrence?: { expectedEndDate?: string; expectedEndTime?: string; endTime?: string; scheduledDate?: string } | null,
) {
  const end = standaloneExpectedEndInstant(features, occurrence);
  if (!end) return false;
  const moment = now instanceof Date ? now.getTime() : now;
  return end.getTime() <= moment;
}

export function isGeneralStandaloneDeadlineInPast(
  deadline: Date | string | null | undefined,
  now: number | Date = Date.now(),
) {
  if (!deadline) return false;
  const end = deadline instanceof Date ? deadline : new Date(deadline);
  if (Number.isNaN(end.getTime())) return false;
  const moment = now instanceof Date ? now.getTime() : now;
  return end.getTime() <= moment;
}

export function parseWorkingHoursWindow(hours: string): { start: string; end: string } {
  const match = /^(\d{2}:\d{2})\s*-\s*(\d{2}:\d{2})$/.exec(String(hours || "").trim());
  if (!match) return { start: "09:00", end: "17:00" };
  const start = match[1];
  const end = match[2];
  return end > start ? { start, end } : { start: "09:00", end: "17:00" };
}

function companyWorkingWindow(features: Record<string, unknown> | null): { start: string; end: string } {
  const hours = String(features?.companyWorkingHours || features?.workingHours || "09:00-17:00");
  return parseWorkingHoursWindow(hours);
}

/** Empty string when the slot is allowed. Unscheduled tasks are allowed. */
export function pastScheduleError(
  task: {
    scheduledDate?: string;
    startTime?: string;
    endTime?: string;
    durationMode?: string;
    features?: unknown;
  },
  now: number | Date = Date.now(),
  options: PastScheduleOptions = {},
) {
  const date = String(task.scheduledDate || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return "";
  const durationBased = isDurationBasedProjectTask(task);
  const start = String(task.startTime || "").slice(0, 5);
  const end = String(task.endTime || "").slice(0, 5);
  const rangeErr = scheduleRangeError({
    scheduledDate: date,
    startTime: start,
    expectedEndDate: String((task as { expectedEndDate?: string }).expectedEndDate || "").slice(0, 10),
    expectedEndTime: String((task as { expectedEndTime?: string }).expectedEndTime || "").slice(0, 5),
    endDate: String((task as { endDate?: string }).endDate || "").slice(0, 10),
    endTime: end,
  });
  if (rangeErr && start && end && !(task as { expectedEndDate?: string }).expectedEndDate) {
    return rangeErr;
  }
  if (start && end && end <= start && !(task as { expectedEndDate?: string }).expectedEndDate) {
    return "End time must be later than the start time.";
  }
  const current = zonedNowParts(now);
  if (date < current.date) {
    if (options.allowHistoricalDates) return "";
    return PAST_SCHEDULE_MESSAGE;
  }
  if (date === current.date) {
    if (options.allowEarlierTodayTimes) return "";
    if (durationBased) {
      const feat = objectFeatures(task.features) || (task as Record<string, unknown>);
      const window = companyWorkingWindow(feat);
      if (current.time >= window.end) return PAST_SCHEDULE_MESSAGE;
      return "";
    }
    if (!/^\d{2}:\d{2}$/.test(start) || start <= current.time) return PAST_SCHEDULE_MESSAGE;
  }
  return "";
}

export function changedScheduleError(
  task: { id?: string; scheduledDate?: string; startTime?: string; endTime?: string },
  originalSchedules: Record<string, string>,
  now: number | Date = Date.now(),
  options: PastScheduleOptions = {},
) {
  if (!task.scheduledDate) return "";
  if (task.id && originalSchedules[task.id] === scheduleSignature(task)) return "";
  const friday = fridayScheduleErrorForChange(task, originalSchedules, scheduleSignature);
  if (friday) return friday;
  return pastScheduleError(task, now, options);
}

function clockLabel(value: string) {
  const match = /^(\d{2}):(\d{2})/.exec(value);
  if (!match) return "";
  return new Date(2000, 0, 1, Number(match[1]), Number(match[2])).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });
}

function dateLabel(dateStr: string) {
  const [year, month, day] = dateStr.split("-").map(Number);
  if (!year || !month || !day) return "No scheduled date";
  return new Date(year, month - 1, day).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function isDurationBasedProjectTask(task: {
  durationMode?: string;
  features?: unknown;
} | null | undefined) {
  const fromTask = String((task as { durationMode?: string })?.durationMode || "").toLowerCase();
  if (fromTask === "duration") return true;
  const features = objectFeatures(task?.features);
  return String(features?.durationMode || "").toLowerCase() === "duration";
}

export function durationTaskActualStart(features: unknown): string {
  const source = objectFeatures(features);
  if (source?.actualStartAt) return String(source.actualStartAt);
  if (source?.actualStartedAt) return String(source.actualStartedAt);
  return "";
}

export function durationTaskExpectedEndMs(features: unknown): number | null {
  const source = objectFeatures(features);
  if (source?.expectedEndAt) {
    const ms = new Date(String(source.expectedEndAt)).getTime();
    if (!Number.isNaN(ms)) return ms;
  }
  const endDate = String(source?.expectedEndDate || source?.endDate || "").slice(0, 10);
  const endTime = String(source?.expectedEndTime || source?.endTime || "").slice(0, 5);
  if (/^\d{4}-\d{2}-\d{2}$/.test(endDate) && /^\d{2}:\d{2}$/.test(endTime)) {
    const instant = zonedInstant(endDate, endTime);
    if (instant) return instant.getTime();
  }
  const expected = computeExpectedEndForFeatures(features);
  if (expected?.endAt) return expected.endAt.getTime();
  if (!source) return null;
  const started = durationTaskActualStart(source);
  const minutes = Math.max(0, Number(source.estimatedDurationMinutes) || 0);
  if (!started || minutes <= 0) return null;
  const startMs = new Date(started).getTime();
  if (Number.isNaN(startMs)) return null;
  return startMs + minutes * 60_000;
}

export function durationExpectedEndParts(features: unknown, timeZone = APP_TIMEZONE) {
  const endMs = durationTaskExpectedEndMs(features);
  if (endMs == null) return null;
  const parts = zonedNowParts(new Date(endMs), timeZone);
  return { date: parts.date, time: parts.time, endAt: new Date(endMs) };
}

export function formatDurationExpectedEnd(
  features: unknown,
  localeOpts: Intl.DateTimeFormatOptions = {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  },
): string {
  const endMs = durationTaskExpectedEndMs(features);
  if (endMs == null) return "";
  return new Date(endMs).toLocaleString("en-US", localeOpts);
}

export function durationTaskActualEnd(
  features: unknown,
  completedAt?: string | Date | null,
): string {
  const source = objectFeatures(features);
  if (source?.actualCompletedAt) return String(source.actualCompletedAt);
  if (completedAt) {
    const parsed = new Date(completedAt);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return "";
}

export function formatEstimatedMinutesLabel(minutes?: number | null): string {
  const total = Math.max(0, Number(minutes) || 0);
  if (!total) return "—";
  const hours = Math.floor(total / 60);
  const mins = total % 60;
  if (hours && mins) return `${hours}h ${mins}m`;
  if (hours) return `${hours}h`;
  return `${mins}m`;
}

function resolveEstimatedDuration(features: Record<string, unknown>) {
  const unit = String(features.durationUnit || "hours").toLowerCase();
  const value = Number(features.estimatedDurationValue);
  if (Number.isFinite(value) && value > 0) {
    return { unit, value };
  }
  const minutes = Number(features.estimatedDurationMinutes) || 0;
  if (minutes > 0) return { unit: "hours", value: minutes / 60 };
  return null;
}

function evaluateManualStartSlotTask(
  task: { status?: string; progress?: number; extraTimeMinutes?: number },
  features: Record<string, unknown>,
  slot: {
    date: string;
    endDate: string;
    startTime: string;
    endTime: string;
    startAt: Date | null;
    endAt: Date | null;
  },
  nowMs: number,
): ScheduledEvaluation {
  const progress = Number(task?.progress ?? 0);
  const dbStatus = String(task?.status || "pending").toLowerCase();
  const actualStart = durationTaskActualStart(features);
  const startedAt = actualStart ? new Date(actualStart) : null;
  const extraMs = Math.max(0, Number(task?.extraTimeMinutes || 0)) * 60_000;
  const endAt = slot.endAt ? new Date(slot.endAt.getTime() + extraMs) : null;
  const base: ScheduledEvaluation = {
    scheduled: true,
    status: "pending",
    dateLabel: dateLabel(slot.date),
    startLabel: startedAt && !Number.isNaN(startedAt.getTime())
      ? startedAt.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
      : clockLabel(slot.startTime),
    endLabel: endAt
      ? endAt.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
      : clockLabel(slot.endTime),
    startAt: startedAt && !Number.isNaN(startedAt.getTime()) ? startedAt : slot.startAt,
    endAt,
    onHold: false,
    canUpdateProgress: false,
    reason: "",
  };

  if (dbStatus === "pending_review") {
    return {
      ...base,
      status: "pending_review",
      canUpdateProgress: false,
      canStartTask: false,
      reason: "This task is awaiting manager review.",
    };
  }

  if (dbStatus === "completed") {
    return {
      ...base,
      status: "completed",
      canUpdateProgress: false,
      canStartTask: false,
      reason: "This task is completed. Progress can no longer be changed.",
    };
  }

  const excusedManual = scheduleExcuseEvaluation(
    features,
    String(slot.date || "").slice(0, 10),
    base,
    dbStatus,
  );
  if (excusedManual) return excusedManual;

  const overdueDay = resolveScheduleOverdueCalendarDay(features, slot.endDate || slot.date);
  if (overdueDay && isScheduledTaskOverdue(task, features, overdueDay, nowMs)) {
    if (progress >= 100) {
      return {
        ...base,
        status: "overdue",
        canUpdateProgress: false,
        canStartTask: false,
        reason: OVERDUE_SUBMIT_HINT,
      };
    }
    return {
      ...base,
      status: "overdue",
      canUpdateProgress: false,
      canStartTask: false,
      reason: "This task is overdue. Only a manager or authorized assigner can update it.",
    };
  }

  const revisionGrace = isWithinRevisionGrace(features, nowMs);

  if (!actualStart) {
    const legacyStarted = dbStatus === "in_progress";
    return {
      ...base,
      status: legacyStarted ? "in_progress" : "pending",
      canUpdateProgress: legacyStarted,
      canStartTask: !legacyStarted,
      reason: legacyStarted
        ? revisionGrace
          ? "Revision time is active. Apply fixes, then submit for review before this window ends."
          : ""
        : "Click Start when you begin working on this task.",
    };
  }

  return {
    ...base,
    status: "in_progress",
    canUpdateProgress: true,
    canStartTask: false,
    reason: revisionGrace
      ? "Revision time is active. Apply fixes, then submit for review before this window ends."
      : "",
  };
}

function evaluateDurationProjectTask(
  task: { status?: string; progress?: number; features?: unknown; projectId?: string | null; extraTimeMinutes?: number | null },
  features: Record<string, unknown>,
  date: string,
  nowMs: number,
): ScheduledEvaluation {
  const progress = Number(task?.progress ?? 0);
  const dbStatus = String(task?.status || "pending").toLowerCase();
  const actualStart = durationTaskActualStart(features);
  const spec = resolveEstimatedDuration(features);
  const estLabel = spec
    ? `${spec.value} ${formatDurationUnitLabel(spec.unit)}`
    : formatEstimatedMinutesLabel(Number(features?.estimatedDurationMinutes) || 0);
  const startedAt = actualStart ? new Date(actualStart) : null;
  const plannedStart = plannedStartInstantFromFeatures(features);
  const expectedEnd = durationExpectedEndParts(features);
  const endAt = expectedEnd?.endAt ?? null;
  const base = {
    scheduled: true,
    dateLabel: dateLabel(date),
    startLabel: startedAt && !Number.isNaN(startedAt.getTime())
      ? startedAt.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
      : plannedStart
        ? plannedStart.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
        : "",
    endLabel: expectedEnd?.endAt
      ? expectedEnd.endAt.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
      : estLabel,
    startAt: startedAt && !Number.isNaN(startedAt.getTime()) ? startedAt : plannedStart,
    endAt,
    onHold: false as const,
  };

  if (dbStatus === "pending_review") {
    return {
      ...base,
      status: "pending_review",
      canUpdateProgress: false,
      canStartTask: false,
      reason: "This task is awaiting manager review.",
    };
  }

  if (dbStatus === "completed") {
    return {
      ...base,
      status: "completed",
      canUpdateProgress: false,
      canStartTask: false,
      reason: "This task is completed. Progress can no longer be changed.",
    };
  }

  const excusedDuration = scheduleExcuseEvaluation(features, date, base, dbStatus);
  if (excusedDuration) return excusedDuration;

  const overdueDay = resolveScheduleOverdueCalendarDay(features, date);
  if (overdueDay && isScheduledTaskOverdue(task, features, overdueDay, nowMs)) {
    if (progress >= 100) {
      return {
        ...base,
        status: "overdue",
        canUpdateProgress: false,
        canStartTask: false,
        reason: OVERDUE_SUBMIT_HINT,
      };
    }
    return {
      ...base,
      status: "overdue",
      canUpdateProgress: false,
      canStartTask: false,
      reason: "This task is overdue. Only a manager or authorized assigner can update it.",
    };
  }

  const revisionGrace = isWithinRevisionGrace(features, nowMs);

  if (!actualStart) {
    const legacyStarted = dbStatus === "in_progress";
    return {
      ...base,
      status: legacyStarted ? "in_progress" : "pending",
      canUpdateProgress: legacyStarted,
      canStartTask: !legacyStarted,
      reason: legacyStarted
        ? revisionGrace
          ? "Revision time is active. Apply fixes, then submit for review before this window ends."
          : ""
        : "Click Start when you begin working on this task.",
    };
  }

  return {
    ...base,
    status: "in_progress",
    canUpdateProgress: true,
    canStartTask: false,
    reason: revisionGrace
      ? "Revision time is active. Apply fixes, then submit for review before this window ends."
      : "",
  };
}

export function evaluateScheduledTask(
  task: { status?: string; progress?: number; features?: unknown; durationMode?: string; extraTimeMinutes?: number | null } | null | undefined,
  now: number | Date = Date.now(),
): ScheduledEvaluation {
  const features = objectFeatures(task?.features);
  const durationBased = isDurationBasedProjectTask(task);
  const date = String(features?.scheduledDate || "").slice(0, 10);
  const workingWindow = durationBased && features ? companyWorkingWindow(features) : null;
  const startTime = durationBased
    ? String(features?.startTime || workingWindow?.start || "09:00").slice(0, 5)
    : String(features?.startTime || "");
  const endTime = durationBased
    ? (workingWindow?.end || "17:00")
    : String(features?.endTime || "");
  const empty: ScheduledEvaluation = {
    scheduled: false,
    status: null,
    canUpdateProgress: true,
    reason: "",
    startAt: null,
    endAt: null,
    dateLabel: "",
    startLabel: "",
    endLabel: "",
  };
  const endDate = String(
    features?.expectedEndDate || features?.endDate || date,
  ).slice(0, 10);
  const resolvedEndTime = String(features?.expectedEndTime || endTime || "").slice(0, 5);
  const startAt = /^\d{4}-\d{2}-\d{2}$/.test(date) ? zonedInstant(date, startTime) : null;
  const endAt =
    /^\d{4}-\d{2}-\d{2}$/.test(endDate) && /^\d{2}:\d{2}$/.test(resolvedEndTime)
      ? zonedInstant(endDate, resolvedEndTime)
      : null;
  const extraMs = Math.max(0, Number((task as { extraTimeMinutes?: number })?.extraTimeMinutes || 0)) * 60_000;
  const effectiveEndAt = endAt ? new Date(endAt.getTime() + extraMs) : null;
  const dbStatus = String(task?.status || "pending").toLowerCase();
  const isLifecycleScheduledTask =
    Boolean((task as { projectId?: string | null })?.projectId)
    || Boolean(features?.projectTask)
    || Boolean(features?.standaloneClientTask);

  if (isStandaloneManualStartTask(task) && features) {
    const momentMs = now instanceof Date ? now.getTime() : Number(now);
    const manualEval = evaluateManualStartSlotTask(task, features as Record<string, unknown>, {
      date,
      endDate,
      startTime,
      endTime: resolvedEndTime,
      startAt,
      endAt,
    }, momentMs);
    if (isTaskHoldActive(features)) {
      return {
        ...manualEval,
        status: "on_hold",
        onHold: true,
        canUpdateProgress: false,
        canStartTask: false,
        reason: "This task is on hold. Progress updates are locked until the task is resumed.",
      };
    }
    if (dbStatus === "pending_review") {
      return {
        ...manualEval,
        status: "pending_review",
        canUpdateProgress: false,
        canStartTask: false,
        reason: "This task is awaiting manager review.",
      };
    }
    return manualEval;
  }

  if (durationBased && isLifecycleScheduledTask && features) {
    const momentMs = now instanceof Date ? now.getTime() : now;
    const durationEval = evaluateDurationProjectTask(task, features, date, momentMs);
    if (isTaskHoldActive(features)) {
      return {
        ...durationEval,
        status: "on_hold",
        onHold: true,
        canUpdateProgress: false,
        canStartTask: false,
        reason: "This task is on hold. Progress updates are locked until the task is resumed.",
      };
    }
    if (dbStatus === "pending_review") {
      return {
        ...durationEval,
        status: "pending_review",
        canUpdateProgress: false,
        canStartTask: false,
        reason: "This task is awaiting manager review.",
      };
    }
    return durationEval;
  }

  if (isTaskHoldActive(features)) {
    return {
      scheduled: true,
      status: "on_hold",
      onHold: true,
      canUpdateProgress: false,
      reason: "This task is on hold. Progress updates are locked until the task is resumed.",
      startAt,
      endAt: effectiveEndAt,
      dateLabel: dateLabel(date),
      startLabel: clockLabel(startTime),
      endLabel: clockLabel(endTime),
    };
  }

  if (dbStatus === "pending_review") {
    return {
      scheduled: true,
      status: "pending_review",
      canUpdateProgress: false,
      reason: "This task is awaiting manager review.",
      startAt,
      endAt: effectiveEndAt,
      dateLabel: dateLabel(date),
      startLabel: clockLabel(startTime),
      endLabel: clockLabel(endTime),
    };
  }

  if (dbStatus === "completed") {
    return {
      scheduled: true,
      status: "completed",
      canUpdateProgress: false,
      reason: "This task is completed. Progress can no longer be changed.",
      startAt,
      endAt: effectiveEndAt,
      dateLabel: dateLabel(date),
      startLabel: clockLabel(startTime),
      endLabel: clockLabel(endTime),
    };
  }

  const excusedSlot = scheduleExcuseEvaluation(
    features as Record<string, unknown>,
    date,
    {
      startAt,
      endAt: effectiveEndAt,
      dateLabel: dateLabel(date),
      startLabel: clockLabel(startTime),
      endLabel: clockLabel(endTime),
    },
    dbStatus,
  );
  if (excusedSlot) return excusedSlot;

  if (!startAt || !effectiveEndAt || effectiveEndAt <= startAt) return empty;

  const progress = Number(task?.progress ?? 0);
  const moment = now instanceof Date ? now : new Date(now);
  const actualStart = durationTaskActualStart(features);
  const legacyStarted = dbStatus === "in_progress" || Boolean(actualStart);
  let status: ScheduledEvaluation["status"] = "in_progress";
  let canUpdateProgress = true;
  let canStartTask = false;
  let reason = "";
  if (moment < startAt) {
    if (legacyStarted) {
      status = "in_progress";
      canUpdateProgress = true;
      reason = "";
    } else {
      status = "pending";
      canUpdateProgress = false;
      canStartTask = Boolean(features?.standaloneClientTask);
      reason = canStartTask
        ? "Click Start when you begin working on this task."
        : "Progress updates are locked until the scheduled start time.";
    }
  } else {
    const overdueDay = resolveScheduleOverdueCalendarDay(features, date);
    if (overdueDay && isScheduledTaskOverdue(task, features, overdueDay, moment)) {
      status = "overdue";
      canUpdateProgress = false;
      canStartTask = false;
      reason = progress >= 100
        ? OVERDUE_SUBMIT_HINT
        : "This task is overdue. Only a manager or authorized assigner can update it.";
    } else if (isWithinRevisionGrace(features, moment)) {
      status = "in_progress";
      canUpdateProgress = true;
      reason = "Revision time is active. Apply fixes, then submit for review before this window ends.";
    }
  }

  return {
    scheduled: true,
    status,
    canUpdateProgress,
    canStartTask,
    reason,
    startAt,
    endAt: effectiveEndAt,
    dateLabel: dateLabel(date),
    startLabel: clockLabel(startTime),
    endLabel: clockLabel(endTime),
  };
}
