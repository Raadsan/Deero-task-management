"use client";

import { Button } from "@/components/ui/button";
import toast from "react-hot-toast";
import {
  FRIDAY_DAY_INDEX,
  FRIDAY_LEGACY_SCHEDULE_WARNING,
  FRIDAY_NON_WORKING_DAY_MESSAGE,
  fridayLegacyScheduleWarning,
  isCompanyWorkingDayIndex,
  isFridayIsoDate,
  normalizeCompanyWorkingDays,
  SELECTABLE_WORKING_DAY_INDICES,
  WEEKDAY_SHORT,
} from "@/lib/company-working-days";
import {
  applyWeeklyDatesToSubTasks,
  collectWeekdayDates,
  DraftService,
  DraftTask,
  effectiveDurationMode,
  ensureCycleDraftTasks,
  contractTaskOrdinal,
  filterTasksForBillingCycle,
  formatDurationLabel,
  formatIsoDate,
  hasScheduledDate,
  normalizeScheduledDateIso,
  isTaskScheduleComplete,
  parseIsoDate,
  parseWorkingHoursWindow,
  projectTaskOverlapWarning,
  subForTask,
  subServiceSchedulingStatus,
  syncDraftTasks,
  taskNeedsTimeSlot,
  tasksMatch,
  validateSubWeekdayTimes,
} from "@/lib/project-schedule";
import {
  changedScheduleError,
  isHistoricalScheduledDate,
  PAST_SCHEDULE_MESSAGE,
  PROJECT_REGISTRATION_SCHEDULE_OPTIONS,
  zonedNowParts,
} from "@/lib/scheduled-task-window";
import {
  currentContractCycleIndex,
  isDateInInclusiveRange,
  resolveGenerateRangeForCalendarMonth,
  resolveGenerateRangeForContractCycle,
  type ProjectCycleRange,
} from "@/lib/project-cycles";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";
import { useEffect, useMemo, useRef, useState } from "react";

const PALETTE = [
  "bg-rose-100 text-rose-800",
  "bg-sky-100 text-sky-800",
  "bg-amber-100 text-amber-900",
  "bg-emerald-100 text-emerald-800",
  "bg-violet-100 text-violet-800",
  "bg-orange-100 text-orange-800",
  "bg-teal-100 text-teal-800",
];

const fieldClass =
  "h-9 w-full rounded-md border border-zinc-200 bg-white px-2 text-sm outline-none focus:border-primary";

type Staff = { id: string; name: string };

type Props = {
  tasks: DraftTask[];
  services: DraftService[];
  staff: Staff[];
  startDate: string;
  endDate: string;
  generationStart?: string;
  generationEnd?: string;
  generationCycles?: ProjectCycleRange[];
  monthly: boolean;
  workingDays: number[];
  hours: string;
  notes: string;
  onWorkingDaysChange: (days: number[]) => void;
  onHoursChange: (value: string) => void;
  onNotesChange: (value: string) => void;
  onTasksChange: (tasks: DraftTask[]) => void;
  originalSchedules?: Record<string, string>;
};

function serviceColor(serviceId: string) {
  let hash = 0;
  for (const char of serviceId) hash = (hash + char.charCodeAt(0)) % PALETTE.length;
  return PALETTE[hash];
}

function staffName(staff: Staff[], id: string) {
  return staff.find((person) => person.id === id)?.name || "Unassigned";
}

function initialCalendarMonth(): Date {
  const today = zonedNowParts().date;
  const parsed = parseIsoDate(today);
  if (parsed) return new Date(parsed.getFullYear(), parsed.getMonth(), 1);
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), 1);
}

function buildContractCycleCells(cycleStart: string, cycleEnd: string): Array<{ date: string; inCycle: boolean }> {
  const start = parseIsoDate(cycleStart);
  const end = parseIsoDate(cycleEnd);
  if (!start || !end || cycleStart > cycleEnd) return [];
  const cursor = new Date(start);
  cursor.setDate(cursor.getDate() - cursor.getDay());
  const cells: Array<{ date: string; inCycle: boolean }> = [];
  let guard = 0;
  while (guard++ < 200) {
    const iso = formatIsoDate(cursor);
    cells.push({
      date: iso,
      inCycle: isDateInInclusiveRange(iso, cycleStart, cycleEnd),
    });
    if (iso > cycleEnd && cursor.getDay() === 6) break;
    cursor.setDate(cursor.getDate() + 1);
  }
  while (cells.length % 7 !== 0) {
    cursor.setDate(cursor.getDate() + 1);
    const iso = formatIsoDate(cursor);
    cells.push({
      date: iso,
      inCycle: isDateInInclusiveRange(iso, cycleStart, cycleEnd),
    });
  }
  return cells;
}

function resolveInitialCycleIndex(
  cycles: ProjectCycleRange[],
  tasks: DraftTask[],
  todayIso: string,
): number {
  if (!cycles.length) return 0;
  const dated = tasks
    .map((task) => normalizeScheduledDateIso(task.scheduledDate))
    .filter(Boolean)
  .sort();
  if (dated.length) {
    const hit = cycles.findIndex((cycle) =>
      isDateInInclusiveRange(dated[0], cycle.startDate, cycle.endDate),
    );
    if (hit >= 0) return hit;
  }
  return currentContractCycleIndex(cycles, todayIso);
}

function buildMonthCells(cursor: Date) {
  const year = cursor.getFullYear();
  const month = cursor.getMonth();
  const first = new Date(year, month, 1);
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells: Array<{ date: string; inMonth: boolean }> = [];
  for (let index = 0; index < first.getDay(); index += 1) {
    cells.push({ date: formatIsoDate(new Date(year, month, index - first.getDay() + 1)), inMonth: false });
  }
  for (let day = 1; day <= daysInMonth; day += 1) {
    cells.push({ date: formatIsoDate(new Date(year, month, day)), inMonth: true });
  }
  let extra = 1;
  while (cells.length % 7 !== 0) {
    cells.push({ date: formatIsoDate(new Date(year, month + 1, extra)), inMonth: false });
    extra += 1;
  }
  return cells;
}

export default function ProjectSchedulePlanner({
  tasks,
  services,
  staff,
  startDate,
  endDate,
  generationStart,
  generationEnd,
  generationCycles = [],
  monthly,
  workingDays,
  hours,
  notes,
  onWorkingDaysChange,
  onHoursChange,
  onNotesChange,
  onTasksChange,
  originalSchedules = {},
}: Props) {
  const now = useNow();
  const todayParts = zonedNowParts(now);
  const contractCycles = monthly && generationCycles.length ? generationCycles : [];
  const [cycleIndex, setCycleIndex] = useState(0);
  const [cycleBooted, setCycleBooted] = useState(false);
  const [cursor, setCursor] = useState(initialCalendarMonth);
  const [selectedDate, setSelectedDate] = useState(() => zonedNowParts(now).date);

  const cycleSignature = contractCycles.map((cycle) => `${cycle.startDate}:${cycle.endDate}`).join("|");

  useEffect(() => {
    setCycleBooted(false);
  }, [cycleSignature]);

  useEffect(() => {
    if (!contractCycles.length || cycleBooted) return;
    const idx = resolveInitialCycleIndex(contractCycles, tasks, todayParts.date);
    setCycleIndex(idx);
    const cycle = contractCycles[idx];
    if (cycle) {
      const open = cycle.startDate > todayParts.date ? cycle.startDate : todayParts.date;
      const pick =
        open >= cycle.startDate && open <= cycle.endDate
          ? open
          : cycle.startDate;
      setSelectedDate(pick);
    }
    setCycleBooted(true);
  }, [contractCycles, tasks, todayParts.date, cycleBooted]);

  useEffect(() => {
    if (!monthly || !contractCycles.length) return;
    const synced = ensureCycleDraftTasks(services, tasks, cycleIndex);
    if (!tasksMatch(synced, tasks)) {
      onTasksChange(synced);
    }
    // Only re-run when the user changes contract month/cycle tab.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- tasks/services read from render at cycle change
  }, [cycleIndex, monthly, contractCycles.length]);

  const [view, setView] = useState<"calendar" | "list">("calendar");
  const [serviceFilter, setServiceFilter] = useState("");
  const [employeeFilter, setEmployeeFilter] = useState("");
  const [sortKey, setSortKey] = useState<"date" | "task" | "service" | "employee">("date");
  const [sortAsc, setSortAsc] = useState(true);
  const [placeKey, setPlaceKey] = useState("");
  const [moreDate, setMoreDate] = useState<string | null>(null);
  const [focusKey, setFocusKey] = useState("");
  const editorRef = useRef<HTMLDivElement>(null);

  const selectedCycle = contractCycles[cycleIndex] ?? null;
  const rangeStart = monthly && selectedCycle ? selectedCycle.startDate : startDate;
  const rangeEnd =
    monthly && selectedCycle ? selectedCycle.endDate : endDate || startDate;
  const cycleTasks = useMemo(() => {
    if (!monthly || !contractCycles.length) return tasks;
    return filterTasksForBillingCycle(tasks, cycleIndex);
  }, [tasks, monthly, contractCycles.length, cycleIndex]);
  const cells =
    monthly && selectedCycle
      ? buildContractCycleCells(selectedCycle.startDate, selectedCycle.endDate)
      : buildMonthCells(cursor);
  const headerLabel =
    monthly && selectedCycle
      ? `${selectedCycle.label} (${selectedCycle.startDate} – ${selectedCycle.endDate})`
      : cursor.toLocaleString(undefined, { month: "long", year: "numeric" });
  const tasksByDate = useMemo(() => {
    const map = new Map<string, DraftTask[]>();
    const source = monthly && contractCycles.length ? cycleTasks : tasks;
    source.forEach((task) => {
      const day = normalizeScheduledDateIso(task.scheduledDate);
      if (!day) return;
      const list = map.get(day) ?? [];
      list.push(task);
      map.set(day, list);
    });
    return map;
  }, [tasks, cycleTasks, monthly, contractCycles.length]);

  const warnings = useMemo(() => {
    const messages = new Map<string, string[]>();
    tasks.forEach((task) => {
      const notesForTask: string[] = [];
      if (task.scheduledDate) {
        const day = parseIsoDate(task.scheduledDate)?.getDay();
        const legacyFriday = fridayLegacyScheduleWarning(task);
        if (legacyFriday) notesForTask.push(legacyFriday);
        else if (day != null && !isCompanyWorkingDayIndex(day, workingDays)) {
          notesForTask.push("Non-working day");
        }
        if (rangeStart && task.scheduledDate < rangeStart) notesForTask.push("Before the project starts");
        if (rangeEnd && task.scheduledDate > rangeEnd) notesForTask.push("After the project ends");
        if (taskNeedsTimeSlot(task, subForTask(services, task)) && task.startTime && task.endTime && task.endTime <= task.startTime) {
          notesForTask.push("End time must be later than the start time");
        }
        const past = changedScheduleError(task, originalSchedules, now, PROJECT_REGISTRATION_SCHEDULE_OPTIONS);
        if (past && past !== "End time must be later than the start time.") notesForTask.push(past);
        if (isHistoricalScheduledDate(task.scheduledDate, now) && !task.id) {
          notesForTask.push("Will be saved as completed (100%)");
        }
        const sub = subForTask(services, task);
        const durationMode = effectiveDurationMode(task, sub);
        const overlapWarning = projectTaskOverlapWarning(
          { ...task, durationMode },
          tasks.map((entry) => ({
            ...entry,
            durationMode: effectiveDurationMode(entry, subForTask(services, entry)),
          })),
        );
        if (overlapWarning) notesForTask.push(overlapWarning);
      }
      if (notesForTask.length) messages.set(task.clientKey, notesForTask);
    });
    return messages;
  }, [tasks, workingDays, rangeStart, rangeEnd, originalSchedules, now]);

  function patchTask(clientKey: string, patch: Partial<DraftTask>) {
    onTasksChange(tasks.map((task) => (task.clientKey === clientKey ? { ...task, ...patch } : task)));
  }

  function assertDateSchedulable(date: string): boolean {
    if (!date) return true;
    if (monthly && selectedCycle && !isDateInInclusiveRange(date, selectedCycle.startDate, selectedCycle.endDate)) {
      toast.error(`Choose a date within ${selectedCycle.label} (${selectedCycle.startDate} – ${selectedCycle.endDate}).`);
      return false;
    }
    if (rangeEnd && date > rangeEnd) {
      toast.error("That date is after the contract end date.");
      return false;
    }
    if (rangeStart && date < rangeStart) {
      toast.error("That date is before the contract start date.");
      return false;
    }
    return true;
  }

  function applyScheduledDate(clientKey: string, date: string) {
    if (!date) {
      patchTask(clientKey, { scheduledDate: "" });
      return;
    }
    if (isFridayIsoDate(date)) {
      toast.error(FRIDAY_NON_WORKING_DAY_MESSAGE);
      return;
    }
    if (!assertDateSchedulable(date)) return;
    patchTask(clientKey, { scheduledDate: date });
  }

  function placeOnDate(clientKey: string, date: string) {
    if (!clientKey) return;
    if (isFridayIsoDate(date)) {
      toast.error(FRIDAY_NON_WORKING_DAY_MESSAGE);
      return;
    }
    if (!assertDateSchedulable(date)) return;
    patchTask(clientKey, { scheduledDate: date });
    setPlaceKey("");
    setFocusKey(clientKey);
    setSelectedDate(date);
  }

  function chooseDay(date: string) {
    setMoreDate(null);
    setSelectedDate(date);
    if (placeKey) placeOnDate(placeKey, date);
    else setFocusKey("");
  }

  function showMonth(offset: number) {
    const next = new Date(cursor.getFullYear(), cursor.getMonth() + offset, 1);
    setCursor(next);
    setMoreDate(null);
    const monthKey = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}`;
    if (selectedDate.startsWith(monthKey)) return;
    const first = formatIsoDate(next);
    const day = first < todayParts.date && todayParts.date.startsWith(monthKey) ? todayParts.date : first;
    if (day.startsWith(monthKey)) setSelectedDate(day);
  }

  function showContractCycle(offset: number) {
    if (!contractCycles.length) return;
    const next = Math.min(Math.max(0, cycleIndex + offset), contractCycles.length - 1);
    setCycleIndex(next);
    setMoreDate(null);
    const cycle = contractCycles[next];
    if (cycle) setSelectedDate(cycle.startDate);
  }

  function openTask(date: string, clientKey: string) {
    setSelectedDate(date);
    setFocusKey(clientKey);
    setMoreDate(null);
    window.setTimeout(() => {
      editorRef.current?.querySelector(`[data-task-key="${clientKey}"]`)?.scrollIntoView({ block: "nearest" });
    }, 0);
  }

    const subRows = services.flatMap((service) =>
    service.subServices
      .filter((sub) => sub.name.trim() || Number(sub.quantity) > 0)
      .map((sub) => {
        const pool = monthly && contractCycles.length ? cycleTasks : tasks;
        const items = pool.filter((task) => task.subServiceKey === sub.clientKey && !task.isExtra);
        const qty = Math.max(Number(sub.quantity) || 0, items.length);
        const scheduling = subServiceSchedulingStatus(pool, sub);
        return {
          key: sub.clientKey,
          name: sub.name.trim() || "Item",
          serviceName: service.serviceName,
          serviceId: service.serviceId,
          quantity: qty,
          unit: sub.unit,
          employee: staffName(staff, sub.assigneeId),
          status: items.length === 0 ? "No items" : scheduling.label,
        };
      }),
  );

  const listTasks = monthly && contractCycles.length ? cycleTasks : tasks;
  const filtered = listTasks
    .filter((task) => (serviceFilter ? task.serviceId === serviceFilter : true))
    .filter((task) => (employeeFilter ? task.assigneeId === employeeFilter : true))
    .slice()
    .sort((left, right) => {
      const value = (task: DraftTask) => {
        if (sortKey === "task") return taskLabel(task, services, tasks);
        if (sortKey === "service") return task.serviceName;
        if (sortKey === "employee") return staffName(staff, task.assigneeId);
        return task.scheduledDate || "9999-99-99";
      };
      const compared = value(left).localeCompare(value(right));
      return sortAsc ? compared : -compared;
    });

  function toggleSort(key: typeof sortKey) {
    if (sortKey === key) setSortAsc((current) => !current);
    else {
      setSortKey(key);
      setSortAsc(true);
    }
  }

  const unscheduled = listTasks.filter((task) => !isTaskScheduleComplete(task, subForTask(services, task)));

  function applyWeeklyPattern(subKey: string) {
    const sub = services.flatMap((service) => service.subServices).find((item) => item.clientKey === subKey);
    if (!sub) return;
    const timeError = validateSubWeekdayTimes(sub);
    if (timeError) {
      toast.error(timeError);
      return;
    }
    const weekdays = sub.weeklyWeekdays || [];
    if (!weekdays.length) {
      toast.error("Select at least one weekday for this sub service on the Services tab.");
      return;
    }
    const periodEnd = generationEnd || endDate || "";
    const monthRange =
      monthly && contractCycles.length
        ? resolveGenerateRangeForContractCycle(
            cycleIndex,
            contractCycles,
            generationStart || startDate,
            periodEnd,
          )
        : resolveGenerateRangeForCalendarMonth(
            cursor.getFullYear(),
            cursor.getMonth(),
            generationStart || startDate,
            periodEnd,
            generationCycles,
            monthly,
          );
    if (!monthRange) {
      toast.error("This cycle is outside the contract dates. Check the contract start and end dates.");
      return;
    }
    const { start: genStart, end: genEnd, monthLabel: generateMonthLabel } = monthRange;
    let syncedTasks = syncDraftTasks(services, tasks);
    if (monthly && contractCycles.length) {
      syncedTasks = ensureCycleDraftTasks(services, syncedTasks, cycleIndex);
    }
    const contractTasks = syncedTasks.filter(
      (task) =>
        task.subServiceKey === subKey &&
        !task.isExtra &&
        (monthly && contractCycles.length
          ? (task.billingCycleIndex ?? 0) === cycleIndex
          : true),
    );
    const configuredQty = Number(sub.quantity);
    const qty = Math.max(Number.isFinite(configuredQty) && configuredQty > 0 ? configuredQty : 0, contractTasks.length);
    if (qty < 1) {
      toast.error("Set a quantity greater than zero on the Services tab.");
      return;
    }
    const dates = collectWeekdayDates(genStart, genEnd, weekdays, qty);
    if (dates.length < qty) {
      toast.error(
        `Only ${dates.length} matching ${weekdays.map((day) => WEEKDAY_SHORT[day]).join("/")} day(s) in range — need ${qty}. Adjust quantity or extend the project/cycle dates.`,
      );
      return;
    }
    if (!dates.length) {
      toast.error("No matching weekdays in the project date range.");
      return;
    }
    const result = applyWeeklyDatesToSubTasks(syncedTasks, subKey, dates, sub, {
      defaultTimes: parseWorkingHoursWindow(hours),
      replaceWeeklyDates: true,
      billingCycleIndex: monthly && contractCycles.length ? cycleIndex : undefined,
      cycleRange: { start: genStart, end: genEnd },
    });
    onTasksChange(result.tasks);
    const assignedForSub = result.tasks.filter(
      (task) => task.subServiceKey === subKey && !task.isExtra && hasScheduledDate(task),
    );
    if (assignedForSub.length < qty) {
      toast.error(
        `Only ${assignedForSub.length} of ${qty} "${sub.name || "sub service"}" items received dates. Check project/cycle end date or quantity.`,
      );
    }
    if (result.unchanged) {
      toast.success(`${sub.name || "Sub service"}: dates already generated (${dates.length}/${qty}).`);
      return;
    }
    const assignedSlots = result.tasks.filter((task) => task.subServiceKey === subKey && !task.isExtra && hasScheduledDate(task)).length;
    toast.success(
      `Assigned ${assignedSlots}/${qty} dates for ${sub.name || "sub service"} in ${generateMonthLabel} (${result.assignedCount} updated).`,
    );
  }

  return (
    <div className="space-y-5">
      <div className="rounded-lg border border-zinc-200 p-4">
        <p className="mb-3 text-xs font-medium uppercase tracking-wide text-zinc-500">Schedule settings</p>
        <div className="flex flex-wrap items-center gap-2">
          {SELECTABLE_WORKING_DAY_INDICES.map((index) => (
            <button
              key={WEEKDAY_SHORT[index]}
              type="button"
              onClick={() => {
                const normalized = normalizeCompanyWorkingDays(workingDays);
                onWorkingDaysChange(
                  normalized.includes(index)
                    ? normalized.filter((value) => value !== index)
                    : [...normalized, index].sort((a, b) => a - b),
                );
              }}
              className={cn(
                "rounded-md border px-3 py-1 text-sm",
                workingDays.includes(index) ? "border-primary bg-primary text-white" : "border-zinc-200",
              )}
            >
              {WEEKDAY_SHORT[index]}
            </button>
          ))}
          <span
            className="rounded-md border border-zinc-200 bg-zinc-100 px-3 py-1 text-sm font-medium text-zinc-500"
            title="Friday is always a non-working day"
          >
            {WEEKDAY_SHORT[FRIDAY_DAY_INDEX]} — OFF
          </span>
        </div>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className="text-sm text-zinc-600">Working hours
            <input className={cn(fieldClass, "mt-1.5")} value={hours} onChange={(event) => onHoursChange(event.target.value)} />
          </label>
          <label className="text-sm text-zinc-600">Schedule notes
            <input className={cn(fieldClass, "mt-1.5")} value={notes} onChange={(event) => onNotesChange(event.target.value)} />
          </label>
        </div>
      </div>

      {services.some((service) => service.subServices.some((sub) => sub.scheduleMode === "weekly_recurring")) ? (
        <div className="rounded-lg border border-zinc-200 p-4">
          <p className="mb-2 text-xs font-medium uppercase tracking-wide text-zinc-500">Recurring weekly schedule</p>
          <p className="mb-3 text-sm text-zinc-500">
            {monthly && contractCycles.length
              ? "Generate dates for the contract cycle shown on the calendar (Previous cycle / Next cycle), up to each sub's quantity. Other cycles are not changed."
              : "Generate dates for the month shown on the calendar (use Previous/Next), up to each sub's quantity. Review and adjust before saving."}
          </p>
          <div className="space-y-2">
            {services.flatMap((service) =>
              service.subServices
                .filter((sub) => sub.scheduleMode === "weekly_recurring")
                .map((sub) => {
                  const weekdays = (sub.weeklyWeekdays || [])
                    .map((day) => WEEKDAY_SHORT[day])
                    .filter(Boolean)
                    .join(", ");
                  const qty = Math.max(
                    Number(sub.quantity) || 0,
                    tasks.filter((task) => task.subServiceKey === sub.clientKey && !task.isExtra).length,
                  );
                  const scheduling = subServiceSchedulingStatus(tasks, sub);
                  return (
                    <div
                      key={sub.clientKey}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-zinc-100 px-3 py-2"
                    >
                      <div>
                        <p className="text-sm font-medium">{sub.name || "Sub service"}</p>
                        <p className="text-xs text-zinc-500">
                          {service.serviceName} · {weekdays || "No weekdays selected"} · Qty {qty} · {scheduling.label}
                        </p>
                      </div>
                      <Button type="button" size="sm" variant="outline" onClick={() => applyWeeklyPattern(sub.clientKey)}>
                        Generate dates
                      </Button>
                    </div>
                  );
                }),
            )}
          </div>
        </div>
      ) : null}

      <div className="overflow-x-auto rounded-lg border border-zinc-200">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-zinc-100 text-left text-xs text-zinc-500">
              <th className="px-3 py-2.5">Sub service</th>
              <th className="px-3 py-2.5">Main service</th>
              <th className="px-3 py-2.5">Qty</th>
              <th className="px-3 py-2.5">Unit</th>
              <th className="px-3 py-2.5">Default employee</th>
              <th className="px-3 py-2.5">Status</th>
            </tr>
          </thead>
          <tbody>
            {subRows.length === 0 ? (
              <tr><td colSpan={6} className="px-3 py-4 text-zinc-500">Add sub services on the previous tab. Each quantity becomes its own work item here.</td></tr>
            ) : subRows.map((row) => (
              <tr key={row.key} className="border-t border-zinc-100">
                <td className="px-3 py-2.5">
                  <span className={cn("mr-2 inline-block h-2 w-2 rounded-full", serviceColor(row.serviceId).split(" ")[0])} />
                  {row.name}
                </td>
                <td className="px-3 py-2.5">{row.serviceName}</td>
                <td className="px-3 py-2.5">{row.quantity}</td>
                <td className="px-3 py-2.5">{row.unit}</td>
                <td className="px-3 py-2.5">{row.employee}</td>
                <td className="px-3 py-2.5">{row.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex gap-2">
        <Button type="button" variant={view === "calendar" ? "default" : "outline"} size="sm" onClick={() => setView("calendar")}>Calendar</Button>
        <Button type="button" variant={view === "list" ? "default" : "outline"} size="sm" onClick={() => setView("list")}>List</Button>
      </div>

      {view === "calendar" ? (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2 text-xs"
              disabled={monthly ? cycleIndex <= 0 : false}
              onClick={() => (monthly && contractCycles.length ? showContractCycle(-1) : showMonth(-1))}
            >
              {monthly && contractCycles.length ? "Previous cycle" : "Previous"}
            </Button>
            <h3 className="text-center text-sm font-medium">{headerLabel}</h3>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2 text-xs"
              disabled={monthly ? cycleIndex >= contractCycles.length - 1 : false}
              onClick={() => (monthly && contractCycles.length ? showContractCycle(1) : showMonth(1))}
            >
              {monthly && contractCycles.length ? "Next cycle" : "Next"}
            </Button>
          </div>
          <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-medium text-zinc-500 sm:gap-1.5 sm:text-[11px]">
            {WEEKDAY_SHORT.map((day, index) => (
              <div key={day} className={cn("truncate", index === FRIDAY_DAY_INDEX && "text-zinc-400")}>
                {day}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7 gap-1 sm:gap-1.5">
            {cells.map((cell) => {
              const inCycle =
                "inCycle" in cell ? Boolean(cell.inCycle) : "inMonth" in cell ? Boolean(cell.inMonth) : true;
              const dayTasksForCell = tasksByDate.get(cell.date) ?? [];
              const visibleTasks = dayTasksForCell.slice(0, 2);
              const hiddenCount = dayTasksForCell.length - visibleTasks.length;
              const inRange = (!rangeStart || cell.date >= rangeStart) && (!rangeEnd || cell.date <= rangeEnd);
              const dayIndex = parseIsoDate(cell.date)?.getDay() ?? -1;
              const isFridayOff = dayIndex === FRIDAY_DAY_INDEX;
              const working = isCompanyWorkingDayIndex(dayIndex, workingDays);
              return (
                <div key={cell.date} className={cn("relative min-w-0", moreDate === cell.date && "z-30")}>
                  <div
                    role="button"
                    tabIndex={inCycle ? 0 : -1}
                    onClick={() => inCycle && chooseDay(cell.date)}
                    onKeyDown={(event) => {
                      if (!inCycle) return;
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        chooseDay(cell.date);
                      }
                    }}
                    className={cn(
                      "h-[84px] overflow-hidden rounded-md border p-1 text-left sm:h-[96px] sm:p-1.5",
                      selectedDate === cell.date ? "border-primary ring-1 ring-primary" : "border-zinc-200",
                      inCycle ? "bg-white" : "bg-zinc-50 text-zinc-400",
                      !inRange && "opacity-60",
                      cell.date < todayParts.date && "opacity-70",
                      isFridayOff && inCycle && "bg-zinc-100",
                      !working && !isFridayOff && "bg-zinc-50",
                    )}
                  >
                    <div className="flex items-center justify-between gap-0.5 text-[10px] font-medium leading-none sm:text-[11px]">
                      <span>{Number(cell.date.slice(8))}</span>
                      {isFridayOff && inCycle ? (
                        <span className="truncate text-[8px] font-semibold uppercase text-zinc-500 sm:text-[9px]">OFF</span>
                      ) : null}
                    </div>
                    <div className="mt-1 space-y-0.5">
                      {visibleTasks.map((task) => (
                        <button
                          key={task.clientKey}
                          type="button"
                          title={`${taskLabel(task, services, tasks)} · ${staffName(staff, task.assigneeId)}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            openTask(cell.date, task.clientKey);
                          }}
                          className={cn("flex h-[18px] w-full min-w-0 items-center gap-1 truncate rounded px-1 text-left text-[10px] leading-none sm:h-5 sm:text-[11px]", serviceColor(task.serviceId))}
                        >
                          <span className="min-w-0 flex-1 truncate">{taskLabel(task, services, tasks)}</span>
                          <span className="hidden max-w-[40%] shrink-0 truncate opacity-80 sm:inline">{staffName(staff, task.assigneeId).split(" ")[0]}</span>
                        </button>
                      ))}
                      {hiddenCount > 0 ? (
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            setMoreDate((current) => (current === cell.date ? null : cell.date));
                          }}
                          className="block h-3.5 w-full truncate text-left text-[10px] font-medium leading-none text-primary hover:underline"
                        >
                          +{hiddenCount} more
                        </button>
                      ) : null}
                    </div>
                  </div>
                  {moreDate === cell.date ? (
                    <div className={cn("absolute top-full z-30 mt-1 w-52 max-w-[70vw] rounded-md border border-zinc-200 bg-white p-1.5 shadow-lg", (parseIsoDate(cell.date)?.getDay() ?? 0) >= 5 ? "right-0" : "left-0")}>
                      <p className="px-1 pb-1 text-[10px] font-medium text-zinc-500">{cell.date}</p>
                      <div className="max-h-40 space-y-0.5 overflow-y-auto">
                        {dayTasksForCell.map((task) => (
                          <button
                            key={task.clientKey}
                            type="button"
                            onClick={() => openTask(cell.date, task.clientKey)}
                            className={cn("flex h-5 w-full min-w-0 items-center gap-1 truncate rounded px-1 text-left text-[11px] leading-none", serviceColor(task.serviceId))}
                          >
                            <span className="min-w-0 flex-1 truncate">{taskLabel(task, services, tasks)}</span>
                            <span className="max-w-[45%] shrink-0 truncate opacity-80">{staffName(staff, task.assigneeId).split(" ")[0]}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>

          <div ref={editorRef} className="rounded-lg border border-zinc-200 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-medium">Place on {selectedDate}</h3>
              <div className="flex items-center gap-2">
                <select className={cn(fieldClass, "w-56")} value={placeKey} onChange={(event) => setPlaceKey(event.target.value)}>
                  <option value="">Place an unscheduled item</option>
                  {unscheduled.map((task) => (
                    <option key={task.clientKey} value={task.clientKey}>{taskLabel(task, services, tasks)}</option>
                  ))}
                </select>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!placeKey || isFridayIsoDate(selectedDate)}
                  onClick={() => placeOnDate(placeKey, selectedDate)}
                >
                  Add to this date
                </Button>
              </div>
            </div>
            {selectedDate < todayParts.date ? (
              <p className="mt-2 text-xs text-zinc-600">Past date — new tasks save as completed.</p>
            ) : null}
            {isFridayIsoDate(selectedDate) ? (
              <p className="mt-2 text-xs text-amber-700">{FRIDAY_NON_WORKING_DAY_MESSAGE}</p>
            ) : null}
            {focusKey ? (
              <div className="mt-3 space-y-3">
                {tasks.filter((task) => task.clientKey === focusKey).map((task) => (
                  <TaskEditor
                    services={services}
                    allTasks={tasks}
                    key={task.clientKey}
                    task={task}
                    staff={staff}
                    highlighted
                    warnings={warnings.get(task.clientKey) ?? []}
                    minDate=""
                    minStartTime=""
                    onChange={(patch) => {
                      if (patch.scheduledDate) {
                        applyScheduledDate(task.clientKey, patch.scheduledDate);
                        const { scheduledDate: _omit, ...rest } = patch;
                        if (Object.keys(rest).length) patchTask(task.clientKey, rest);
                        return;
                      }
                      patchTask(task.clientKey, patch);
                    }}
                    onClear={() => {
                      patchTask(task.clientKey, { scheduledDate: "" });
                      setFocusKey("");
                    }}
                  />
                ))}
              </div>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <select className={fieldClass} value={serviceFilter} onChange={(event) => setServiceFilter(event.target.value)}>
              <option value="">All services</option>
              {services.map((service) => <option key={service.serviceId} value={service.serviceId}>{service.serviceName}</option>)}
            </select>
            <select className={fieldClass} value={employeeFilter} onChange={(event) => setEmployeeFilter(event.target.value)}>
              <option value="">All employees</option>
              {staff.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
            </select>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] text-sm">
              <thead>
                <tr className="text-left text-xs text-zinc-500">
                  <th className="py-2"><button type="button" onClick={() => toggleSort("date")}>Scheduled date</button></th>
                  <th><button type="button" onClick={() => toggleSort("task")}>Task</button></th>
                  <th><button type="button" onClick={() => toggleSort("service")}>Main service</button></th>
                  <th>Sub service</th>
                  <th><button type="button" onClick={() => toggleSort("employee")}>Employee</button></th>
                  <th>Start time</th>
                  <th>End time</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {filtered.map((task) => {
                  const sub = subForTask(services, task);
                  const needsSlot = taskNeedsTimeSlot(task, sub);
                  return (
                  <tr key={task.clientKey} className="border-t border-zinc-100 align-top">
                    <td className="py-2 pr-2">
                      <input
                        type="date"
                        className={fieldClass}
                        value={task.scheduledDate}
                        onChange={(event) => applyScheduledDate(task.clientKey, event.target.value)}
                      />
                    </td>
                    <td className="pr-2">
                      <div>{taskLabel(task, services, tasks)}</div>
                      <input className={cn(fieldClass, "mt-1")} placeholder="Notes" value={task.notes} onChange={(event) => patchTask(task.clientKey, { notes: event.target.value })} />
                      {(warnings.get(task.clientKey) ?? []).map((warning) => (
                        <p
                          key={warning}
                          className={cn(
                            "text-xs",
                            warning === PAST_SCHEDULE_MESSAGE || warning === FRIDAY_NON_WORKING_DAY_MESSAGE
                              ? "text-red-600"
                              : "text-amber-600",
                          )}
                        >
                          {warning}
                        </p>
                      ))}
                    </td>
                    <td className="pr-2">{task.serviceName}</td>
                    <td className="pr-2">{task.subServiceName}</td>
                    <td className="pr-2">
                      <select className={fieldClass} value={task.assigneeId} onChange={(event) => patchTask(task.clientKey, { assigneeId: event.target.value })}>
                        <option value="">Unassigned</option>
                        {staff.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
                      </select>
                    </td>
                    <td className="pr-2">
                      {needsSlot ? (
                        <input type="time" className={fieldClass} value={task.startTime} onChange={(event) => patchTask(task.clientKey, { startTime: event.target.value })} />
                      ) : (
                        <span className="text-xs text-zinc-400">—</span>
                      )}
                    </td>
                    <td className="pr-2">
                      {needsSlot ? (
                        <input type="time" className={fieldClass} value={task.endTime} onChange={(event) => patchTask(task.clientKey, { endTime: event.target.value })} />
                      ) : (
                        <span className="text-xs text-zinc-500">{formatDurationLabel(task.estimatedDurationMinutes ?? sub?.estimatedDurationMinutes)}</span>
                      )}
                    </td>
                    <td>
                      <button type="button" className="text-xs text-zinc-500 hover:underline" onClick={() => patchTask(task.clientKey, { scheduledDate: "" })}>Clear date</button>
                    </td>
                  </tr>
                );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

function taskLabel(task: DraftTask, services: DraftService[], allTasks: DraftTask[]) {
  const sub = services.flatMap((service) => service.subServices).find((item) => item.clientKey === task.subServiceKey);
  const label = sub?.name.trim();
  if (!label) return task.name;
  const number = String(contractTaskOrdinal(task, allTasks)).padStart(2, "0");
  return `${task.isExtra ? "Extra " : ""}${label} ${number}`;
}

function TaskEditor({
  task,
  services,
  allTasks,
  staff,
  warnings,
  highlighted = false,
  minDate,
  minStartTime,
  onChange,
  onClear,
}: {
  task: DraftTask;
  services: DraftService[];
  allTasks: DraftTask[];
  staff: Staff[];
  warnings: string[];
  highlighted?: boolean;
  minDate?: string;
  minStartTime: string;
  onChange: (patch: Partial<DraftTask>) => void;
  onClear: () => void;
}) {
  const sub = subForTask(services, task);
  const needsSlot = taskNeedsTimeSlot(task, sub);
  return (
    <div data-task-key={task.clientKey} className={cn("rounded-md border border-zinc-100 p-2", highlighted && "border-primary ring-1 ring-primary")}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <div>
          <p className="text-sm font-medium">{taskLabel(task, services, allTasks)}</p>
          <p className="text-xs text-zinc-500">{task.serviceName} · {task.subServiceName}</p>
        </div>
        <button type="button" className="text-xs text-zinc-500 hover:underline" onClick={onClear}>Remove from this date</button>
      </div>
      <div className={cn("grid gap-2", needsSlot ? "sm:grid-cols-3" : "sm:grid-cols-2")}>
        <select className={fieldClass} value={task.assigneeId} onChange={(event) => onChange({ assigneeId: event.target.value })}>
          <option value="">Unassigned</option>
          {staff.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
        </select>
        {needsSlot ? (
          <>
            <label className="text-xs text-zinc-500">Start time
              <input type="time" min={minStartTime || undefined} className={fieldClass} value={task.startTime} onChange={(event) => onChange({ startTime: event.target.value })} />
            </label>
            <label className="text-xs text-zinc-500">End time
              <input type="time" className={fieldClass} value={task.endTime} onChange={(event) => onChange({ endTime: event.target.value })} />
            </label>
          </>
        ) : (
          <label className="text-xs text-zinc-500">Estimated duration
            <p className={cn(fieldClass, "flex items-center text-zinc-700")}>
              {formatDurationLabel(task.estimatedDurationMinutes ?? sub?.estimatedDurationMinutes)}
            </p>
            <span className="mt-0.5 block text-[10px] text-zinc-400">Edit default on the Services tab. Work may start any time on this date.</span>
          </label>
        )}
      </div>
      <label className="mt-2 block text-xs text-zinc-500">Scheduled date
        <input
          className={fieldClass}
          type="date"
          min={minDate || undefined}
          value={task.scheduledDate}
          onChange={(event) => {
            const next = event.target.value;
            if (isFridayIsoDate(next)) {
              toast.error(FRIDAY_NON_WORKING_DAY_MESSAGE);
              return;
            }
            onChange({ scheduledDate: next });
          }}
        />
      </label>
      <input className={cn(fieldClass, "mt-2")} placeholder="Schedule notes" value={task.notes} onChange={(event) => onChange({ notes: event.target.value })} />
      {warnings.map((warning) => (
        <p
          key={warning}
          className={cn(
            "mt-1 text-xs",
            warning === PAST_SCHEDULE_MESSAGE || warning === FRIDAY_NON_WORKING_DAY_MESSAGE
              ? "text-red-600"
              : warning === FRIDAY_LEGACY_SCHEDULE_WARNING
                ? "text-amber-700"
                : "text-amber-600",
          )}
        >
          {warning}
        </p>
      ))}
    </div>
  );
}
