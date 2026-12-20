import { dayIndexFromIsoDate, isFridayIsoDate, resolveCompanyWorkingDays } from "@/lib/company-working-days";
import { normalizeCalendarIsoDate } from "@/lib/project-cycles";
import { evaluateScheduledTask, zonedNowParts } from "@/lib/scheduled-task-window";

export type SubScheduleMode = "specific" | "weekly_recurring";
export type SubDurationMode = "duration" | "time_slot";

export type WeeklyWeekdayTimeSlot = {
  startTime: string;
  endTime: string;
};

export type SubScheduleConfig = {
  scheduleMode?: SubScheduleMode;
  durationMode?: SubDurationMode;
  weeklyWeekdays?: number[];
  weeklyWeekdayTimes?: Record<string, WeeklyWeekdayTimeSlot>;
  estimatedDurationMinutes?: number;
};

export type DraftSubService = {
  clientKey: string;
  name: string;
  description: string;
  quantity: number;
  unit: string;
  targetQuantity: number;
  assigneeId: string;
  scheduleMode?: SubScheduleMode;
  durationMode?: SubDurationMode;
  weeklyWeekdays?: number[];
  weeklyWeekdayTimes?: Record<string, WeeklyWeekdayTimeSlot>;
  estimatedDurationMinutes?: number;
};

export type DraftService = {
  serviceId: string;
  serviceName: string;
  subServices: DraftSubService[];
};

export type DraftTask = {
  id?: string;
  clientKey: string;
  name: string;
  description: string;
  serviceId: string;
  serviceName: string;
  subServiceName: string;
  subServiceKey: string;
  assigneeId: string;
  scheduledDate: string;
  startTime: string;
  endTime: string;
  notes: string;
  priority: string;
  status: string;
  isExtra?: boolean;
  pendingExtra?: boolean;
  pendingSignature?: string;
  extraReason?: string;
  durationMode?: SubDurationMode;
  scheduleMode?: SubScheduleMode;
  estimatedDurationMinutes?: number;
  billingCycleIndex?: number;
};

const DEFAULT_DURATION_MINUTES = 60;

export function defaultSubScheduleFields(): SubScheduleConfig {
  return {
    scheduleMode: "specific",
    durationMode: "time_slot",
    weeklyWeekdays: [],
    weeklyWeekdayTimes: {},
    estimatedDurationMinutes: DEFAULT_DURATION_MINUTES,
  };
}

export function normalizeSubScheduleMode(value: unknown): SubScheduleMode {
  const raw = String(value || "").toLowerCase();
  return raw === "weekly_recurring" || raw === "weekly" ? "weekly_recurring" : "specific";
}

export function normalizeSubDurationMode(value: unknown): SubDurationMode {
  return String(value || "").toLowerCase() === "duration" ? "duration" : "time_slot";
}

type TaskFeatureSource = { features?: Record<string, unknown> | null };

/** Rebuild sub schedule settings from saved project tasks when config keys are missing or stale. */
export function inferSubScheduleFromTaskFeatures(
  tasks: TaskFeatureSource[],
  subServiceId: string,
): SubScheduleConfig {
  const related = tasks.filter((task) => String(task.features?.subServiceId || "") === subServiceId);
  const base = defaultSubScheduleFields();
  if (!related.length) return base;

  let scheduleMode = base.scheduleMode!;
  let durationMode = base.durationMode!;
  let estimatedDurationMinutes = base.estimatedDurationMinutes;
  const weekdayCounts = new Map<number, number>();
  const timesByDay = new Map<number, WeeklyWeekdayTimeSlot>();

  for (const task of related) {
    const features = task.features || {};
    if (normalizeSubScheduleMode(features.scheduleMode) === "weekly_recurring") {
      scheduleMode = "weekly_recurring";
    }
    if (normalizeSubDurationMode(features.durationMode) === "duration") {
      durationMode = "duration";
    }
    const estimated = Number(features.estimatedDurationMinutes);
    if (Number.isFinite(estimated) && estimated > 0) {
      estimatedDurationMinutes = estimated;
    }
    const date = normalizeCalendarIsoDate(String(features.scheduledDate || ""));
    if (!date) continue;
    const dayIndex = dayIndexFromIsoDate(date);
    if (dayIndex == null || isFridayIsoDate(date)) continue;
    weekdayCounts.set(dayIndex, (weekdayCounts.get(dayIndex) || 0) + 1);
    const startTime = String(features.startTime || "").slice(0, 5);
    const endTime = String(features.endTime || "").slice(0, 5);
    if (/^\d{2}:\d{2}$/.test(startTime) && /^\d{2}:\d{2}$/.test(endTime) && endTime > startTime) {
      timesByDay.set(dayIndex, { startTime, endTime });
    }
  }

  const weeklyWeekdays = [...weekdayCounts.entries()]
    .sort((left, right) => right[1] - left[1] || left[0] - right[0])
    .map(([dayIndex]) => dayIndex);

  const weeklyWeekdayTimes: Record<string, WeeklyWeekdayTimeSlot> = {};
  for (const dayIndex of weeklyWeekdays) {
    const slot = timesByDay.get(dayIndex);
    if (slot) weeklyWeekdayTimes[String(dayIndex)] = slot;
  }

  if (scheduleMode === "weekly_recurring" && !weeklyWeekdays.length) {
    scheduleMode = "specific";
  }

  return {
    scheduleMode,
    durationMode,
    weeklyWeekdays: scheduleMode === "weekly_recurring" ? weeklyWeekdays : [],
    weeklyWeekdayTimes: scheduleMode === "weekly_recurring" ? weeklyWeekdayTimes : {},
    estimatedDurationMinutes,
  };
}

/** Map orphaned subSchedules keys (old sub IDs) onto current subs after save/regenerate. */
export function alignOrphanSubScheduleKeys(
  subSchedules: Record<string, SubScheduleConfig>,
  subs: Array<{ id: string; name: string; serviceId: string }>,
): Record<string, SubScheduleConfig> {
  const aligned = { ...subSchedules };
  const known = new Set(subs.map((sub) => sub.id));
  const missing = subs.filter((sub) => !aligned[sub.id]);
  const orphans = Object.entries(subSchedules).filter(([key]) => !known.has(key));
  if (!orphans.length || orphans.length !== missing.length) return aligned;
  const sortedMissing = [...missing].sort(
    (left, right) => left.serviceId.localeCompare(right.serviceId) || left.name.localeCompare(right.name),
  );
  const sortedOrphans = [...orphans].sort((left, right) => left[0].localeCompare(right[0]));
  sortedMissing.forEach((sub, index) => {
    const config = sortedOrphans[index]?.[1];
    if (config) aligned[sub.id] = config;
  });
  return aligned;
}

export function resolveSubScheduleForEdit(
  subId: string,
  subSchedules: Record<string, SubScheduleConfig>,
  tasks: TaskFeatureSource[],
): SubScheduleConfig {
  const fromTasks = inferSubScheduleFromTaskFeatures(tasks, subId);
  const stored = subSchedules[subId];
  if (!stored) {
    return {
      ...defaultSubScheduleFields(),
      ...fromTasks,
      scheduleMode: normalizeSubScheduleMode(fromTasks.scheduleMode),
      durationMode: normalizeSubDurationMode(fromTasks.durationMode),
    };
  }
  return {
    ...defaultSubScheduleFields(),
    ...fromTasks,
    ...stored,
    scheduleMode: normalizeSubScheduleMode(stored.scheduleMode ?? fromTasks.scheduleMode),
    durationMode: normalizeSubDurationMode(stored.durationMode ?? fromTasks.durationMode),
    weeklyWeekdays: (stored.weeklyWeekdays?.length ? stored.weeklyWeekdays : fromTasks.weeklyWeekdays) || [],
    weeklyWeekdayTimes:
      stored.weeklyWeekdayTimes && Object.keys(stored.weeklyWeekdayTimes).length
        ? stored.weeklyWeekdayTimes
        : (fromTasks.weeklyWeekdayTimes ?? {}),
    estimatedDurationMinutes:
      stored.estimatedDurationMinutes ?? fromTasks.estimatedDurationMinutes ?? DEFAULT_DURATION_MINUTES,
  };
}

export function normalizeTimeInput(value?: string | null): string {
  const match = /^(\d{2}):(\d{2})/.exec(String(value || ""));
  return match ? `${match[1]}:${match[2]}` : "";
}

export function weekdayTimeSlotForSub(
  sub: DraftSubService | undefined,
  dayIndex: number,
): WeeklyWeekdayTimeSlot | undefined {
  if (!sub?.weeklyWeekdayTimes) return undefined;
  const direct = sub.weeklyWeekdayTimes[String(dayIndex)] ?? sub.weeklyWeekdayTimes[dayIndex as unknown as string];
  if (!direct) return undefined;
  const startTime = normalizeTimeInput(direct.startTime);
  const endTime = normalizeTimeInput(direct.endTime);
  if (!startTime || !endTime || endTime <= startTime) return undefined;
  return { startTime, endTime };
}

/** Start/end times for a generated date from the sub's per-weekday configuration. */
export function resolveWeekdaySlotTimes(
  sub: DraftSubService | undefined,
  scheduledDate: string,
  fallback: { start: string; end: string },
): { start: string; end: string } {
  if (!sub || sub.durationMode === "duration") return { start: "", end: "" };
  const dayIndex = dayIndexFromIsoDate(normalizeScheduledDateIso(scheduledDate));
  if (dayIndex == null) return fallback;
  const configured = weekdayTimeSlotForSub(sub, dayIndex);
  return configured ? { start: configured.startTime, end: configured.endTime } : fallback;
}

export function validateSubWeekdayTimes(sub: DraftSubService): string {
  if (sub.scheduleMode !== "weekly_recurring") return "";
  if (sub.durationMode === "duration") return "";
  const weekdays = sub.weeklyWeekdays || [];
  if (!weekdays.length) return "";
  for (const day of weekdays) {
    const slot = weekdayTimeSlotForSub(sub, day);
    if (!slot) {
      return `Set a valid start and end time for ${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][day] || "weekday"}.`;
    }
  }
  return "";
}

export function subForTask(services: DraftService[], task: DraftTask): DraftSubService | undefined {
  return services.flatMap((service) => service.subServices).find((sub) => sub.clientKey === task.subServiceKey);
}

export function effectiveDurationMode(task: DraftTask, sub?: DraftSubService): SubDurationMode {
  const mode = task.durationMode || sub?.durationMode || "time_slot";
  return mode === "duration" ? "duration" : "time_slot";
}

export function taskNeedsTimeSlot(task: DraftTask, sub?: DraftSubService): boolean {
  return effectiveDurationMode(task, sub) === "time_slot";
}

export function normalizeScheduledDateIso(value?: string | null): string {
  return normalizeCalendarIsoDate(value);
}

export function hasScheduledDate(task: DraftTask): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(normalizeScheduledDateIso(task.scheduledDate));
}

export function isTaskScheduleComplete(task: DraftTask, sub?: DraftSubService): boolean {
  const date = String(task.scheduledDate || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  if (!taskNeedsTimeSlot(task, sub)) {
    const minutes = Number(task.estimatedDurationMinutes ?? sub?.estimatedDurationMinutes);
    return Number.isFinite(minutes) && minutes > 0;
  }
  const start = String(task.startTime || "").slice(0, 5);
  const end = String(task.endTime || "").slice(0, 5);
  return /^\d{2}:\d{2}$/.test(start) && /^\d{2}:\d{2}$/.test(end) && end > start;
}

export function parseWorkingHoursWindow(hours: string): { start: string; end: string } {
  const match = /^(\d{2}:\d{2})\s*-\s*(\d{2}:\d{2})$/.exec(String(hours || "").trim());
  if (!match) return { start: "09:00", end: "17:00" };
  const start = match[1];
  const end = match[2];
  return end > start ? { start, end } : { start: "09:00", end: "17:00" };
}

/** Saved task with progress or review history — do not move dates on regenerate. */
export function isProjectTaskScheduleLocked(task: DraftTask): boolean {
  if (!task.id) return false;
  const status = String(task.status || "").toUpperCase();
  return (
    status === "COMPLETED"
    || status === "IN_PROGRESS"
    || status === "UNDER_REVIEW"
    || status === "ON_HOLD"
  );
}

export type DraftTaskScheduleSnapshot = Pick<
  DraftTask,
  | "clientKey"
  | "subServiceKey"
  | "scheduledDate"
  | "startTime"
  | "endTime"
  | "assigneeId"
  | "notes"
  | "priority"
  | "durationMode"
  | "scheduleMode"
  | "estimatedDurationMinutes"
  | "id"
  | "isExtra"
  | "name"
  | "status"
>;

export function snapshotDraftTaskSchedules(tasks: DraftTask[]): DraftTaskScheduleSnapshot[] {
  return tasks.map((task) => ({
    clientKey: task.clientKey,
    subServiceKey: task.subServiceKey,
    scheduledDate: task.scheduledDate,
    startTime: task.startTime,
    endTime: task.endTime,
    assigneeId: task.assigneeId,
    notes: task.notes,
    priority: task.priority,
    durationMode: task.durationMode,
    scheduleMode: task.scheduleMode,
    estimatedDurationMinutes: task.estimatedDurationMinutes,
    id: task.id,
    isExtra: task.isExtra,
    name: task.name,
    status: task.status,
  }));
}

export function mergeDraftTaskSchedules(
  tasks: DraftTask[],
  snapshots: DraftTaskScheduleSnapshot[] | undefined,
): DraftTask[] {
  if (!snapshots?.length) return tasks;
  const byKey = new Map(snapshots.map((entry) => [entry.clientKey, entry]));
  return tasks.map((task) => {
    const snap = byKey.get(task.clientKey);
    if (!snap) return task;
    return {
      ...task,
      scheduledDate: snap.scheduledDate || task.scheduledDate,
      startTime: snap.startTime ?? task.startTime,
      endTime: snap.endTime ?? task.endTime,
      assigneeId: snap.assigneeId || task.assigneeId,
      notes: snap.notes ?? task.notes,
      priority: snap.priority || task.priority,
      durationMode: snap.durationMode ?? task.durationMode,
      scheduleMode: snap.scheduleMode ?? task.scheduleMode,
      estimatedDurationMinutes: snap.estimatedDurationMinutes ?? task.estimatedDurationMinutes,
      id: snap.id || task.id,
      status: snap.status || task.status,
    };
  });
}

/** Apply planner task edits onto the synced task list without dropping generated dates. */
export function mergePlannerTaskUpdates(
  services: DraftService[],
  current: DraftTask[],
  updated: DraftTask[],
): DraftTask[] {
  const synced = syncDraftTasks(services, current);
  const byKey = new Map(updated.map((task) => [task.clientKey, task]));
  const merged = synced.map((task) => {
    const patch = byKey.get(task.clientKey);
    if (!patch) return task;
    return {
      ...task,
      scheduledDate: patch.scheduledDate ? normalizeScheduledDateIso(patch.scheduledDate) : patch.scheduledDate,
      startTime: patch.startTime,
      endTime: patch.endTime,
      assigneeId: patch.assigneeId || task.assigneeId,
      notes: patch.notes,
      priority: patch.priority,
      durationMode: patch.durationMode ?? task.durationMode,
      scheduleMode: patch.scheduleMode ?? task.scheduleMode,
      estimatedDurationMinutes: patch.estimatedDurationMinutes ?? task.estimatedDurationMinutes,
      status: patch.status ?? task.status,
    };
  });
  for (const patch of updated) {
    if (!merged.some((task) => task.clientKey === patch.clientKey)) merged.push(patch);
  }
  return merged;
}

export function subServiceSchedulingStatus(
  tasks: DraftTask[],
  sub: DraftSubService,
): { dated: number; total: number; label: string } {
  const items = tasks.filter((task) => task.subServiceKey === sub.clientKey && !task.isExtra);
  const configuredQty = Math.max(1, Number(sub.quantity) || items.length || 1);
  const total = Math.max(configuredQty, items.length);
  const dated = items.filter((task) => hasScheduledDate(task)).length;
  const complete = items.filter((task) => isTaskScheduleComplete(task, sub)).length;
  let label = "Not scheduled";
  if (dated > 0 && dated < configuredQty) {
    label = `Partially scheduled · ${dated}/${configuredQty} scheduled`;
  } else if (dated >= configuredQty) {
    label =
      complete >= configuredQty
        ? "Fully scheduled"
        : `Partially scheduled · ${dated}/${configuredQty} dated (complete time slots)`;
  } else if (dated > 0) {
    label = `Partially scheduled · ${dated}/${configuredQty} scheduled`;
  }
  return { dated, total, label };
}

function addCalendarDays(iso: string, days: number): string {
  const parsed = parseIsoDate(iso);
  if (!parsed) return iso;
  const next = new Date(parsed);
  next.setDate(next.getDate() + days);
  return formatIsoDate(next);
}

/** Actual weekday occurrences in range (inclusive), capped at monthly quantity target. */
export function collectWeekdayDates(start: string, end: string, weekdays: number[], limit: number): string[] {
  const wanted = new Set(weekdays.filter((day) => Number.isInteger(day) && day >= 0 && day <= 6));
  if (!wanted.size || limit < 1) return [];

  const startIso = normalizeCalendarIsoDate(start);
  const endIso = normalizeCalendarIsoDate(end);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startIso) || !/^\d{4}-\d{2}-\d{2}$/.test(endIso)) return [];
  const rangeEnd = endIso >= startIso ? endIso : startIso;

  const out: string[] = [];
  let cursorIso = startIso;
  while (cursorIso <= rangeEnd && out.length < limit) {
    const dayIndex = dayIndexFromIsoDate(cursorIso);
    if (dayIndex != null && wanted.has(dayIndex) && !isFridayIsoDate(cursorIso)) {
      out.push(cursorIso);
    }
    if (cursorIso >= rangeEnd) break;
    cursorIso = addCalendarDays(cursorIso, 1);
  }
  return out;
}

function enrichWeeklyTask(
  task: DraftTask,
  scheduledDate: string,
  sub: DraftSubService | undefined,
  defaultTimes: { start: string; end: string },
): DraftTask {
  const durationMode = effectiveDurationMode(task, sub);
  const assigneeId = sub?.assigneeId || task.assigneeId || "";
  const needsSlot = durationMode === "time_slot";
  const slotTimes = needsSlot ? resolveWeekdaySlotTimes(sub, scheduledDate, defaultTimes) : { start: "", end: "" };
  let startTime = needsSlot ? slotTimes.start : "";
  let endTime = needsSlot ? slotTimes.end : "";
  return {
    ...task,
    scheduledDate: normalizeScheduledDateIso(scheduledDate),
    assigneeId,
    scheduleMode: sub?.scheduleMode || task.scheduleMode || "weekly_recurring",
    durationMode,
    estimatedDurationMinutes: sub?.estimatedDurationMinutes ?? task.estimatedDurationMinutes ?? DEFAULT_DURATION_MINUTES,
    startTime: needsSlot ? startTime : "",
    endTime: needsSlot ? endTime : "",
  };
}

export type ApplyWeeklyDatesResult = {
  tasks: DraftTask[];
  assignedCount: number;
  unchanged: boolean;
};

function taskBillingCycleIndex(task: DraftTask): number {
  return Number.isFinite(task.billingCycleIndex) ? Number(task.billingCycleIndex) : 0;
}

export function filterTasksForBillingCycle(tasks: DraftTask[], cycleIndex: number): DraftTask[] {
  return tasks.filter((task) => taskBillingCycleIndex(task) === cycleIndex);
}

/** Drop extra unscheduled copies from earlier months when a later cycle already has a full set. */
export function pruneRedundantUnscheduledPriorCycles(
  services: DraftService[],
  tasks: DraftTask[],
): DraftTask[] {
  const removeKeys = new Set<string>();
  for (const service of services) {
    for (const sub of service.subServices) {
      const qty = Math.max(Number(sub.quantity) || 0, 0);
      if (qty < 1) continue;
      const contract = tasks.filter((task) => task.subServiceKey === sub.clientKey && !task.isExtra);
      if (contract.length <= qty) continue;

      const byCycle = new Map<number, DraftTask[]>();
      for (const task of contract) {
        const cycle = taskBillingCycleIndex(task);
        if (!byCycle.has(cycle)) byCycle.set(cycle, []);
        byCycle.get(cycle)!.push(task);
      }
      const cycles = [...byCycle.keys()].sort((left, right) => left - right);
      const maxCycle = cycles[cycles.length - 1] ?? 0;
      const maxGroup = byCycle.get(maxCycle) ?? [];
      if (maxGroup.length < qty || maxCycle < 1) continue;

      for (const cycle of cycles) {
        if (cycle >= maxCycle) continue;
        const group = byCycle.get(cycle) ?? [];
        if (group.length !== qty) continue;
        if (!group.every((task) => !normalizeScheduledDateIso(task.scheduledDate))) continue;
        group.forEach((task) => removeKeys.add(task.clientKey));
      }
    }
  }
  if (!removeKeys.size) return tasks;
  return tasks.filter((task) => !removeKeys.has(task.clientKey));
}

function relocateUnscheduledPriorCycleTasks(
  tasks: DraftTask[],
  subKey: string,
  qty: number,
  targetCycleIndex: number,
): { tasks: DraftTask[]; relocated: number } {
  if (targetCycleIndex < 1) return { tasks, relocated: 0 };
  const inTarget = tasks.filter(
    (task) =>
      task.subServiceKey === subKey && !task.isExtra && taskBillingCycleIndex(task) === targetCycleIndex,
  );
  if (inTarget.length > 0) return { tasks, relocated: 0 };

  const prior = tasks
    .filter((task) => task.subServiceKey === subKey && !task.isExtra && taskBillingCycleIndex(task) === 0)
    .sort((left, right) => slotIndex(left.clientKey) - slotIndex(right.clientKey) || left.clientKey.localeCompare(right.clientKey));
  if (prior.length !== qty || !prior.every((task) => !normalizeScheduledDateIso(task.scheduledDate))) {
    return { tasks, relocated: 0 };
  }

  const slotByKey = new Map(prior.map((task, index) => [task.clientKey, index + 1]));
  const next = tasks.map((task) => {
    const slot = slotByKey.get(task.clientKey);
    if (slot === undefined) return task;
    return {
      ...task,
      billingCycleIndex: targetCycleIndex,
      clientKey: makeSubCycleClientKey(subKey, targetCycleIndex, slot),
    };
  });
  return { tasks: next, relocated: prior.length };
}

export function ensureCycleDraftTasks(
  services: DraftService[],
  tasks: DraftTask[],
  cycleIndex: number,
): DraftTask[] {
  let next = pruneRedundantUnscheduledPriorCycles(services, syncDraftTasks(services, tasks));

  for (const service of services) {
    for (const sub of service.subServices) {
      const qty = Math.max(Number(sub.quantity) || 0, 0);
      if (qty < 1) continue;
      const relocated = relocateUnscheduledPriorCycleTasks(next, sub.clientKey, qty, cycleIndex);
      next = relocated.tasks;

      const inCycle = next.filter(
        (task) =>
          task.subServiceKey === sub.clientKey && !task.isExtra && taskBillingCycleIndex(task) === cycleIndex,
      );
      let needed = qty - inCycle.length;
      if (needed <= 0) continue;
      const template =
        next.find((task) => task.subServiceKey === sub.clientKey && !task.isExtra) ?? null;
      if (!template) continue;
      while (needed > 0) {
        const inCycleAfter = next.filter(
          (task) =>
            task.subServiceKey === sub.clientKey
            && !task.isExtra
            && taskBillingCycleIndex(task) === cycleIndex,
        );
        const slot = inCycleAfter.length + 1;
        const label = itemLabel(sub);
        next.push({
          ...template,
          id: undefined,
          clientKey: `${sub.clientKey}-cyc${cycleIndex}-${slot}`,
          name: `${label} ${String(slot).padStart(2, "0")}`,
          billingCycleIndex: cycleIndex,
          scheduledDate: "",
          startTime: "",
          endTime: "",
          status: "PENDING",
          isExtra: false,
        });
        needed -= 1;
      }
    }
  }
  next = pruneRedundantUnscheduledPriorCycles(services, next);
  return renumberContractTaskNames(services, next);
}

export function applyWeeklyDatesToSubTasks(
  tasks: DraftTask[],
  subKey: string,
  dates: string[],
  sub?: DraftSubService,
  options?: {
    defaultTimes?: { start: string; end: string };
    replaceWeeklyDates?: boolean;
    billingCycleIndex?: number;
    cycleRange?: { start: string; end: string };
  },
): ApplyWeeklyDatesResult {
  const defaultTimes = options?.defaultTimes ?? parseWorkingHoursWindow("09:00-17:00");
  const replaceWeeklyDates = options?.replaceWeeklyDates !== false;
  const billingCycleIndex = options?.billingCycleIndex;
  const cycleRange = options?.cycleRange;

  const ordered = tasks
    .filter((task) => task.subServiceKey === subKey && !task.isExtra)
    .filter((task) =>
      billingCycleIndex === undefined ? true : taskBillingCycleIndex(task) === billingCycleIndex,
    )
    .sort((left, right) => slotIndex(left.clientKey) - slotIndex(right.clientKey));

  const dateByKey = new Map<string, string>();
  let assignedCount = 0;
  const subWeekly = sub?.scheduleMode === "weekly_recurring";

  if (subWeekly && replaceWeeklyDates) {
    ordered.forEach((task, index) => {
      const existing = normalizeScheduledDateIso(task.scheduledDate);
      if (
        cycleRange &&
        existing &&
        (existing < cycleRange.start || existing > cycleRange.end)
      ) {
        dateByKey.set(task.clientKey, existing);
        return;
      }
      if (isProjectTaskScheduleLocked(task) && existing) {
        dateByKey.set(task.clientKey, existing);
        return;
      }
      const slotDate = dates[index];
      if (!slotDate) return;
      if (existing !== slotDate) assignedCount += 1;
      dateByKey.set(task.clientKey, slotDate);
    });
  } else {
    const reservedDates = new Set<string>();
    for (const task of ordered) {
      const lockedDate = normalizeScheduledDateIso(task.scheduledDate);
      if (isProjectTaskScheduleLocked(task) && lockedDate) {
        dateByKey.set(task.clientKey, lockedDate);
        reservedDates.add(lockedDate);
      }
    }

    const openDates = dates.filter((date) => !reservedDates.has(date));
    let openIndex = 0;

    ordered.forEach((task) => {
      if (dateByKey.has(task.clientKey)) return;

      const existing = normalizeScheduledDateIso(task.scheduledDate);
      const hasDate = Boolean(existing);
      const isWeekly = subWeekly || task.scheduleMode === "weekly_recurring";

      if (hasDate && !replaceWeeklyDates) {
        dateByKey.set(task.clientKey, existing);
        return;
      }

      if (hasDate && !isWeekly) {
        dateByKey.set(task.clientKey, existing);
        return;
      }

      const slotDate = openDates[openIndex] ?? dates[openIndex];
      openIndex += 1;
      if (!slotDate) return;

      if (existing !== slotDate) assignedCount += 1;
      dateByKey.set(task.clientKey, slotDate);
    });
  }

  const unchanged = assignedCount === 0 && ordered.every((task) => hasScheduledDate(task));

  const nextTasks = tasks.map((task) => {
    if (task.subServiceKey !== subKey || task.isExtra) return task;
    const scheduledDate = dateByKey.get(task.clientKey);
    if (!scheduledDate) return task;
    const normalized = normalizeScheduledDateIso(scheduledDate);
    return enrichWeeklyTask(task, normalized, sub, defaultTimes);
  });

  return { tasks: nextTasks, assignedCount, unchanged };
}

export function formatDurationLabel(minutes?: number): string {
  const total = Math.max(0, Number(minutes) || 0);
  if (!total) return "—";
  const hours = Math.floor(total / 60);
  const mins = total % 60;
  if (hours && mins) return `${hours}h ${mins}m`;
  if (hours) return `${hours}h`;
  return `${mins}m`;
}

export function parseDurationInput(value: string): number {
  const trimmed = String(value || "").trim().toLowerCase();
  if (!trimmed) return DEFAULT_DURATION_MINUTES;
  const hoursMatch = /^(\d+(?:\.\d+)?)\s*h(?:ours?)?(?:\s+(\d+)\s*m(?:in(?:ute)?s?)?)?$/.exec(trimmed);
  if (hoursMatch) {
    const hours = Number(hoursMatch[1]);
    const mins = hoursMatch[2] ? Number(hoursMatch[2]) : 0;
    return Math.round(hours * 60 + mins);
  }
  const minutesOnly = /^(\d+)\s*m(?:in(?:ute)?s?)?$/.exec(trimmed);
  if (minutesOnly) return Number(minutesOnly[1]);
  const numeric = Number(trimmed);
  if (Number.isFinite(numeric) && numeric > 0) return Math.round(numeric);
  return DEFAULT_DURATION_MINUTES;
}

export function buildSubSchedulesPayload(services: DraftService[]): Record<string, SubScheduleConfig> {
  const payload: Record<string, SubScheduleConfig> = {};
  for (const service of services) {
    for (const sub of service.subServices) {
      payload[sub.clientKey] = {
        scheduleMode: sub.scheduleMode || "specific",
        durationMode: sub.durationMode || "time_slot",
        weeklyWeekdays: sub.weeklyWeekdays || [],
        weeklyWeekdayTimes: sub.weeklyWeekdayTimes || {},
        estimatedDurationMinutes: sub.estimatedDurationMinutes ?? DEFAULT_DURATION_MINUTES,
      };
    }
  }
  return payload;
}

export function formatIsoDate(date: Date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function parseIsoDate(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(normalizeCalendarIsoDate(value));
  if (!match) return null;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

export function workingDates(start: string, end: string, workingDays: number[]) {
  const days = new Set(resolveCompanyWorkingDays(workingDays));
  const dates: string[] = [];
  const cursor = parseIsoDate(start);
  const last = parseIsoDate(end) ?? cursor;
  if (!cursor || !last) return [];
  while (cursor.getTime() <= last.getTime() && dates.length < 400) {
    if (days.has(cursor.getDay())) dates.push(formatIsoDate(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
  return dates;
}

function slotIndex(clientKey: string) {
  const cycleSlot = /-cyc\d+-(\d+)$/.exec(clientKey);
  if (cycleSlot) return Number(cycleSlot[1]);
  const match = /-(\d+)$/.exec(clientKey);
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER;
}

export function contractTaskOrdinal(task: DraftTask, allTasks: DraftTask[]): number {
  const cycle = taskBillingCycleIndex(task);
  const peers = allTasks
    .filter(
      (entry) =>
        !entry.isExtra
        && entry.subServiceKey === task.subServiceKey
        && taskBillingCycleIndex(entry) === cycle,
    )
    .sort((left, right) => slotIndex(left.clientKey) - slotIndex(right.clientKey) || left.clientKey.localeCompare(right.clientKey));
  const idx = peers.findIndex((entry) => entry.clientKey === task.clientKey);
  return idx >= 0 ? idx + 1 : 1;
}

/** Each sub-service / billing-cycle group uses names … 01, 02, … (not cumulative across cycles). */
export function renumberContractTaskNames(services: DraftService[], tasks: DraftTask[]): DraftTask[] {
  if (!tasks.length) return tasks;
  return tasks.map((task) => {
    if (task.isExtra) return task;
    const sub = subForTask(services, task) ?? { name: task.subServiceName || "Item" } as DraftSubService;
    const label = itemLabel(sub);
    const ord = contractTaskOrdinal(task, tasks);
    const name = `${label} ${String(ord).padStart(2, "0")}`;
    return {
      ...task,
      name,
      description: sub.description?.trim() ? sub.description : name,
    };
  });
}

function belongsToSub(task: DraftTask, subKey: string) {
  return task.subServiceKey === subKey || task.clientKey.startsWith(`${subKey}-`);
}

function itemLabel(sub: DraftSubService) {
  return sub.name.trim() || "Item";
}

function itemNumber(task: DraftTask) {
  const fromCyc = /-cyc\d+-(\d+)$/.exec(task.clientKey);
  if (fromCyc) return String(fromCyc[1]).padStart(2, "0");
  const fromKey = /-(\d+)$/.exec(task.clientKey);
  if (fromKey) return String(fromKey[1]).padStart(2, "0");
  const fromName = /(\d+)\s*$/.exec(task.name);
  if (fromName) return fromName[1].padStart(2, "0");
  return "01";
}

function cycleIndexesInContractPool(pool: DraftTask[]) {
  const indexes = new Set<number>();
  for (const task of pool) {
    if (!task.isExtra) indexes.add(taskBillingCycleIndex(task));
  }
  if (!indexes.size) indexes.add(0);
  return [...indexes].sort((left, right) => left - right);
}

function makeSubCycleClientKey(subKey: string, cycleIndex: number, slot: number) {
  return cycleIndex > 0 ? `${subKey}-cyc${cycleIndex}-${slot}` : `${subKey}-${slot}`;
}

function countSubCycleContractTasks(next: DraftTask[], subKey: string, cycleIndex: number) {
  return next.filter(
    (task) =>
      task.subServiceKey === subKey
      && !task.isExtra
      && taskBillingCycleIndex(task) === cycleIndex,
  ).length;
}

function syncSubContractTasksForCycle(
  service: DraftService,
  sub: DraftSubService,
  label: string,
  qty: number,
  cycleIndex: number,
  cyclePool: DraftTask[],
  claimed: Set<string>,
  next: DraftTask[],
) {
  const kept =
    qty >= cyclePool.length
      ? cyclePool
      : [
          ...cyclePool.filter((task) => task.scheduledDate),
          ...cyclePool.filter((task) => !task.scheduledDate),
        ].slice(0, qty);

  kept.forEach((task) => claimed.add(task.clientKey));
  next.push(...kept.map((task) => reuseTask(service, sub, task, label)));

  const usedSlots = new Set(kept.map((task) => slotIndex(task.clientKey)));
  let slot = 1;
  while (countSubCycleContractTasks(next, sub.clientKey, cycleIndex) < qty) {
    while (usedSlots.has(slot)) slot += 1;
    usedSlots.add(slot);
    next.push({
      clientKey: makeSubCycleClientKey(sub.clientKey, cycleIndex, slot),
      name: `${label} ${String(slot).padStart(2, "0")}`,
      description: sub.description || label,
      serviceId: service.serviceId,
      serviceName: service.serviceName,
      subServiceName: label,
      subServiceKey: sub.clientKey,
      assigneeId: sub.assigneeId || "",
      scheduledDate: "",
      startTime: "",
      endTime: "",
      notes: "",
      priority: "medium",
      status: "PENDING",
      billingCycleIndex: cycleIndex,
      ...defaultSubScheduleFields(),
      scheduleMode: sub.scheduleMode || "specific",
      durationMode: sub.durationMode || "time_slot",
      estimatedDurationMinutes: sub.estimatedDurationMinutes ?? DEFAULT_DURATION_MINUTES,
    });
    slot += 1;
  }
}

function reuseTask(service: DraftService, sub: DraftSubService, prev: DraftTask, label: string): DraftTask {
  const scheduled = Boolean(prev.scheduledDate);
  const named = `${prev.isExtra ? "Extra " : ""}${label} ${itemNumber(prev)}`;
  const durationMode = effectiveDurationMode(prev, sub);
  return {
    ...prev,
    name: named,
    description: sub.description || prev.description || label,
    serviceId: service.serviceId,
    serviceName: service.serviceName,
    subServiceName: label,
    subServiceKey: sub.clientKey,
    assigneeId: sub.assigneeId || prev.assigneeId || "",
    scheduledDate: normalizeScheduledDateIso(prev.scheduledDate) || "",
    startTime: durationMode === "duration" ? "" : (prev.startTime || ""),
    endTime: durationMode === "duration" ? "" : (prev.endTime || ""),
    notes: prev.notes || "",
    priority: prev.priority || "medium",
    status: prev.status || "PENDING",
    scheduleMode: sub.scheduleMode || prev.scheduleMode || "specific",
    durationMode,
    estimatedDurationMinutes: sub.estimatedDurationMinutes ?? prev.estimatedDurationMinutes ?? DEFAULT_DURATION_MINUTES,
  };
}

/** Keep tasks that already have a date when quantity or the default employee changes. New units stay unscheduled. */
export function syncDraftTasks(services: DraftService[], existing: DraftTask[]): DraftTask[] {
  const claimed = new Set<string>();
  const next: DraftTask[] = [];

  for (const service of services) {
    for (const sub of service.subServices) {
      const qty = Number(sub.quantity);
      const label = itemLabel(sub);
      const pool = existing
        .filter((task) => !claimed.has(task.clientKey) && belongsToSub(task, sub.clientKey))
        .sort((left, right) => slotIndex(left.clientKey) - slotIndex(right.clientKey) || left.clientKey.localeCompare(right.clientKey));
      const extras = pool.filter((task) => task.isExtra);
      extras.forEach((task) => claimed.add(task.clientKey));
      const contractPool = pool.filter((task) => !task.isExtra);

      if (!Number.isFinite(qty) || qty < 1) {
        contractPool.forEach((task) => claimed.add(task.clientKey));
        next.push(...contractPool.map((task) => reuseTask(service, sub, task, label)), ...extras);
        continue;
      }

      for (const cycleIndex of cycleIndexesInContractPool(contractPool)) {
        const cyclePool = contractPool.filter(
          (task) => taskBillingCycleIndex(task) === cycleIndex,
        );
        syncSubContractTasksForCycle(
          service,
          sub,
          label,
          qty,
          cycleIndex,
          cyclePool,
          claimed,
          next,
        );
      }
      next.push(...extras);
    }
  }

  return pruneRedundantUnscheduledPriorCycles(services, renumberContractTaskNames(services, next));
}

export function tasksMatch(left: DraftTask[], right: DraftTask[]) {
  if (left.length !== right.length) return false;
  return left.every((task, index) => {
    const other = right[index];
    return (
      task.id === other.id &&
      task.clientKey === other.clientKey &&
      task.name === other.name &&
      task.description === other.description &&
      task.serviceName === other.serviceName &&
      task.assigneeId === other.assigneeId &&
      task.scheduledDate === other.scheduledDate &&
      task.startTime === other.startTime &&
      task.endTime === other.endTime &&
      task.notes === other.notes &&
      task.durationMode === other.durationMode &&
      task.scheduleMode === other.scheduleMode &&
      task.estimatedDurationMinutes === other.estimatedDurationMinutes
    );
  });
}

export function distributeDraftTasks(
  tasks: DraftTask[],
  start: string,
  end: string,
  workingDays: number[],
  onlyUnscheduled: boolean,
  defaultHours?: { start: string; end: string },
) {
  const dates = workingDates(start, end, workingDays);
  if (!dates.length) return tasks;
  let cursor = 0;
  return tasks.map((task) => {
    if (onlyUnscheduled && task.scheduledDate) return task;
    const date = dates[cursor % dates.length];
    cursor += 1;
    return {
      ...task,
      scheduledDate: date,
      startTime: task.startTime || defaultHours?.start || "",
      endTime: task.endTime || defaultHours?.end || "",
    };
  });
}

export function generateDraftTasks(
  services: DraftService[],
  start: string,
  end: string,
  workingDays: number[],
): DraftTask[] {
  const dates = workingDates(start, end, workingDays);
  const tasks: DraftTask[] = [];
  let cursor = 0;
  for (const service of services) {
    for (const sub of service.subServices) {
      const qty = Math.max(0, Number(sub.quantity) || 0);
      for (let i = 1; i <= qty; i += 1) {
        const date = dates.length ? dates[cursor % dates.length] : "";
        cursor += 1;
        tasks.push({
          clientKey: `${sub.clientKey}-${i}`,
          name: `${itemLabel(sub)} ${String(i).padStart(2, "0")}`,
          description: sub.description || sub.name,
          serviceId: service.serviceId,
          serviceName: service.serviceName,
          subServiceName: sub.name,
          subServiceKey: sub.clientKey,
          assigneeId: sub.assigneeId,
          scheduledDate: date,
          startTime: "",
          endTime: "",
          notes: "",
          priority: "medium",
          status: "PENDING",
        });
      }
    }
  }
  return tasks;
}

export function projectTaskStatus(task: { status?: string; features?: Record<string, unknown> | null }) {
  const stored = String(task.features?.projectStatus || "").toUpperCase();
  const base = String(task.status || "").toLowerCase();
  if (base === "completed" || stored === "COMPLETED") return "COMPLETED";
  if (base === "overdue" || stored === "OVERDUE") return "OVERDUE";
  if (stored === "CANCELLED" || stored === "REJECTED" || stored === "UNDER_REVIEW") return stored;
  if (base === "in_progress" || stored === "IN_PROGRESS") return "IN_PROGRESS";
  return "PENDING";
}

type CountableTask = {
  status?: string;
  progress?: number | null;
  features?: Record<string, unknown> | null;
};

/** Live schedule window first, then the stored status. One task has one current status. */
export function currentProjectTaskStatus(task: CountableTask, now: number | Date = Date.now()) {
  const evaluation = evaluateScheduledTask(task, now);
  if (evaluation.scheduled && evaluation.status) {
    if (evaluation.status === "on_hold") return "ON_HOLD";
    if (evaluation.status === "completed") return "COMPLETED";
    if (evaluation.status === "overdue") return "OVERDUE";
    if (evaluation.status === "in_progress") return "IN_PROGRESS";
    return "PENDING";
  }
  const stored = projectTaskStatus(task);
  if (stored === "UNDER_REVIEW") return "IN_PROGRESS";
  return stored;
}

export type ProjectTaskSummary = {
  total: number;
  pending: number;
  inProgress: number;
  completed: number;
  overdue: number;
  active: number;
  percent: number;
};

function cycleDay(value?: string | null) {
  if (!value) return "";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return String(value).slice(0, 10);
  return zonedNowParts(parsed).date;
}

export function currentProjectCycleId(
  cycles: Array<{ id: string; startDate?: string | null; endDate?: string | null }> | undefined,
  now: number | Date = Date.now(),
) {
  if (!cycles?.length) return "";
  const today = zonedNowParts(now).date;
  const open = cycles.find((cycle) => {
    const start = cycleDay(cycle.startDate);
    const end = cycleDay(cycle.endDate);
    return Boolean(start && end && start <= today && today <= end);
  });
  if (open) return open.id;
  return [...cycles].sort((left, right) => cycleDay(right.endDate).localeCompare(cycleDay(left.endDate)))[0]?.id ?? "";
}

export function tasksForProjectCycle<T extends { features?: Record<string, unknown> | null }>(
  tasks: T[],
  cycleId: string,
  includeUnscoped = false,
) {
  if (!cycleId) return tasks;
  return tasks.filter((task) => {
    const id = String(task.features?.cycleId || "");
    if (!id) return includeUnscoped;
    return id === cycleId;
  });
}

export function summarizeProjectTasks(tasks: CountableTask[], now: number | Date = Date.now()): ProjectTaskSummary {
  const summary: ProjectTaskSummary = {
    total: 0,
    pending: 0,
    inProgress: 0,
    completed: 0,
    overdue: 0,
    active: 0,
    percent: 0,
  };
  let progressTotal = 0;
  for (const task of tasks) {
    const status = currentProjectTaskStatus(task, now);
    if (status === "CANCELLED" || status === "REJECTED") continue;
    summary.total += 1;
    if (status === "COMPLETED") summary.completed += 1;
    else if (status === "OVERDUE") summary.overdue += 1;
    else if (status === "IN_PROGRESS" || status === "ON_HOLD") summary.inProgress += 1;
    else summary.pending += 1;
    const raw = Number(task.progress);
    const value = Number.isFinite(raw)
      ? Math.min(100, Math.max(0, raw))
      : status === "COMPLETED" ? 100 : 0;
    progressTotal += value;
  }
  summary.active = summary.total;
  summary.percent = summary.total ? Math.round(progressTotal / summary.total) : 0;
  return summary;
}

export function taskProgress(tasks: CountableTask[], now: number | Date = Date.now()) {
  return summarizeProjectTasks(tasks, now);
}

export function normalizeScheduleClock(value: string | null | undefined) {
  const match = /^(\d{1,2}):(\d{2})/.exec(String(value ?? "").trim());
  if (!match) return "";
  const hours = Math.min(23, Math.max(0, Number(match[1])));
  const minutes = Math.min(59, Math.max(0, Number(match[2])));
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

export function scheduleClockMinutes(value: string | null | undefined): number | null {
  const normalized = normalizeScheduleClock(value);
  if (!/^\d{2}:\d{2}$/.test(normalized)) return null;
  const [hours, minutes] = normalized.split(":").map(Number);
  return hours * 60 + minutes;
}

export type ScheduleOverlapTask = {
  clientKey?: string;
  id?: string;
  assigneeId?: string;
  scheduledDate?: string;
  startTime?: string;
  endTime?: string;
  name?: string;
  durationMode?: SubDurationMode;
};

/** True when intervals overlap: startA < endB AND endA > startB (touching ends do not overlap). */
export function projectTaskScheduleIntervalsOverlap(
  left: ScheduleOverlapTask,
  right: ScheduleOverlapTask,
): boolean {
  if (left.durationMode === "duration" || right.durationMode === "duration") return false;
  if (!left.assigneeId || left.assigneeId !== right.assigneeId) return false;

  const leftDate = String(left.scheduledDate || "").slice(0, 10);
  const rightDate = String(right.scheduledDate || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(leftDate) || leftDate !== rightDate) return false;

  if (left.clientKey && right.clientKey && left.clientKey === right.clientKey) return false;
  if (left.id && right.id && String(left.id) === String(right.id)) return false;

  const startA = scheduleClockMinutes(left.startTime);
  const endA = scheduleClockMinutes(left.endTime);
  const startB = scheduleClockMinutes(right.startTime);
  const endB = scheduleClockMinutes(right.endTime);
  if (startA == null || endA == null || startB == null || endB == null) return false;
  if (endA <= startA || endB <= startB) return false;

  return startA < endB && endA > startB;
}

export function findOverlappingProjectTasks(
  task: ScheduleOverlapTask,
  tasks: ScheduleOverlapTask[],
): ScheduleOverlapTask[] {
  return tasks.filter((other) => projectTaskScheduleIntervalsOverlap(task, other));
}

export function projectTaskOverlapWarning(task: ScheduleOverlapTask, tasks: ScheduleOverlapTask[]) {
  const overlaps = findOverlappingProjectTasks(task, tasks);
  if (!overlaps.length) return "";
  const first = overlaps[0];
  const label = String(first.name || "another task").trim();
  const start = normalizeScheduleClock(first.startTime);
  const end = normalizeScheduleClock(first.endTime);
  const range = start && end ? ` (${start}–${end})` : "";
  return `Overlaps with "${label}"${range}`;
}
