import {
  isFridayIsoDate,
  resolveCompanyWorkingDays,
  workingDatesFromRange,
} from "./company-working-days.js";
import {
  applyExpectedEndFields,
  normalizeDurationUnit,
} from "./task-estimated-duration.js";
import {
  applyScheduledFeatures,
  evaluateScheduledTask,
  isStandaloneExpectedEndInPast,
  objectFeatures,
  parseWorkingHoursWindow,
  scheduleRangeError,
  scheduleSignature,
  zonedInstant,
} from "./scheduled-task-window.js";

function calendarDayOffset(startIso, endIso) {
  const a = new Date(`${String(startIso).slice(0, 10)}T12:00:00`);
  const b = new Date(`${String(endIso).slice(0, 10)}T12:00:00`);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return 0;
  return Math.round((b.getTime() - a.getTime()) / 86_400_000);
}

function addCalendarDays(iso, days) {
  const base = new Date(`${String(iso).slice(0, 10)}T12:00:00`);
  if (Number.isNaN(base.getTime())) return String(iso).slice(0, 10);
  base.setDate(base.getDate() + days);
  return formatIsoFromDate(base);
}

export function durationModeOf(task) {
  const raw = task?.durationMode ?? task?.features?.durationMode;
  return String(raw || "time_slot").toLowerCase();
}

function formatIsoFromDate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function normalizeTime(value) {
  const match = /^(\d{2}:\d{2})/.exec(String(value || ""));
  return match?.[1] || "";
}

export function hasValidClientTaskSchedule(schedule, durationMode = "time_slot") {
  const date = String(schedule?.scheduledDate || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  if (String(durationMode).toLowerCase() === "duration") return true;
  if (!scheduleRangeError({
    scheduledDate: date,
    startTime: schedule?.startTime,
    expectedEndDate: schedule?.expectedEndDate || schedule?.endDate,
    expectedEndTime: schedule?.expectedEndTime || schedule?.endTime,
  })) {
    return true;
  }
  return false;
}

export function initialStandaloneClientTaskCreateState(occurrence, fields, now = new Date()) {
  const moment = now instanceof Date ? now : new Date(now);
  const baseFeatures = objectFeatures(fields.features)
    ? { ...objectFeatures(fields.features) }
    : {};

  if (isStandaloneExpectedEndInPast(fields.features, moment, occurrence)) {
    const completedIso = moment.toISOString();
    return {
      status: "completed",
      progress: 100,
      completedAt: moment,
      progressUpdatedAt: moment,
      startDate: fields.startDate,
      deadline: null,
      features: {
        ...baseFeatures,
        projectStatus: "COMPLETED",
        actualCompletedAt: completedIso,
        autoCompletedOnCreate: true,
        autoCompletedReason: "historical_expected_end",
      },
    };
  }

  const progress = 0;
  const draft = {
    ...fields,
    progress,
    status: "pending",
  };
  const evaluation = evaluateScheduledTask(draft, moment);
  const lifecycleStatus = evaluation.scheduled && evaluation.status === "overdue"
    ? "overdue"
    : "pending";
  const nextFeatures = evaluation.scheduled
    ? applyScheduledFeatures(baseFeatures, evaluation, moment)
    : { ...baseFeatures, projectStatus: lifecycleStatus === "overdue" ? "OVERDUE" : "PENDING" };

  return {
    status: lifecycleStatus,
    progress,
    completedAt: null,
    progressUpdatedAt: null,
    startDate: fields.startDate,
    deadline: null,
    features: nextFeatures,
  };
}

export function buildStandaloneClientFeatures(
  occurrence,
  checklist,
  companyWorkingHours = "09:00-17:00",
  scheduleMeta = {},
) {
  const durationMode = durationModeOf(occurrence);
  const window = parseWorkingHoursWindow(companyWorkingHours);
  const durationUnit = normalizeDurationUnit(occurrence.durationUnit);
  const durationValue = Math.max(
    0,
    Number(
      occurrence.estimatedDurationValue
      ?? occurrence.estimatedDuration
      ?? occurrence.estimatedDurationMinutes,
    ) || 0,
  );
  const scheduledDate = String(occurrence.scheduledDate || "").slice(0, 10);
  const startTime = normalizeTime(occurrence.startTime) || window.start;
  const expectedEndDate = String(
    occurrence.expectedEndDate || occurrence.endDate || scheduledDate,
  ).slice(0, 10);
  const expectedEndTime = normalizeTime(
    occurrence.expectedEndTime || occurrence.endTime || window.end,
  );
  const expectedEndAt = zonedInstant(expectedEndDate, expectedEndTime);

  let features = {
    standaloneClientTask: true,
    projectStatus: "PENDING",
    scheduleMode: String(occurrence.scheduleMode || "specific").toLowerCase() === "weekly_recurring"
      ? "weekly_recurring"
      : "specific",
    durationMode: durationMode === "duration" ? "duration" : "time_slot",
    scheduledDate,
    startTime,
    endTime: expectedEndTime,
    endDate: expectedEndDate,
    expectedEndDate,
    expectedEndTime,
    expectedEndAt: expectedEndAt ? expectedEndAt.toISOString() : null,
    companyWorkingHours: String(companyWorkingHours || "09:00-17:00"),
    workingDays: resolveCompanyWorkingDays(scheduleMeta.workingDays),
    holidays: Array.isArray(scheduleMeta.holidays)
      ? scheduleMeta.holidays.map((d) => String(d).slice(0, 10))
      : [],
  };

  if (durationMode === "duration") {
    features.durationUnit = durationUnit;
    features.estimatedDurationValue = durationValue || 1;
    if (durationUnit === "hours") {
      features.estimatedDurationMinutes = Math.round((durationValue || 1) * 60);
    } else {
      features.estimatedDurationMinutes = null;
    }
    features = applyExpectedEndFields(features, occurrence, features.workingDays, features.holidays);
  }

  if (Array.isArray(checklist) && checklist.length) {
    features.deliverables = checklist;
  }
  return features;
}

export function standaloneTaskFieldsFromOccurrence(occurrence, assigneeId, companyWorkingHours) {
  const features = buildStandaloneClientFeatures(occurrence, null, companyWorkingHours);
  const durationMode = durationModeOf(occurrence);
  const window = parseWorkingHoursWindow(companyWorkingHours);
  const startTime =
    durationMode === "duration"
      ? normalizeTime(occurrence.startTime) || window.start
      : normalizeTime(occurrence.startTime);
  const startDate = zonedInstant(features.scheduledDate, startTime);
  return {
    assgineeId: assigneeId,
    deadline: null,
    startDate,
    features,
  };
}

export function validateClientScheduleInput(schedule) {
  if (!schedule || typeof schedule !== "object") {
    return { ok: false, error: "Client task scheduling is required." };
  }
  const scheduleMode = String(schedule.scheduleMode || "specific").toLowerCase();
  const durationMode = durationModeOf(schedule);

  if (scheduleMode === "weekly_recurring") {
    const start = String(schedule.recurringStart || "").slice(0, 10);
    const end = String(schedule.recurringEnd || "").slice(0, 10);
    const weekdays = Array.isArray(schedule.weeklyWeekdays) ? schedule.weeklyWeekdays : [];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) {
      return { ok: false, error: "Recurring schedule requires a valid start and end date." };
    }
    if (end < start) {
      return { ok: false, error: "Recurring end date must be on or after the start date." };
    }
    if (!weekdays.length) {
      return { ok: false, error: "Select at least one weekday for the recurring schedule." };
    }
    if (durationMode === "duration") {
      const value = Number(schedule.estimatedDurationValue ?? schedule.estimatedDurationMinutes);
      const start = normalizeTime(schedule.startTime);
      if (!/^\d{2}:\d{2}$/.test(start)) {
        return { ok: false, error: "Start time is required for estimated duration tasks." };
      }
      if (!Number.isFinite(value) || value <= 0) {
        return { ok: false, error: "Estimated duration must be greater than zero." };
      }
    } else {
      const times = schedule.weeklyWeekdayTimes && typeof schedule.weeklyWeekdayTimes === "object"
        ? schedule.weeklyWeekdayTimes
        : {};
      for (const day of weekdays) {
        const slot = times[String(day)] || {};
        const startT = normalizeTime(slot.startTime || schedule.startTime);
        const endT = normalizeTime(slot.endTime || schedule.endTime);
        if (!/^\d{2}:\d{2}$/.test(startT) || !/^\d{2}:\d{2}$/.test(endT) || endT <= startT) {
          return { ok: false, error: "Each selected weekday needs a valid start and end time." };
        }
      }
    }
    const templateRange = scheduleRangeError({
      scheduledDate: String(schedule.scheduledDate || schedule.recurringStart || "").slice(0, 10),
      startTime: schedule.startTime,
      expectedEndDate: schedule.expectedEndDate || schedule.endDate,
      expectedEndTime: schedule.expectedEndTime || schedule.endTime,
    });
    if (templateRange) return { ok: false, error: templateRange };
    return { ok: true };
  }

  const date = String(schedule.scheduledDate || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return { ok: false, error: "Scheduled date is required." };
  }
  if (isFridayIsoDate(date)) {
    return { ok: false, error: "Friday is a non-working day. Choose another date." };
  }
  if (durationMode === "duration") {
    const value = Number(schedule.estimatedDurationValue ?? schedule.estimatedDurationMinutes);
    const start = normalizeTime(schedule.startTime);
    if (!/^\d{2}:\d{2}$/.test(start)) {
      return { ok: false, error: "Start time is required for estimated duration tasks." };
    }
    if (!Number.isFinite(value) || value <= 0) {
      return { ok: false, error: "Estimated duration must be greater than zero." };
    }
    return { ok: true };
  }
  const rangeErr = scheduleRangeError({
    scheduledDate: date,
    startTime: schedule.startTime,
    expectedEndDate: schedule.expectedEndDate || schedule.endDate,
    expectedEndTime: schedule.expectedEndTime || schedule.endTime,
  });
  if (rangeErr) return { ok: false, error: rangeErr };
  return { ok: true };
}

export function expandClientScheduleOccurrences(schedule, workingDays) {
  const scheduleMode = String(schedule.scheduleMode || "specific").toLowerCase();
  const durationMode = durationModeOf(schedule);
  const companyWorkingHours = String(schedule.companyWorkingHours || "09:00-17:00");
  const defaultWindow = parseWorkingHoursWindow(companyWorkingHours);
  const templateStart = String(
    scheduleMode === "weekly_recurring" ? schedule.recurringStart : schedule.scheduledDate || "",
  ).slice(0, 10);
  const templateEndDate = String(
    schedule.expectedEndDate || schedule.endDate || schedule.scheduledDate || templateStart,
  ).slice(0, 10);
  const spanDays = Number.isFinite(Number(schedule.scheduleSpanDays))
    ? Number(schedule.scheduleSpanDays)
    : calendarDayOffset(templateStart, templateEndDate);
  const expectedEndTime = normalizeTime(
    schedule.expectedEndTime || schedule.endTime || defaultWindow.end,
  );

  const base = {
    scheduleMode: scheduleMode === "weekly_recurring" ? "weekly_recurring" : "specific",
    durationMode: durationMode === "duration" ? "duration" : "time_slot",
    estimatedDurationValue: Number(schedule.estimatedDurationValue ?? schedule.estimatedDurationMinutes) || 1,
    durationUnit: normalizeDurationUnit(schedule.durationUnit),
    estimatedDurationMinutes: Number(schedule.estimatedDurationMinutes) || 60,
    companyWorkingHours,
    expectedEndTime,
    scheduleSpanDays: spanDays,
  };

  if (scheduleMode !== "weekly_recurring") {
    const scheduledDate = String(schedule.scheduledDate || "").slice(0, 10);
    const occurrence = {
      ...base,
      scheduledDate,
      startTime: normalizeTime(schedule.startTime) || defaultWindow.start,
      endTime: expectedEndTime,
      expectedEndDate: String(schedule.expectedEndDate || schedule.endDate || scheduledDate).slice(0, 10),
      expectedEndTime,
    };
    return hasValidClientTaskSchedule(occurrence, durationMode) || durationMode === "duration"
      ? [occurrence]
      : [];
  }

  const start = String(schedule.recurringStart || "").slice(0, 10);
  const end = String(schedule.recurringEnd || "").slice(0, 10);
  const wanted = new Set(
    (Array.isArray(schedule.weeklyWeekdays) ? schedule.weeklyWeekdays : [])
      .map((day) => Number(day))
      .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6),
  );
  const times = schedule.weeklyWeekdayTimes && typeof schedule.weeklyWeekdayTimes === "object"
    ? schedule.weeklyWeekdayTimes
    : {};
  const dates = workingDatesFromRange(new Date(start), new Date(end), resolveCompanyWorkingDays(workingDays));
  const out = [];
  for (const dateObj of dates) {
    const iso = formatIsoFromDate(dateObj);
    if (isFridayIsoDate(iso)) continue;
    const dayIndex = dateObj.getDay();
    if (!wanted.has(dayIndex)) continue;
    const slot = times[String(dayIndex)] || {};
    const startTime = durationMode === "duration"
      ? defaultWindow.start
      : normalizeTime(slot.startTime) || defaultWindow.start;
    const endTime = durationMode === "duration"
      ? defaultWindow.end
      : normalizeTime(slot.endTime) || expectedEndTime;
    const occurrence = {
      ...base,
      scheduledDate: iso,
      startTime,
      endTime,
      expectedEndDate: addCalendarDays(iso, spanDays),
      expectedEndTime: durationMode === "duration" ? expectedEndTime : endTime,
    };
    if (durationMode === "duration" || (endTime > startTime) || spanDays > 0) {
      out.push(occurrence);
    }
  }
  return out;
}

export function occurrenceSignature(occurrence) {
  return scheduleSignature(occurrence);
}

export function taskHasScheduleSignature(task, signature) {
  const features = objectFeatures(task?.features);
  if (!features?.scheduledDate) return false;
  return scheduleSignature(features) === signature;
}

export function mergeDeliverablesIntoFeatures(features, checklist) {
  const base = features && typeof features === "object" && !Array.isArray(features)
    ? { ...features }
    : {};
  if (Array.isArray(checklist) && checklist.length) {
    base.deliverables = checklist;
  }
  return base;
}