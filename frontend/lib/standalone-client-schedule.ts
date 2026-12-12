import { DEFAULT_COMPANY_WORKING_DAYS, SELECTABLE_WORKING_DAY_INDICES, WEEKDAY_SHORT } from "@/lib/company-working-days";
import { collectWeekdayDates, workingDates } from "@/lib/project-schedule";
import {
  APP_TIMEZONE,
  isStandaloneExpectedEndInPast,
  parseWorkingHoursWindow,
  scheduleRangeError,
  zonedInstant,
  zonedNowParts,
} from "@/lib/scheduled-task-window";

export type StandaloneScheduleMode = "specific" | "weekly_recurring";
/** @deprecated Legacy estimated-duration tasks only */
export type StandaloneDurationMode = "time_slot" | "duration";

export type WeekdayTimeMap = Record<string, { startTime: string; endTime: string }>;

export type StandaloneClientScheduleState = {
  scheduleMode: StandaloneScheduleMode;
  durationMode: StandaloneDurationMode;
  scheduledDate: string;
  startTime: string;
  endTime: string;
  expectedEndDate: string;
  expectedEndTime: string;
  estimatedDurationValue: number;
  durationUnit: string;
  recurringStart: string;
  recurringEnd: string;
  weeklyWeekdays: number[];
  weeklyWeekdayTimes: WeekdayTimeMap;
  companyWorkingHours: string;
  workingDays: number[];
  holidays: string[];
};

export function todayIsoDate() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function calendarDayOffset(startIso: string, endIso: string) {
  const a = new Date(`${startIso.slice(0, 10)}T12:00:00`);
  const b = new Date(`${endIso.slice(0, 10)}T12:00:00`);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return 0;
  return Math.round((b.getTime() - a.getTime()) / 86_400_000);
}

function addCalendarDays(iso: string, days: number) {
  const base = new Date(`${iso.slice(0, 10)}T12:00:00`);
  if (Number.isNaN(base.getTime())) return iso;
  base.setDate(base.getDate() + days);
  const y = base.getFullYear();
  const m = String(base.getMonth() + 1).padStart(2, "0");
  const d = String(base.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function defaultStandaloneClientSchedule(hours = "09:00-17:00"): StandaloneClientScheduleState {
  const window = parseWorkingHoursWindow(hours);
  const today = todayIsoDate();
  return {
    scheduleMode: "specific",
    durationMode: "time_slot",
    scheduledDate: today,
    startTime: window.start,
    endTime: window.end,
    expectedEndDate: today,
    expectedEndTime: "12:00",
    estimatedDurationValue: 3,
    durationUnit: "hours",
    recurringStart: today,
    recurringEnd: today,
    weeklyWeekdays: [...DEFAULT_COMPANY_WORKING_DAYS],
    weeklyWeekdayTimes: {},
    companyWorkingHours: hours,
    workingDays: [...DEFAULT_COMPANY_WORKING_DAYS],
    holidays: [],
  };
}

export { SELECTABLE_WORKING_DAY_INDICES, WEEKDAY_SHORT };

export function normalizeWallClockTime(value: unknown): string {
  const raw = String(value ?? "").trim();
  const match = /^(\d{1,2}):(\d{2})/.exec(raw);
  if (!match) return "";
  const hours = Math.min(23, Math.max(0, Number(match[1])));
  const minutes = Math.min(59, Math.max(0, Number(match[2])));
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

export function scheduleStateFromTaskFeatures(
  features: unknown,
  startDate?: string | Date | null,
): StandaloneClientScheduleState | null {
  if (!features || typeof features !== "object" || Array.isArray(features)) return null;
  const f = features as Record<string, unknown>;
  if (!f.standaloneClientTask) return null;
  const scheduledDate = String(f.scheduledDate || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(scheduledDate)) return null;
  let startTime = normalizeWallClockTime(f.startTime);
  if (!startTime && startDate) {
    const parsed = new Date(startDate);
    if (!Number.isNaN(parsed.getTime())) {
      startTime = zonedNowParts(parsed, APP_TIMEZONE).time;
    }
  }
  if (!startTime) startTime = "09:00";
  const expectedEndDate = String(f.expectedEndDate || f.endDate || scheduledDate).slice(0, 10);
  const expectedEndTime = String(f.expectedEndTime || f.endTime || "17:00").slice(0, 5);
  const hours = String(f.companyWorkingHours || "09:00-17:00");
  return {
    ...defaultStandaloneClientSchedule(hours),
    scheduleMode: String(f.scheduleMode || "specific") === "weekly_recurring" ? "weekly_recurring" : "specific",
    durationMode: String(f.durationMode || "time_slot") === "duration" ? "duration" : "time_slot",
    scheduledDate,
    startTime,
    endTime: String(f.endTime || expectedEndTime).slice(0, 5),
    expectedEndDate,
    expectedEndTime,
    workingDays: Array.isArray(f.workingDays) ? (f.workingDays as number[]) : [...DEFAULT_COMPANY_WORKING_DAYS],
    holidays: Array.isArray(f.holidays) ? (f.holidays as string[]) : [],
  };
}

export function featuresFromClientSchedule(
  schedule: StandaloneClientScheduleState,
  existing: Record<string, unknown> | null,
): Record<string, unknown> {
  const payload = buildClientSchedulePayload(schedule);
  const expectedEndAt = zonedInstant(payload.expectedEndDate, payload.expectedEndTime);
  return {
    ...(existing || {}),
    standaloneClientTask: true,
    scheduleMode: payload.scheduleMode,
    durationMode: "time_slot",
    scheduledDate: payload.scheduledDate,
    startTime: payload.startTime,
    endTime: payload.expectedEndTime,
    endDate: payload.expectedEndDate,
    expectedEndDate: payload.expectedEndDate,
    expectedEndTime: payload.expectedEndTime,
    expectedEndAt: expectedEndAt ? expectedEndAt.toISOString() : null,
    companyWorkingHours: schedule.companyWorkingHours,
    workingDays: schedule.workingDays,
    holidays: schedule.holidays,
  };
}

export function validateStandaloneClientSchedule(schedule: StandaloneClientScheduleState): string | null {
  if (schedule.scheduleMode === "weekly_recurring") {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(schedule.recurringStart) || !/^\d{4}-\d{2}-\d{2}$/.test(schedule.recurringEnd)) {
      return "Recurring schedule needs a valid start and end date.";
    }
    if (schedule.recurringEnd < schedule.recurringStart) {
      return "Recurring end date must be on or after the start date.";
    }
    if (!schedule.weeklyWeekdays.length) {
      return "Select at least one weekday for the recurring schedule.";
    }
  } else {
    const rangeErr = scheduleRangeError({
      scheduledDate: schedule.scheduledDate,
      startTime: schedule.startTime,
      expectedEndDate: schedule.expectedEndDate,
      expectedEndTime: schedule.expectedEndTime,
    });
    if (rangeErr) return rangeErr;
  }

  if (schedule.scheduleMode === "weekly_recurring") {
    for (const day of schedule.weeklyWeekdays) {
      const slot = schedule.weeklyWeekdayTimes[String(day)];
      const start = slot?.startTime || schedule.startTime;
      const end = slot?.endTime || schedule.endTime;
      if (!start || !end || end <= start) {
        return `Set a valid start and expected end time for ${WEEKDAY_SHORT[day]}.`;
      }
    }
    const rangeErr = scheduleRangeError({
      scheduledDate: schedule.recurringStart,
      startTime: schedule.startTime,
      expectedEndDate: schedule.expectedEndDate || schedule.recurringStart,
      expectedEndTime: schedule.expectedEndTime || schedule.endTime,
    });
    if (rangeErr) return rangeErr;
    const generated = previewRecurringOccurrenceCount(schedule);
    if (!generated) {
      return "No working-day occurrences fall in this recurring range.";
    }
  }

  return null;
}

/** Rough count for UI hints before submit. */
export function previewRecurringOccurrenceCount(schedule: StandaloneClientScheduleState) {
  const working = workingDates(schedule.recurringStart, schedule.recurringEnd, schedule.workingDays);
  const limit = Math.max(working.length, 400);
  return collectWeekdayDates(schedule.recurringStart, schedule.recurringEnd, schedule.weeklyWeekdays, limit).length;
}

export function buildClientSchedulePayload(schedule: StandaloneClientScheduleState) {
  const templateStart = schedule.scheduleMode === "weekly_recurring" ? schedule.recurringStart : schedule.scheduledDate;
  const expectedEndDate =
    schedule.scheduleMode === "weekly_recurring"
      ? schedule.expectedEndDate || addCalendarDays(templateStart, calendarDayOffset(templateStart, schedule.scheduledDate))
      : schedule.expectedEndDate;
  const expectedEndTime = schedule.expectedEndTime || schedule.endTime;
  return {
    scheduleMode: schedule.scheduleMode,
    durationMode: "time_slot",
    scheduledDate: schedule.scheduledDate,
    startTime: schedule.startTime,
    endTime: expectedEndTime,
    expectedEndDate,
    expectedEndTime,
    recurringStart: schedule.recurringStart,
    recurringEnd: schedule.recurringEnd,
    weeklyWeekdays: schedule.weeklyWeekdays,
    weeklyWeekdayTimes: schedule.weeklyWeekdayTimes,
    companyWorkingHours: schedule.companyWorkingHours,
    workingDays: schedule.workingDays,
    holidays: schedule.holidays,
    scheduleSpanDays: calendarDayOffset(templateStart, expectedEndDate),
  };
}

export { calendarDayOffset, addCalendarDays };

export function previewStandaloneCreateFeatures(schedule: StandaloneClientScheduleState) {
  return {
    expectedEndDate: schedule.expectedEndDate,
    expectedEndTime: schedule.expectedEndTime,
    standaloneClientTask: true,
  };
}

export function willAutoCompleteClientScheduleOnCreate(schedule: StandaloneClientScheduleState, now?: number | Date) {
  if (schedule.scheduleMode !== "specific") return false;
  return isStandaloneExpectedEndInPast(previewStandaloneCreateFeatures(schedule), now);
}