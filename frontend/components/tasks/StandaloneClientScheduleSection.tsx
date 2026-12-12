"use client";

import {
  SELECTABLE_WORKING_DAY_INDICES,
  StandaloneClientScheduleState,
  WEEKDAY_SHORT,
  previewRecurringOccurrenceCount,
  willAutoCompleteClientScheduleOnCreate,
} from "@/lib/standalone-client-schedule";
import { parseWorkingHoursWindow } from "@/lib/scheduled-task-window";
import { cn } from "@/lib/utils";
import { CalendarClock } from "lucide-react";

type Props = {
  value: StandaloneClientScheduleState;
  onChange: (next: StandaloneClientScheduleState) => void;
  primaryColor?: string;
  compact?: boolean;
  error?: string | null;
};

export default function StandaloneClientScheduleSection({
  value,
  onChange,
  primaryColor = "var(--portfolio-primary)",
  compact,
  error,
}: Props) {
  const window = parseWorkingHoursWindow(value.companyWorkingHours);
  const recurringCount =
    value.scheduleMode === "weekly_recurring" ? previewRecurringOccurrenceCount(value) : 0;
  const historicalAutoComplete =
    value.scheduleMode === "specific" ? willAutoCompleteClientScheduleOnCreate(value) : false;

  function patch(partial: Partial<StandaloneClientScheduleState>) {
    onChange({ ...value, ...partial });
  }

  function toggleWeekday(dayIndex: number) {
    const current = value.weeklyWeekdays || [];
    const times = { ...value.weeklyWeekdayTimes };
    if (current.includes(dayIndex)) {
      delete times[String(dayIndex)];
      patch({
        weeklyWeekdays: current.filter((d) => d !== dayIndex),
        weeklyWeekdayTimes: times,
      });
      return;
    }
    if (!times[String(dayIndex)]) {
      times[String(dayIndex)] = { startTime: window.start, endTime: window.end };
    }
    patch({
      weeklyWeekdays: [...current, dayIndex].sort((a, b) => a - b),
      weeklyWeekdayTimes: times,
    });
  }

  const fieldClass = cn(
    "mt-1 w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm outline-none focus:border-primary",
    compact && "py-1.5",
  );

  const scheduleFields = (
    <>
      <label className="text-sm text-zinc-700">
        Start date
        <input
          type="date"
          className={fieldClass}
          value={value.scheduledDate}
          onChange={(e) =>
            patch({
              scheduledDate: e.target.value,
              expectedEndDate:
                !value.expectedEndDate || value.expectedEndDate < e.target.value
                  ? e.target.value
                  : value.expectedEndDate,
            })
          }
        />
      </label>
      <label className="text-sm text-zinc-700">
        Start time
        <input
          type="time"
          className={fieldClass}
          value={value.startTime}
          onChange={(e) => patch({ startTime: e.target.value })}
        />
      </label>
      <label className="text-sm text-zinc-700">
        Expected end date
        <input
          type="date"
          className={fieldClass}
          min={value.scheduledDate}
          value={value.expectedEndDate}
          onChange={(e) => patch({ expectedEndDate: e.target.value })}
        />
      </label>
      <label className="text-sm text-zinc-700">
        Expected end time
        <input
          type="time"
          className={fieldClass}
          value={value.expectedEndTime}
          onChange={(e) => patch({ expectedEndTime: e.target.value })}
        />
      </label>
    </>
  );

  return (
    <div
      className={cn(
        "w-full space-y-3 rounded-xl border border-sky-100 bg-sky-50/50 p-4",
        error && "ring-2 ring-red-500",
      )}
    >
      <div className="flex items-center gap-2">
        <CalendarClock className="size-4 text-sky-700" />
        <p className="text-xs font-bold uppercase tracking-wider text-sky-900">Task schedule</p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm text-zinc-700 sm:col-span-2">
          Scheduling method
          <select
            className={fieldClass}
            value={value.scheduleMode}
            onChange={(e) =>
              patch({ scheduleMode: e.target.value as StandaloneClientScheduleState["scheduleMode"] })
            }
          >
            <option value="specific">Specific dates</option>
            <option value="weekly_recurring">Recurring weekdays</option>
          </select>
        </label>
      </div>

      {value.scheduleMode === "specific" ? (
        <div className="grid gap-3 sm:grid-cols-2">{scheduleFields}</div>
      ) : (
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-sm text-zinc-700">
              From date
              <input
                type="date"
                className={fieldClass}
                value={value.recurringStart}
                onChange={(e) => patch({ recurringStart: e.target.value })}
              />
            </label>
            <label className="text-sm text-zinc-700">
              To date
              <input
                type="date"
                className={fieldClass}
                value={value.recurringEnd}
                onChange={(e) => patch({ recurringEnd: e.target.value })}
              />
            </label>
          </div>
          <div className="space-y-3">
            <label className="text-sm text-zinc-700 block">
              Template start date
              <input
                type="date"
                className={fieldClass}
                value={value.scheduledDate}
                onChange={(e) =>
                  patch({
                    scheduledDate: e.target.value,
                    expectedEndDate:
                      !value.expectedEndDate || value.expectedEndDate < e.target.value
                        ? e.target.value
                        : value.expectedEndDate,
                  })
                }
              />
              <span className="mt-0.5 block text-[10px] text-zinc-500">Defines span to expected end for each occurrence.</span>
            </label>
            <div className="grid gap-3 sm:grid-cols-2">{scheduleFields}</div>
          </div>
          <div>
            <p className="mb-1.5 text-xs text-zinc-500">Recurring weekdays (Friday is always off)</p>
            <div className="flex flex-wrap gap-2">
              {SELECTABLE_WORKING_DAY_INDICES.map((dayIndex) => {
                const selected = value.weeklyWeekdays.includes(dayIndex);
                return (
                  <button
                    key={dayIndex}
                    type="button"
                    onClick={() => toggleWeekday(dayIndex)}
                    className={cn(
                      "rounded-md border px-3 py-1 text-sm font-medium transition-colors",
                      selected ? "text-white shadow-sm" : "border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50",
                    )}
                    style={
                      selected
                        ? { backgroundColor: primaryColor, borderColor: primaryColor }
                        : undefined
                    }
                  >
                    {WEEKDAY_SHORT[dayIndex]}
                  </button>
                );
              })}
            </div>
          </div>
          {value.weeklyWeekdays.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs text-zinc-500">Optional same-day window per weekday (overrides start / end time when set)</p>
              {value.weeklyWeekdays.map((dayIndex) => {
                const key = String(dayIndex);
                const slot = value.weeklyWeekdayTimes[key] || {
                  startTime: window.start,
                  endTime: window.end,
                };
                return (
                  <div
                    key={dayIndex}
                    className="grid items-end gap-2 rounded-md border border-zinc-100 bg-white px-3 py-2 sm:grid-cols-[72px_1fr_1fr]"
                  >
                    <span className="text-sm font-medium text-zinc-700">{WEEKDAY_SHORT[dayIndex]}</span>
                    <label className="text-xs text-zinc-500">
                      Start
                      <input
                        type="time"
                        className={fieldClass}
                        value={slot.startTime}
                        onChange={(e) =>
                          patch({
                            weeklyWeekdayTimes: {
                              ...value.weeklyWeekdayTimes,
                              [key]: { ...slot, startTime: e.target.value },
                            },
                          })
                        }
                      />
                    </label>
                    <label className="text-xs text-zinc-500">
                      End
                      <input
                        type="time"
                        className={fieldClass}
                        value={slot.endTime}
                        onChange={(e) =>
                          patch({
                            weeklyWeekdayTimes: {
                              ...value.weeklyWeekdayTimes,
                              [key]: { ...slot, endTime: e.target.value },
                            },
                          })
                        }
                      />
                    </label>
                  </div>
                );
              })}
            </div>
          )}
          {recurringCount > 0 ? (
            <p className="text-xs font-medium text-sky-800">
              This will create up to {recurringCount} scheduled occurrence
              {recurringCount === 1 ? "" : "s"} per assignee (skipping non-working days).
            </p>
          ) : null}
        </div>
      )}

      {error ? <p className="text-sm text-red-600">{error}</p> : null}
      {historicalAutoComplete ? (
        <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-900">
          Expected end is in the past. This task will be saved as <strong>100% completed</strong> when you create it
          (no Start or review required).
        </p>
      ) : null}
      <p className="text-[11px] text-zinc-500">
        Status (Pending, In progress, Completed, Overdue) follows progress and the expected end date &amp; time.
        Employees must click Start when they begin work.
      </p>
    </div>
  );
}
