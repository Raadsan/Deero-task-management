import { Task } from "@/lib/types";

export type BoardView = "company" | "own" | "timeline" | "table";

export const BOARD_ONLY_FEATURE_NAME = "__board_only__";

export function isBoardOnlyTask(task: Task): boolean {
  return Array.isArray(task.features) && task.features.some((feature) => feature?.name === BOARD_ONLY_FEATURE_NAME);
}

export function isOwnTask(task: Task): boolean {
  return Boolean(task.isPersonal);
}

export function isCompanyTask(task: Task): boolean {
  return !task.isPersonal;
}

export function normalizeMyTasksList(input: unknown): Task[] {
  if (Array.isArray(input)) return input as Task[];
  if (
    input &&
    typeof input === "object" &&
    "data" in input &&
    Array.isArray((input as { data: unknown }).data)
  ) {
    return (input as { data: Task[] }).data;
  }
  return [];
}

function filterBoardTasksBase(
  tasks: unknown,
  view: BoardView,
  search: string,
): Task[] {
  let list = normalizeMyTasksList(tasks);

  if (view === "company") {
    list = list.filter(isCompanyTask);
  } else if (view === "own" || view === "table") {
    list = list.filter(isOwnTask);
  }

  const query = search.trim().toLowerCase();
  if (query) {
    list = list.filter((task) => {
      const title = (task.serviceInformation || task.description || "").toLowerCase();
      const id = String(task.id ?? "").toLowerCase();
      return title.includes(query) || id.includes(query);
    });
  }

  return list;
}

/** Kanban columns — lane is the status; do not hide tasks when status changes on drag */
export function filterBoardTasksForLanes(
  tasks: unknown,
  view: BoardView,
  search: string,
): Task[] {
  return filterBoardTasksBase(tasks, view, search);
}

export function filterBoardTasks(
  tasks: unknown,
  view: BoardView,
  search: string,
  statusFilter: string,
  resolveStatus: (task: Task) => string,
): Task[] {
  let list = filterBoardTasksBase(tasks, view, search);

  if (statusFilter !== "all") {
    list = list.filter(
      (task) => resolveStatus(task).toLowerCase() === statusFilter.toLowerCase(),
    );
  }

  return list;
}

export function taskOnDate(task: Task, date: Date): boolean {
  const features = task.features && typeof task.features === "object" && !Array.isArray(task.features)
    ? (task.features as { scheduledDate?: string; projectTask?: boolean })
    : null;
  const scheduled = String(features?.scheduledDate || "").slice(0, 10);
  const scheduledDate = /^(\d{4})-(\d{2})-(\d{2})$/.exec(scheduled);
  const value = scheduledDate
    ? new Date(Number(scheduledDate[1]), Number(scheduledDate[2]) - 1, Number(scheduledDate[3]))
    : features?.projectTask && task.startDate
      ? new Date(task.startDate)
      : task.deadline || (task as Task & { createdAt?: string | Date }).createdAt;
  if (!value) return false;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return false;
  return (
    d.getFullYear() === date.getFullYear() &&
    d.getMonth() === date.getMonth() &&
    d.getDate() === date.getDate()
  );
}

export function taskTitle(task: Task) {
  return task.serviceInformation || task.description || "Untitled task";
}

export type MyTaskTypeFilter = "all" | "project" | "standalone";

export const MY_TASK_TYPE_FILTER_OPTIONS: { value: MyTaskTypeFilter; label: string }[] = [
  { value: "all", label: "All Types" },
  { value: "project", label: "Project Task" },
  { value: "standalone", label: "Standalone Task" },
];

export function resolveMyTaskType(task: Task): "project" | "standalone" {
  const features =
    task.features && typeof task.features === "object" && !Array.isArray(task.features)
      ? (task.features as { projectTask?: boolean })
      : null;
  if (
    task.projectId ||
    features?.projectTask ||
    (task as Task & { taskType?: string }).taskType === "project"
  ) {
    return "project";
  }
  return "standalone";
}

export function matchesMyTaskTypeFilter(task: Task, filter: MyTaskTypeFilter): boolean {
  if (filter === "all") return true;
  return resolveMyTaskType(task) === filter;
}

export const MY_TASK_CLIENT_INTERNAL = "__internal__";

export type MyTaskClientFilter = "all" | string;

function isProjectAssignedTask(task: Task) {
  return Boolean(task.projectId ?? task.project?.id);
}

/** Match admin Tasks management: project tasks use the project owner, not a stray clientTask row. */
export function resolveMyTaskClientId(task: Task): string {
  if (isProjectAssignedTask(task)) {
    const projectClientId = String(
      task.project?.clientId ?? task.project?.client?.id ?? "",
    ).trim();
    if (projectClientId) return projectClientId;
  }

  const institutionId = String(task.institutions?.[0]?.id ?? "").trim();
  if (institutionId) return institutionId;

  const projectClientId = String(
    task.project?.clientId ?? task.project?.client?.id ?? "",
  ).trim();
  if (projectClientId) return projectClientId;

  return MY_TASK_CLIENT_INTERNAL;
}

export function resolveMyTaskClientLabel(task: Task): string {
  if (isProjectAssignedTask(task)) {
    const projectClient = String(task.project?.client?.institution ?? "").trim();
    if (projectClient) return projectClient;
  }

  const institution = String(task.institutions?.[0]?.institution ?? "").trim();
  if (institution) return institution;

  const projectClient = String(task.project?.client?.institution ?? "").trim();
  if (projectClient) return projectClient;

  return "Internal";
}

export function collectMyTaskClientFilterOptions(
  tasks: Task[],
): { value: string; label: string }[] {
  const labelsById = new Map<string, string>();

  for (const task of tasks) {
    const id = resolveMyTaskClientId(task);
    const label = resolveMyTaskClientLabel(task);
    const existing = labelsById.get(id);
    if (!existing || (existing === "Internal" && label !== "Internal")) {
      labelsById.set(id, label);
    }
  }

  const options: { value: string; label: string }[] = [
    { value: "all", label: "All Clients" },
  ];

  const clientEntries = [...labelsById.entries()]
    .filter(([id]) => id !== MY_TASK_CLIENT_INTERNAL)
    .sort((a, b) => a[1].localeCompare(b[1], undefined, { sensitivity: "base" }));

  for (const [value, label] of clientEntries) {
    options.push({ value, label });
  }

  if (labelsById.has(MY_TASK_CLIENT_INTERNAL)) {
    options.push({ value: MY_TASK_CLIENT_INTERNAL, label: "Internal" });
  }

  return options;
}

export function matchesMyTaskClientFilter(task: Task, filter: MyTaskClientFilter): boolean {
  if (filter === "all") return true;
  return resolveMyTaskClientId(task) === filter;
}

function isoDayFromTaskDate(value: unknown): string {
  if (!value) return "";
  const d = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(d.getTime())) return "";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Scheduled span used for list date filters (ISO yyyy-mm-dd). */
export function taskScheduleDateSpan(task: Task): { start: string; end: string } | null {
  const features =
    task.features && typeof task.features === "object" && !Array.isArray(task.features)
      ? (task.features as Record<string, unknown>)
      : null;

  let start = String(features?.scheduledDate || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) {
    start = isoDayFromTaskDate(task.startDate);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) {
    start = isoDayFromTaskDate(task.deadline);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return null;

  let end = String(features?.expectedEndDate || features?.endDate || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(end)) {
    end = isoDayFromTaskDate(task.deadline);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(end)) {
    end = start;
  }
  if (end < start) end = start;

  return { start, end };
}

/** First scheduled calendar day for excuses / today filters (features date, else start/deadline). */
export function taskPrimaryScheduledDateIso(task: Task): string {
  return taskScheduleDateSpan(task)?.start ?? "";
}

/** True when task schedule overlaps the inclusive filter range (either boundary may be empty). */
export function matchesMyTaskScheduleDateRange(
  task: Task,
  filterStart: string,
  filterEnd: string,
): boolean {
  const from = String(filterStart || "").slice(0, 10);
  const to = String(filterEnd || "").slice(0, 10);
  if (!from && !to) return true;

  const span = taskScheduleDateSpan(task);
  if (!span) return false;

  const rangeStart = /^\d{4}-\d{2}-\d{2}$/.test(from) ? from : to;
  const rangeEnd = /^\d{4}-\d{2}-\d{2}$/.test(to) ? to : from;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(rangeStart) || !/^\d{4}-\d{2}-\d{2}$/.test(rangeEnd)) {
    return true;
  }

  const effectiveFrom = rangeStart <= rangeEnd ? rangeStart : rangeEnd;
  const effectiveTo = rangeStart <= rangeEnd ? rangeEnd : rangeStart;
  return span.start <= effectiveTo && span.end >= effectiveFrom;
}
