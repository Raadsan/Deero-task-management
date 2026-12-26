/** Wall-clock schedule for project tasks. Keep in sync with frontend/lib/scheduled-task-window.ts */
import {
  computeExpectedEndForFeatures,
  plannedStartInstant,
  resolveEstimatedDuration,
  formatDurationUnitLabel,
} from "./task-estimated-duration.js";

export const APP_TIMEZONE = process.env.APP_TIMEZONE || process.env.TZ || "Africa/Mogadishu";

export function isTaskHoldActive(features) {
  return Boolean(objectFeatures(features)?.holdActive);
}

export function objectFeatures(features) {
  if (typeof features === "string" && features.trim()) {
    try {
      return objectFeatures(JSON.parse(features));
    } catch {
      return null;
    }
  }
  if (!features || typeof features !== "object" || Array.isArray(features)) return null;
  return features;
}

export function zonedInstant(dateStr, timeStr, timeZone = APP_TIMEZONE) {
  const [year, month, day] = String(dateStr).split("-").map(Number);
  const match = /^(\d{2}):(\d{2})/.exec(String(timeStr || ""));
  if (!year || !month || !day || !match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const utcGuess = new Date(Date.UTC(year, month - 1, day, hour, minute, 0));
  let parts;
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
    }).formatToParts(utcGuess);
  } catch {
    return new Date(Date.UTC(year, month - 1, day, hour - 3, minute, 0));
  }
  const bag = {};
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

export const PROJECT_REGISTRATION_SCHEDULE_OPTIONS = {
  allowHistoricalDates: true,
  allowEarlierTodayTimes: true,
};

export function isHistoricalScheduledDate(dateStr, now = new Date()) {
  const date = String(dateStr || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  return date < zonedNowParts(now).date;
}

/** Last calendar day that must complete before the task becomes overdue (expected end day if set). */
export function resolveScheduleOverdueCalendarDay(features, fallbackDate = "") {
  const source = objectFeatures(features) || {};
  const day = String(
    source.expectedEndDate || source.endDate || source.scheduledDate || fallbackDate || "",
  ).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : "";
}

/** True when app-timezone "today" is after the given scheduled calendar day (overdue from the next day). */
export function isPastScheduledCalendarDay(
  scheduledDateIso,
  now = new Date(),
  timeZone = APP_TIMEZONE,
  extraTimeMinutes = 0,
) {
  const day = String(scheduledDateIso || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const extraMs = Math.max(0, Number(extraTimeMinutes || 0)) * 60_000;
  if (extraMs > 0) {
    const [year, month, dom] = day.split("-").map(Number);
    const nextDay = new Date(Date.UTC(year, month - 1, dom + 1)).toISOString().slice(0, 10);
    const dayAfterStart = zonedInstant(nextDay, "00:00", timeZone);
    const moment = now instanceof Date ? now : new Date(now);
    if (dayAfterStart) {
      return moment.getTime() >= dayAfterStart.getTime() + extraMs;
    }
  }
  const today = zonedNowParts(now, timeZone).date;
  return today > day;
}

/** Latest revision grace end (ms) from reject + extra_time_granted entries with graceUntil. */
export function getLatestRevisionGraceEndMs(features) {
  const source = objectFeatures(features) || {};
  const history = Array.isArray(source.scheduleAdjustments) ? source.scheduleAdjustments : [];
  let latestGrantedAt = 0;
  let latestGraceEnd = 0;
  for (const row of history) {
    if (String(row?.type || "") !== "extra_time_granted") continue;
    const until = row.graceUntil ? new Date(row.graceUntil).getTime() : NaN;
    const grantedAt = row.grantedAt ? new Date(row.grantedAt).getTime() : 0;
    if (Number.isNaN(until)) continue;
    if (grantedAt >= latestGrantedAt) {
      latestGrantedAt = grantedAt;
      latestGraceEnd = until;
    }
  }
  return latestGraceEnd || null;
}

/** Active revision window after reject + granted extra time (employee may work / submit). */
export function isWithinRevisionGrace(features, now = new Date()) {
  const graceEnd = getLatestRevisionGraceEndMs(features);
  if (!graceEnd) return false;
  const momentMs = (now instanceof Date ? now : new Date(now)).getTime();
  return momentMs < graceEnd;
}

export function scheduleExcuseEntries(features) {
  const source = objectFeatures(features) || {};
  return Array.isArray(source.scheduleExcuses) ? source.scheduleExcuses : [];
}

export function excuseForScheduledDate(features, scheduledDate) {
  const date = String(scheduledDate || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  return scheduleExcuseEntries(features).find(
    (entry) => String(entry?.date || "").slice(0, 10) === date,
  ) || null;
}

export function isScheduledDayExcused(features, scheduledDate) {
  return Boolean(excuseForScheduledDate(features, scheduledDate));
}

function scheduleExcuseEvaluation(features, scheduledDate, base, dbStatus) {
  const status = String(dbStatus || "").toLowerCase();
  if (status === "completed" || status === "pending_review") return null;
  const excuse = excuseForScheduledDate(features, scheduledDate);
  if (!excuse) return null;
  const reason = String(excuse.reason || "").trim();
  return {
    ...base,
    scheduled: true,
    status: "excused",
    canUpdateProgress: false,
    canStartTask: false,
    reason: reason ? `Excused: ${reason}` : "Excused for this scheduled day.",
    projectStatus: "EXCUSED",
    onHold: false,
  };
}

function calendarIsoFromTaskInstant(value, timeZone = APP_TIMEZONE) {
  if (!value) return "";
  const instant = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(instant.getTime())) return "";
  return zonedNowParts(instant, timeZone).date;
}

export function putScheduleExcuse(features, input) {
  const source = { ...(objectFeatures(features) || {}) };
  let date = String(source.scheduledDate || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    date = calendarIsoFromTaskInstant(input.taskStartDate);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    date = calendarIsoFromTaskInstant(input.taskDeadline);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return { ok: false, status: 400, error: "This task has no scheduled date to excuse." };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(source.scheduledDate || "").slice(0, 10))) {
    source.scheduledDate = date;
  }
  const taskStatus = String(input.taskStatus || "").toLowerCase();
  if (taskStatus === "completed" || taskStatus === "pending_review") {
    return { ok: false, status: 400, error: "Completed or review-pending tasks cannot be excused." };
  }
  if (source.holdActive) {
    return { ok: false, status: 400, error: "Resume the task from hold before filing an excuse." };
  }
  if (excuseForScheduledDate(source, date)) {
    return { ok: false, status: 400, error: "An excuse is already recorded for this scheduled day." };
  }
  const reason = String(input.reason || "").trim();
  if (reason.length > 500) {
    return { ok: false, status: 400, error: "Reason must be 500 characters or fewer." };
  }
  const manager = Boolean(input.manager);
  const today = zonedNowParts(input.now || new Date()).date;
  if (!manager && date !== today) {
    return { ok: false, status: 400, error: "You can only excuse work scheduled for today." };
  }
  const now = input.now instanceof Date ? input.now : new Date(input.now || Date.now());
  const event = {
    date,
    reason,
    excusedAt: now.toISOString(),
    userId: input.userId || null,
    userName: input.userName || "",
  };
  return {
    ok: true,
    features: {
      ...source,
      scheduledDate: String(source.scheduledDate || date).slice(0, 10),
      scheduleExcuses: [...scheduleExcuseEntries(source), event],
      projectStatus: "EXCUSED",
    },
  };
}

export function isScheduledTaskOverdue(task, features, overdueDay, now = new Date(), timeZone = APP_TIMEZONE) {
  if (!overdueDay) return false;
  const scheduledDate = String(objectFeatures(features)?.scheduledDate || "").slice(0, 10);
  if (isScheduledDayExcused(features, scheduledDate)) return false;
  const momentMs = (now instanceof Date ? now : new Date(now)).getTime();
  const graceEnd = getLatestRevisionGraceEndMs(features);
  if (graceEnd) {
    return momentMs >= graceEnd;
  }
  const extra = Math.max(0, Number(task?.extraTimeMinutes || 0));
  return isPastScheduledCalendarDay(overdueDay, now, timeZone, extra);
}

/** Initial status only — scheduled work period already ended when the project task is first saved. */
export function shouldAutoCompleteNewProjectTask(task, now = new Date()) {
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

export function zonedNowParts(now = new Date(), timeZone = APP_TIMEZONE) {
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
    }).formatToParts(instant);
    const bag = {};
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

export function scheduleSignature(task) {
  const endDate = String(task?.expectedEndDate || task?.endDate || task?.scheduledDate || "").slice(0, 10);
  const endTime = String(task?.expectedEndTime || task?.endTime || "").slice(0, 5);
  return [
    String(task?.scheduledDate || "").slice(0, 10),
    String(task?.startTime || "").slice(0, 5),
    endDate,
    endTime,
  ].join("|");
}

export function scheduleRangeError(input) {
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

export function isStandaloneManualStartTask(task) {
  const features = objectFeatures(task?.features);
  if (!features?.standaloneClientTask) return false;
  return !isDurationBasedProjectTask(task);
}

/** Expected end for standalone (client/general) scheduled tasks — not project registration tasks. */
export function standaloneExpectedEndInstant(features, occurrence = null) {
  const f = objectFeatures(features) || {};
  const endDate = String(
    f.expectedEndDate
    || f.endDate
    || occurrence?.expectedEndDate
    || occurrence?.scheduledDate
    || "",
  ).slice(0, 10);
  const endTime = String(
    f.expectedEndTime
    || f.endTime
    || occurrence?.expectedEndTime
    || occurrence?.endTime
    || "",
  ).slice(0, 5);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(endDate) || !/^\d{2}:\d{2}$/.test(endTime)) return null;
  return zonedInstant(endDate, endTime);
}

/** True when create-time auto-complete should apply (expected end at or before now). */
export function isStandaloneExpectedEndInPast(features, now = new Date(), occurrence = null) {
  const durationBased = isDurationBasedProjectTask({ features, durationMode: occurrence?.durationMode });
  if (durationBased && objectFeatures(features)?.standaloneClientTask) {
    const expected = computeExpectedEndForFeatures(features);
    if (expected?.endAt) {
      const moment = now instanceof Date ? now : new Date(now);
      return expected.endAt.getTime() <= moment.getTime();
    }
  }
  const end = standaloneExpectedEndInstant(features, occurrence);
  if (!end) return false;
  const moment = now instanceof Date ? now : new Date(now);
  return end.getTime() <= moment.getTime();
}

export function isGeneralStandaloneDeadlineInPast(deadline, now = new Date()) {
  if (!deadline) return false;
  const end = deadline instanceof Date ? deadline : new Date(deadline);
  if (Number.isNaN(end.getTime())) return false;
  const moment = now instanceof Date ? now : new Date(now);
  return end.getTime() <= moment.getTime();
}

export function parseWorkingHoursWindow(hours) {
  const match = /^(\d{2}:\d{2})\s*-\s*(\d{2}:\d{2})$/.exec(String(hours || "").trim());
  if (!match) return { start: "09:00", end: "17:00" };
  const start = match[1];
  const end = match[2];
  return end > start ? { start, end } : { start: "09:00", end: "17:00" };
}

export function isDurationBasedProjectTask(task) {
  const fromTask = String(task?.durationMode || "").toLowerCase();
  if (fromTask === "duration") return true;
  const features = objectFeatures(task?.features);
  return String(features?.durationMode || "").toLowerCase() === "duration";
}

export function durationTaskActualStart(features) {
  const source = objectFeatures(features);
  if (source?.actualStartAt) return String(source.actualStartAt);
  if (source?.actualStartedAt) return String(source.actualStartedAt);
  return "";
}

export function durationTaskExpectedEndMs(features) {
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

export function durationExpectedEndParts(features, timeZone = APP_TIMEZONE) {
  const endMs = durationTaskExpectedEndMs(features);
  if (endMs == null) return null;
  const parts = zonedNowParts(new Date(endMs), timeZone);
  return { date: parts.date, time: parts.time, endAt: new Date(endMs) };
}

export function formatEstimatedMinutesLabel(minutes) {
  const total = Math.max(0, Number(minutes) || 0);
  if (!total) return "—";
  const hours = Math.floor(total / 60);
  const mins = total % 60;
  if (hours && mins) return `${hours}h ${mins}m`;
  if (hours) return `${hours}h`;
  return `${mins}m`;
}

function formatScheduleDateLabel(dateStr) {
  const [year, month, day] = String(dateStr || "").split("-").map(Number);
  if (!year || !month || !day) return "No scheduled date";
  return new Date(year, month - 1, day).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function evaluateDurationProjectTask(task, features, date, now = new Date()) {
  const progress = Number(task?.progress ?? 0);
  const dbStatus = String(task?.status || "pending").toLowerCase();
  const actualStart = durationTaskActualStart(features);
  const spec = resolveEstimatedDuration(features);
  const estLabel = spec
    ? `${spec.value} ${formatDurationUnitLabel(spec.unit)}`
    : formatEstimatedMinutesLabel(Number(features?.estimatedDurationMinutes) || 0);
  const startedAt = actualStart ? new Date(actualStart) : null;
  const plannedStart = plannedStartInstant(features);
  const expectedEnd = durationExpectedEndParts(features);
  const moment = now instanceof Date ? now : new Date(now);
  const dateLabelText = formatScheduleDateLabel(date);
  const endAt = expectedEnd?.endAt ?? null;

  const base = {
    scheduled: true,
    dateLabel: dateLabelText,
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
    onHold: false,
    expectedEndDate: expectedEnd?.date || features?.expectedEndDate || null,
    expectedEndTime: expectedEnd?.time || features?.expectedEndTime || null,
  };

  if (dbStatus === "pending_review") {
    return {
      ...base,
      status: "pending_review",
      canUpdateProgress: false,
      canStartTask: false,
      reason: "This task is awaiting manager review.",
      projectStatus: "PENDING_REVIEW",
    };
  }

  if (dbStatus === "completed") {
    return {
      ...base,
      status: "completed",
      canUpdateProgress: false,
      canStartTask: false,
      reason: "This task is completed. Progress can no longer be changed.",
      projectStatus: "COMPLETED",
    };
  }

  const excused = scheduleExcuseEvaluation(features, date, base, dbStatus);
  if (excused) return excused;

  const overdueDay = resolveScheduleOverdueCalendarDay(features, date);
  if (overdueDay && isScheduledTaskOverdue(task, features, overdueDay, moment)) {
    if (progress >= 100) {
      return {
        ...base,
        status: "overdue",
        canUpdateProgress: false,
        canStartTask: false,
        reason: OVERDUE_SUBMIT_HINT,
        projectStatus: "OVERDUE",
      };
    }
    return {
      ...base,
      status: "overdue",
      canUpdateProgress: false,
      canStartTask: false,
      reason: "This task is overdue. Only a manager or authorized assigner can update it.",
      projectStatus: "OVERDUE",
    };
  }

  const revisionGrace = isWithinRevisionGrace(features, moment);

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
      projectStatus: legacyStarted ? "IN_PROGRESS" : "PENDING",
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
    projectStatus: "IN_PROGRESS",
  };
}

function companyWorkingWindow(features) {
  const hours = String(features?.companyWorkingHours || features?.workingHours || "09:00-17:00");
  return parseWorkingHoursWindow(hours);
}

/** Empty string when the slot is allowed. Unscheduled tasks are allowed. */
export function pastScheduleError(task, now = new Date(), options = {}) {
  const date = String(task?.scheduledDate || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return "";
  const durationBased = isDurationBasedProjectTask(task);
  const start = String(task?.startTime || "").slice(0, 5);
  const end = String(task?.endTime || "").slice(0, 5);
  const rangeErr = scheduleRangeError({
    scheduledDate: date,
    startTime: start,
    expectedEndDate: String(task?.expectedEndDate || task?.endDate || "").slice(0, 10),
    expectedEndTime: String(task?.expectedEndTime || task?.endTime || "").slice(0, 5),
    endDate: String(task?.endDate || "").slice(0, 10),
    endTime: end,
  });
  if (rangeErr && start && end) return rangeErr;
  if (start && end && end <= start && !task?.expectedEndDate) {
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
      const window = companyWorkingWindow(objectFeatures(task?.features) || task);
      if (current.time >= window.end) return PAST_SCHEDULE_MESSAGE;
      return "";
    }
    if (!/^\d{2}:\d{2}$/.test(start) || start <= current.time) return PAST_SCHEDULE_MESSAGE;
  }
  return "";
}

export function isScheduleManager(role) {
  const name = String(role || "").toLowerCase().replace(/[_-]+/g, " ").trim();
  return name === "admin" || name === "superadmin" || name.includes("superadmin") || name.includes("manager");
}

const HOLD_FIELD_KEYS = [
  "holdActive",
  "holdReason",
  "holdStartedAt",
  "holdById",
  "holdByName",
  "originalEndTime",
  "originalEndDate",
  "totalHoldMs",
  "holdHistory",
  "endDate",
];

/** Same whole-minute total shown on the hold card, so the clock is not left a minute short. */
export function clockHoldMs(ms) {
  return Math.round(Math.max(0, Number(ms) || 0) / 60000) * 60000;
}

/** Rebuild the saved end from the original end plus completed hold time. */
export function applyStoredAdjustedEnd(features) {
  const source = { ...(objectFeatures(features) || {}) };
  const originalEndTime = String(source.originalEndTime || "").slice(0, 5);
  const originalEndDate = String(source.originalEndDate || source.scheduledDate || "").slice(0, 10);
  if (!/^\d{2}:\d{2}$/.test(originalEndTime) || !/^\d{4}-\d{2}-\d{2}$/.test(originalEndDate)) return source;
  const shifted = shiftZonedSlot(originalEndDate, originalEndTime, clockHoldMs(source.totalHoldMs));
  if (!shifted) return source;
  source.endTime = shifted.time;
  source.endDate = shifted.date;
  source.expectedEndTime = shifted.time;
  source.expectedEndDate = shifted.date;
  return source;
}

/** Generic task edits cannot change hold history or replace the original end. */
export function lockHoldFields(previousFeatures, nextFeatures) {
  const previous = objectFeatures(previousFeatures) || {};
  const next = { ...(objectFeatures(nextFeatures) || {}) };
  for (const key of HOLD_FIELD_KEYS) {
    if (previous[key] !== undefined) next[key] = previous[key];
    else delete next[key];
  }
  if (next.originalEndTime) return applyStoredAdjustedEnd(next);
  return next;
}

export function shiftZonedSlot(dateStr, timeStr, deltaMs, timeZone = APP_TIMEZONE) {
  const start = zonedInstant(dateStr, timeStr, timeZone);
  if (!start || !Number.isFinite(deltaMs)) return null;
  const parts = zonedNowParts(new Date(start.getTime() + deltaMs), timeZone);
  return { date: parts.date, time: parts.time };
}

function scheduledSlot(features) {
  const date = String(features?.scheduledDate || "").slice(0, 10);
  const stored = applyStoredAdjustedEnd(features);
  const endDate = String(
    stored.expectedEndDate || stored.endDate || features?.expectedEndDate || features?.endDate || date,
  ).slice(0, 10);
  const durationBased = String(features?.durationMode || "").toLowerCase() === "duration";
  if (durationBased) {
    const actualStart = durationTaskActualStart(features);
    const expected = durationExpectedEndParts(features);
    if (actualStart && expected?.endAt) {
      const startedAt = new Date(actualStart);
      const startParts = zonedNowParts(startedAt);
      return {
        date,
        endDate: expected.date,
        startTime: startParts.time,
        endTime: expected.time,
        startAt: startedAt,
        endAt: expected.endAt,
      };
    }
    const workingWindow = companyWorkingWindow(features);
    const startTime = String(workingWindow?.start || "09:00").slice(0, 5);
    const endTime = String(workingWindow?.end || "17:00").slice(0, 5);
    const startAt = /^\d{4}-\d{2}-\d{2}$/.test(date) ? zonedInstant(date, startTime) : null;
    const endAt = /^\d{4}-\d{2}-\d{2}$/.test(endDate) ? zonedInstant(endDate, endTime) : null;
    return { date, endDate, startTime, endTime, startAt, endAt };
  }
  const startTime = String(features?.startTime || "").slice(0, 5);
  const endTime = String(
    stored.expectedEndTime || stored.endTime || features?.expectedEndTime || features?.endTime || "",
  ).slice(0, 5);
  const startAt = /^\d{4}-\d{2}-\d{2}$/.test(date) ? zonedInstant(date, startTime) : null;
  const endAt = /^\d{4}-\d{2}-\d{2}$/.test(endDate) && /^\d{2}:\d{2}$/.test(endTime)
    ? zonedInstant(endDate, endTime)
    : null;
  return { date, endDate, startTime, endTime, startAt, endAt };
}

function evaluateManualStartSlotTask(task, features, slot, now = new Date()) {
  const progress = Number(task?.progress ?? 0);
  const dbStatus = String(task?.status || "pending").toLowerCase();
  const actualStart = durationTaskActualStart(features);
  const startedAt = actualStart ? new Date(actualStart) : null;
  const moment = now instanceof Date ? now : new Date(now);
  const extraMs = Math.max(0, Number(task?.extraTimeMinutes || 0)) * 60_000;
  const endAt = slot.endAt ? new Date(slot.endAt.getTime() + extraMs) : null;
  const dateLabelText = formatScheduleDateLabel(slot.date);

  const base = {
    scheduled: true,
    dateLabel: dateLabelText,
    startLabel: startedAt && !Number.isNaN(startedAt.getTime())
      ? startedAt.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
      : clockLabel(slot.startTime),
    endLabel: endAt
      ? endAt.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
      : clockLabel(slot.endTime),
    startAt: startedAt && !Number.isNaN(startedAt.getTime()) ? startedAt : slot.startAt,
    endAt,
    onHold: false,
    expectedEndDate: slot.endDate,
    expectedEndTime: slot.endTime,
  };

  if (dbStatus === "pending_review") {
    return {
      ...base,
      status: "pending_review",
      canUpdateProgress: false,
      canStartTask: false,
      reason: "This task is awaiting manager review.",
      projectStatus: "PENDING_REVIEW",
    };
  }

  if (dbStatus === "completed") {
    return {
      ...base,
      status: "completed",
      canUpdateProgress: false,
      canStartTask: false,
      reason: "This task is completed. Progress can no longer be changed.",
      projectStatus: "COMPLETED",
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
  if (overdueDay && isScheduledTaskOverdue(task, features, overdueDay, moment)) {
    if (progress >= 100) {
      return {
        ...base,
        status: "overdue",
        canUpdateProgress: false,
        canStartTask: false,
        reason: OVERDUE_SUBMIT_HINT,
        projectStatus: "OVERDUE",
      };
    }
    return {
      ...base,
      status: "overdue",
      canUpdateProgress: false,
      canStartTask: false,
      reason: "This task is overdue. Only a manager or authorized assigner can update it.",
      projectStatus: "OVERDUE",
    };
  }

  const revisionGrace = isWithinRevisionGrace(features, moment);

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
      projectStatus: legacyStarted ? "IN_PROGRESS" : "PENDING",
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
    projectStatus: "IN_PROGRESS",
  };
}

function clockLabel(value) {
  const match = /^(\d{2}):(\d{2})/.exec(String(value || ""));
  if (!match) return "";
  return new Date(2000, 0, 1, Number(match[1]), Number(match[2])).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });
}

export function holdSnapshot(features, now = new Date()) {
  const source = objectFeatures(features) || {};
  const history = Array.isArray(source.holdHistory) ? source.holdHistory : [];
  const active = Boolean(source.holdActive);
  const moment = now instanceof Date ? now : new Date(now);
  const started = source.holdStartedAt ? new Date(source.holdStartedAt) : null;
  const openMs = active && started && !Number.isNaN(started.getTime())
    ? Math.max(0, moment.getTime() - started.getTime())
    : 0;
  const completedMs = Math.max(0, Number(source.totalHoldMs) || 0);
  const totalHoldMs = completedMs + openMs;
  const durationBased = String(source.durationMode || "").toLowerCase() === "duration";
  const computedDurationEnd = durationBased && durationTaskActualStart(source)
    ? durationExpectedEndParts(source)
    : null;
  let originalEndTime = String(source.originalEndTime || source.endTime || "").slice(0, 5);
  let originalEndDate = String(source.originalEndDate || source.scheduledDate || "").slice(0, 10);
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
    startedAt: source.holdStartedAt || null,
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

function holdEvent(action, details) {
  return {
    action,
    taskId: details.taskId || null,
    reason: details.reason || "",
    holdStart: details.holdStart || null,
    resumeAt: details.resumeAt || null,
    holdDurationMs: details.holdDurationMs ?? null,
    totalHoldMs: details.totalHoldMs ?? 0,
    originalEndTime: details.originalEndTime || null,
    adjustedEndTime: details.adjustedEndTime || null,
    adjustedEndDate: details.adjustedEndDate || null,
    userId: details.userId || null,
    userName: details.userName || "",
  };
}

export function putTaskOnHold(features, input) {
  const source = { ...(objectFeatures(features) || {}) };
  const reason = String(input.reason || "").trim();
  if (!reason) return { ok: false, status: 400, error: "A reason is required" };
  if (reason.length > 500) return { ok: false, status: 400, error: "Reason must be 500 characters or fewer" };
  if (source.holdActive) return { ok: false, status: 400, error: "This task is already on hold" };
  const inputStatus = String(input.taskStatus || "").toLowerCase();
  if (Number(input.progress ?? 0) >= 100 || inputStatus === "completed" || inputStatus === "pending_review") {
    return { ok: false, status: 400, error: "Completed or review-pending tasks cannot be put on hold" };
  }
  const slot = scheduledSlot(source);
  if (!slot.startAt || !slot.endAt || slot.endAt <= slot.startAt) {
    return { ok: false, status: 400, error: "Set a start and end time before putting this task on hold" };
  }
  const now = input.now instanceof Date ? input.now : new Date(input.now || Date.now());
  const originalEndTime = String(source.originalEndTime || slot.endTime).slice(0, 5);
  const originalEndDate = String(source.originalEndDate || slot.endDate).slice(0, 10);
  const history = Array.isArray(source.holdHistory) ? source.holdHistory : [];
  const totalHoldMs = Math.max(0, Number(source.totalHoldMs) || 0);
  const next = {
    ...source,
    holdActive: true,
    holdReason: reason,
    holdStartedAt: now.toISOString(),
    holdById: input.userId || null,
    holdByName: input.userName || "",
    originalEndTime,
    originalEndDate,
    totalHoldMs,
    projectStatus: "ON_HOLD",
    holdHistory: [
      ...history,
      holdEvent("PUT_ON_HOLD", {
        taskId: input.taskId,
        reason,
        holdStart: now.toISOString(),
        totalHoldMs,
        originalEndTime,
        adjustedEndTime: slot.endTime,
        adjustedEndDate: slot.endDate,
        userId: input.userId,
        userName: input.userName,
      }),
    ],
  };
  delete next.overdueAt;
  return { ok: true, features: next };
}

export function resumeTaskHold(features, input) {
  const source = { ...(objectFeatures(features) || {}) };
  if (!source.holdActive || !source.holdStartedAt) {
    return { ok: false, status: 400, error: "This task is not on hold" };
  }
  const now = input.now instanceof Date ? input.now : new Date(input.now || Date.now());
  const started = new Date(source.holdStartedAt);
  if (Number.isNaN(started.getTime()) || now.getTime() < started.getTime()) {
    return { ok: false, status: 400, error: "The hold start time is invalid" };
  }
  const holdDurationMs = now.getTime() - started.getTime();
  const totalHoldMs = Math.max(0, Number(source.totalHoldMs) || 0) + holdDurationMs;
  const originalEndTime = String(source.originalEndTime || source.endTime || "").slice(0, 5);
  const originalEndDate = String(source.originalEndDate || source.endDate || source.scheduledDate || "").slice(0, 10);
  const shifted = shiftZonedSlot(originalEndDate, originalEndTime, totalHoldMs);
  if (!shifted) return { ok: false, status: 400, error: "The original end time is missing" };
  const history = Array.isArray(source.holdHistory) ? source.holdHistory : [];
  const next = applyStoredAdjustedEnd({
    ...source,
    holdActive: false,
    totalHoldMs,
    originalEndTime,
    originalEndDate,
    holdHistory: [
      ...history,
      holdEvent("RESUME", {
        taskId: input.taskId,
        reason: String(source.holdReason || ""),
        holdStart: source.holdStartedAt,
        resumeAt: now.toISOString(),
        holdDurationMs,
        totalHoldMs,
        originalEndTime,
        adjustedEndTime: shifted.time,
        adjustedEndDate: shifted.date,
        userId: input.userId,
        userName: input.userName,
      }),
    ],
  });
  return { ok: true, features: next };
}

/**
 * Scheduled tasks follow start/end. Other tasks are left to the deadline rules.
 * 100% progress does not complete a task until it is approved (status completed).
 * A task on hold never becomes overdue.
 */
function withExtraDeadline(endAt, extraTimeMinutes) {
  if (!endAt) return null;
  const extraMs = Math.max(0, Number(extraTimeMinutes || 0)) * 60_000;
  return new Date(endAt.getTime() + extraMs);
}

export function evaluateScheduledTask(task, now = new Date()) {
  const features = objectFeatures(task?.features);
  const durationBased = isDurationBasedProjectTask(task);
  const isLifecycleScheduledTask =
    Boolean(task?.projectId)
    || Boolean(features?.projectTask)
    || Boolean(features?.standaloneClientTask);
  const date = String(features?.scheduledDate || "").slice(0, 10);
  const dbStatus = String(task?.status || "pending").toLowerCase();

  if (isStandaloneManualStartTask(task) && features) {
    const slot = scheduledSlot(features);
    const manualEval = evaluateManualStartSlotTask(task, features, slot, now);
    if (isTaskHoldActive(features)) {
      return {
        ...manualEval,
        status: "on_hold",
        onHold: true,
        canUpdateProgress: false,
        canStartTask: false,
        reason: "This task is on hold. Progress updates are locked until the task is resumed.",
        projectStatus: "ON_HOLD",
      };
    }
    if (dbStatus === "pending_review") {
      return {
        ...manualEval,
        status: "pending_review",
        canUpdateProgress: false,
        canStartTask: false,
        reason: "This task is awaiting manager review.",
        projectStatus: "PENDING_REVIEW",
      };
    }
    return manualEval;
  }

  if (durationBased && isLifecycleScheduledTask && features) {
    const durationEval = evaluateDurationProjectTask(task, features, date, now);
    if (isTaskHoldActive(features)) {
      return {
        ...durationEval,
        status: "on_hold",
        onHold: true,
        canUpdateProgress: false,
        canStartTask: false,
        reason: "This task is on hold. Progress updates are locked until the task is resumed.",
        projectStatus: "ON_HOLD",
      };
    }
    if (dbStatus === "pending_review") {
      return {
        ...durationEval,
        status: "pending_review",
        canUpdateProgress: false,
        canStartTask: false,
        reason: "This task is awaiting manager review.",
        projectStatus: "PENDING_REVIEW",
      };
    }
    return durationEval;
  }

  const slot = scheduledSlot(features || {});
  const { startAt, endAt: slotEndAt } = slot;
  const endAt = withExtraDeadline(slotEndAt, task?.extraTimeMinutes);

  if (isTaskHoldActive(features)) {
    return {
      scheduled: true,
      status: "on_hold",
      onHold: true,
      canUpdateProgress: false,
      reason: "This task is on hold. Progress updates are locked until the task is resumed.",
      startAt,
      endAt,
      projectStatus: "ON_HOLD",
    };
  }

  if (dbStatus === "pending_review") {
    return {
      scheduled: true,
      status: "pending_review",
      onHold: false,
      canUpdateProgress: false,
      reason: "This task is awaiting manager review.",
      startAt,
      endAt,
      projectStatus: "PENDING_REVIEW",
    };
  }

  if (dbStatus === "completed") {
    return {
      scheduled: true,
      status: "completed",
      onHold: false,
      canUpdateProgress: false,
      reason: "This task is completed. Progress can no longer be changed.",
      startAt,
      endAt,
      projectStatus: "COMPLETED",
    };
  }

  const excusedSlot = scheduleExcuseEvaluation(
    features,
    date,
    {
      scheduled: true,
      startAt,
      endAt,
      onHold: false,
    },
    dbStatus,
  );
  if (excusedSlot) return excusedSlot;

  if (!startAt || !endAt || endAt <= startAt) {
    return { scheduled: false, canUpdateProgress: true, status: null, reason: "", startAt: null, endAt: null, projectStatus: null, onHold: false };
  }

  const progress = Number(task?.progress ?? 0);
  const moment = now instanceof Date ? now : new Date(now);
  const actualStart = durationTaskActualStart(features);
  const legacyStarted = dbStatus === "in_progress" || Boolean(actualStart);
  let status = "in_progress";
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
    endAt,
    projectStatus: status.toUpperCase(),
    onHold: false,
  };
}

export function scheduleChanged(previousFeatures, nextFeatures) {
  const previous = objectFeatures(previousFeatures) || {};
  const next = objectFeatures(nextFeatures) || {};
  return ["scheduledDate", "startTime", "endTime", "expectedEndDate", "expectedEndTime", "endDate"].some(
    (key) => String(previous[key] || "") !== String(next[key] || ""),
  );
}

/** Keep the old overdue slot when a manager assigns a new schedule. */
const DURATION_RUNTIME_KEYS = ["actualStartAt", "actualCompletedAt", "estimatedDurationMinutes"];

export function mergeScheduleChange(previousFeatures, nextFeatures, previousStatus) {
  const previous = objectFeatures(previousFeatures) || {};
  const incoming = objectFeatures(nextFeatures) || {};
  const next = { ...previous, ...incoming };
  for (const key of DURATION_RUNTIME_KEYS) {
    if (key === "estimatedDurationMinutes") {
      if (Number(previous.estimatedDurationMinutes) > 0) {
        next.estimatedDurationMinutes = previous.estimatedDurationMinutes;
      }
      continue;
    }
    if (previous[key] !== undefined && previous[key] !== null && previous[key] !== "") {
      next[key] = previous[key];
    }
  }
  const wasOverdue = String(previousStatus || "").toLowerCase() === "overdue" || Boolean(previous.overdueAt);
  if (scheduleChanged(previous, next) && wasOverdue) {
    const history = Array.isArray(previous.overdueHistory) ? previous.overdueHistory : [];
    next.overdueHistory = [
      ...history,
      {
        overdueAt: previous.overdueAt || null,
        scheduledDate: previous.scheduledDate || null,
        startTime: previous.startTime || null,
        endTime: previous.endTime || null,
        rescheduledAt: new Date().toISOString(),
      },
    ];
    delete next.overdueAt;
  }
  return next;
}

export function appendProgressHistory(features, entry) {
  const base = { ...(objectFeatures(features) || {}) };
  const history = Array.isArray(base.progressHistory) ? base.progressHistory : [];
  base.progressHistory = [...history, entry].slice(-100);
  return base;
}

export function applyScheduledFeatures(features, evaluation, now = new Date()) {
  const next = { ...(objectFeatures(features) || {}) };
  if (!evaluation?.scheduled) return next;
  next.projectStatus = evaluation.projectStatus;
  if (evaluation.status === "overdue") {
    if (!next.overdueAt) next.overdueAt = (now instanceof Date ? now : new Date(now)).toISOString();
  } else {
    delete next.overdueAt;
  }
  return next;
}

export async function repairTasksStuckOnHoldAfterResume(prisma, now = new Date()) {
  const tasks = await prisma.task.findMany({
    where: { status: "on_hold", isPersonal: false },
    select: { id: true, status: true, features: true, progress: true, extraTimeMinutes: true, projectId: true },
    take: 300,
  });
  let fixed = 0;
  for (const task of tasks) {
    if (isTaskHoldActive(task.features)) continue;
    const evaluation = evaluateScheduledTask({ ...task, status: "in_progress" }, now);
    const features = applyScheduledFeatures(task.features, {
      ...evaluation,
      status: evaluation.status === "on_hold" ? "in_progress" : evaluation.status,
      projectStatus: "IN_PROGRESS",
    }, now);
    const { evaluateTaskLifecycle } = await import("./task-lifecycle.js");
    const life = evaluateTaskLifecycle({ ...task, status: "in_progress", features }, now);
    const status = life.persistStatus === "on_hold" ? "in_progress" : life.persistStatus;
    await prisma.task.update({
      where: { id: task.id },
      data: { status, features },
    });
    fixed += 1;
  }
  return fixed;
}

export async function repairMiscompletedRejectedTasks(prisma, now = new Date()) {
  const { taskWasRejectedBackToProgress, reopenFeaturesAfterRejection } = await import(
    "./task-status-workflow.js"
  );
  const tasks = await prisma.task.findMany({
    where: { status: "completed", isPersonal: false },
    select: { id: true, status: true, features: true, progress: true, extraTimeMinutes: true, projectId: true },
    take: 400,
  });
  let fixed = 0;
  for (const task of tasks) {
    if (!taskWasRejectedBackToProgress(task)) continue;
    let features = reopenFeaturesAfterRejection(task.features);
    const draft = { ...task, status: "in_progress", features };
    const evaluation = evaluateScheduledTask(draft, now);
    features = applyScheduledFeatures(features, {
      ...evaluation,
      status: "in_progress",
      projectStatus: "IN_PROGRESS",
    }, now);
    await prisma.task.update({
      where: { id: task.id },
      data: {
        status: "in_progress",
        completedAt: null,
        features,
      },
    });
    fixed += 1;
  }
  return fixed;
}

function persistedStatusForProjectScheduleSync(task, evaluation) {
  const status = String(evaluation?.status || "").toLowerCase();
  const allowed = [
    "pending",
    "in_progress",
    "overdue",
    "on_hold",
    "excused",
    "completed",
    "pending_review",
  ];
  return allowed.includes(status) ? status : String(task.status || "pending").toLowerCase();
}

export async function syncScheduledTaskActivation(prisma, now = new Date()) {
  const tasks = await prisma.task.findMany({
    where: {
      status: { in: ["pending", "in_progress", "overdue", "on_hold", "excused"] },
      projectId: { not: null },
    },
    select: { id: true, status: true, progress: true, features: true, completedAt: true, startDate: true },
    take: 500,
  });

  let updated = 0;
  for (const task of tasks) {
    const evaluation = evaluateScheduledTask(task, now);
    if (evaluation.status === "on_hold") {
      const features = applyScheduledFeatures(task.features, evaluation, now);
      const previousStatus = String(objectFeatures(task.features)?.projectStatus || "");
      if (task.status === "on_hold" && previousStatus === "ON_HOLD") continue;
      await prisma.task.update({
        where: { id: task.id },
        data: { status: "on_hold", features },
      });
      updated += 1;
      continue;
    }

    if (evaluation.status === "pending_review") continue;

    if (evaluation.status === "excused") {
      const features = applyScheduledFeatures(task.features, evaluation, now);
      const previousStatus = String(objectFeatures(task.features)?.projectStatus || "");
      const persistStatus = persistedStatusForProjectScheduleSync(task, evaluation);
      if (task.status === persistStatus && previousStatus === "EXCUSED") continue;
      await prisma.task.update({
        where: { id: task.id },
        data: { status: persistStatus, features },
      });
      updated += 1;
      continue;
    }

    if (evaluation.status === "completed") {
      const features = applyScheduledFeatures(task.features, evaluation, now);
      const previousStatus = String(objectFeatures(task.features)?.projectStatus || "");
      if (String(task.status).toLowerCase() === "completed" && previousStatus === "COMPLETED") continue;
      await prisma.task.update({
        where: { id: task.id },
        data: {
          status: "completed",
          features,
          completedAt: task.completedAt || (now instanceof Date ? now : new Date(now)),
        },
      });
      updated += 1;
      continue;
    }

    if (!evaluation.scheduled) continue;
    const features = applyScheduledFeatures(task.features, evaluation, now);
    const previousStatus = String(objectFeatures(task.features)?.projectStatus || "");
    const startChanged = evaluation.startAt && (!task.startDate || new Date(task.startDate).getTime() !== evaluation.startAt.getTime());
    const persistStatus = persistedStatusForProjectScheduleSync(task, evaluation);
    if (task.status === persistStatus && previousStatus === evaluation.projectStatus && !startChanged) continue;
    const durationBased = isDurationBasedProjectTask(task);
    const updateData = {
      status: persistStatus,
      features,
    };
    if (!durationBased && evaluation.startAt) {
      updateData.startDate = evaluation.startAt;
    }
    await prisma.task.update({
      where: { id: task.id },
      data: updateData,
    });
    updated += 1;
  }
  return updated;
}
