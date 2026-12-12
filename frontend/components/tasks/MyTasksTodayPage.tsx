"use client";

import ManagementPageShell from "@/components/Shared/ManagementPageShell";
import ProcessTaskConfirmModal from "@/components/tasks/ProcessTaskConfirmModal";
import TaskViewModal from "@/components/tasks/TaskViewModal";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { editTask, startTask, submitTaskForReview } from "@/lib/apis/taskApi";
import {
  collectMyTaskClientFilterOptions,
  isBoardOnlyTask,
  matchesMyTaskClientFilter,
  matchesMyTaskScheduleDateRange,
  matchesMyTaskTypeFilter,
  MY_TASK_TYPE_FILTER_OPTIONS,
  normalizeMyTasksList,
  resolveMyTaskClientLabel,
  type MyTaskClientFilter,
  type MyTaskTypeFilter,
} from "@/lib/my-task-filters";
import { fetchMyCompanyTasks } from "@/lib/apis/myTasksApi";
import { SWR_CACH_KEYS } from "@/lib/constants";
import { TASK_STATUS_FILTER_OPTIONS } from "@/lib/task-status";
import {
  actionBtnView,
  dashboardCardClass,
  dashboardLabelClass,
  dashboardPaginationClass,
  dashboardStatusBadgeClass,
  dashboardTableBodyRowClass,
  dashboardTableCellClass,
  dashboardTableHeadClass,
  dashboardTableHeaderClass,
  dashboardTableHeadRowClass,
  dashboardTableIdClass,
  dashboardTableWrapClass,
  dashboardTextPrimary,
  dashboardTextSecondary,
  formatStatusLabel,
  getTaskStatusBadgeClass,
} from "@/lib/dashboard-ui";
import { Task } from "@/lib/types";
import { authClient } from "@/lib/auth-client";
import { evaluateScheduledTask } from "@/lib/scheduled-task-window";
import { isEmployeeOverdueViewOnly } from "@/lib/task-overdue-employee";
import { useNow } from "@/lib/use-now";
import { cn, formatScheduledTask, formatTaskDeadline, resolveTaskDisplayStatus } from "@/lib/utils";
import { CalendarDays, Eye, Gauge, Play, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import toast from "react-hot-toast";
import useSWR, { useSWRConfig } from "swr";
import { useLiveTimer } from "@/hooks/useLiveTimer";

const compactSelectClass =
  "h-9 cursor-pointer rounded-md border border-zinc-200 bg-white px-2 text-sm text-zinc-600 outline-none focus:border-primary";

const compactInputClass =
  "h-9 w-full rounded-md border border-zinc-200 bg-zinc-50 pl-9 pr-3 text-sm text-zinc-600 outline-none focus:border-primary focus:ring-1 focus:ring-primary/10";

function isToday(value?: string | Date) {
  if (!value) return false;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return false;
  const now = new Date();
  return (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  );
}

function taskDeadlineDate(task: Task) {
  const base =
    task.status === "completed" && task.completedAt
      ? new Date(task.completedAt)
      : new Date(task.deadline);
  const extra =
    task.status === "completed" ? 0 : Number(task.extraTimeMinutes ?? 0);
  const date = new Date(base.getTime() + Math.max(0, extra) * 60000);
  return Number.isNaN(date.getTime())
    ? "No due date"
    : date.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
      });
}

export default function MyTasksTodayPage() {
  // Live timer tick every 1 second keeps countdown and overdue timers live
  useLiveTimer(1000);
  const session = authClient.useSession();
  const actor = {
    id: session.data?.user?.id,
    role: (session.data?.user as { role?: string } | undefined)?.role,
    name: session.data?.user?.name,
  };

  const { data: tasksRaw, isLoading, mutate: mutateTodayTasks } = useSWR(
    SWR_CACH_KEYS.myTasksToday.key,
    fetchMyCompanyTasks,
    {
      fallbackData: [],
      revalidateOnMount: true,
      revalidateOnFocus: true,
      revalidateOnReconnect: true,
      refreshInterval: 2500,
      dedupingInterval: 1000,
    },
  );
  const { mutate } = useSWRConfig();

  useEffect(() => {
    function onTaskUpdated() {
      void mutateTodayTasks();
    }
    window.addEventListener("task-updated", onTaskUpdated);
    const storageHandler = (e: StorageEvent) => {
      if (e.key === "deero-task-updated") void mutateTodayTasks();
    };
    window.addEventListener("storage", storageHandler);
    return () => {
      window.removeEventListener("task-updated", onTaskUpdated);
      window.removeEventListener("storage", storageHandler);
    };
  }, [mutateTodayTasks]);

  const [mounted, setMounted] = useState(false);
  const now = useNow();
  const allTasks = normalizeMyTasksList(tasksRaw).filter(
    (task) => !isBoardOnlyTask(task),
  );

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [taskTypeFilter, setTaskTypeFilter] = useState<MyTaskTypeFilter>("all");
  const [clientFilter, setClientFilter] = useState<MyTaskClientFilter>("all");
  const [scheduleDateFrom, setScheduleDateFrom] = useState("");
  const [scheduleDateTo, setScheduleDateTo] = useState("");
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [processTarget, setProcessTarget] = useState<Task | null>(null);
  const [viewOpen, setViewOpen] = useState(false);
  const [selectedTask, setSelectedTask] = useState<Task | null>(null);
  const [updatingTaskId, setUpdatingTaskId] = useState<string | null>(null);

  const todayTasks = useMemo(() => {
    return allTasks.filter((task) => {
      const features = task.features && typeof task.features === "object" && !Array.isArray(task.features)
        ? (task.features as { projectTask?: boolean; scheduledDate?: string })
        : null;
      if (features?.projectTask || features?.scheduledDate) {
        const scheduled = String(features.scheduledDate || "").slice(0, 10);
        if (/^\d{4}-\d{2}-\d{2}$/.test(scheduled)) {
          const [year, month, day] = scheduled.split("-").map(Number);
          const now = new Date();
          return year === now.getFullYear() && month - 1 === now.getMonth() && day === now.getDate();
        }
        return isToday(task.startDate ?? undefined);
      }
      return (
        isToday(task.startDate ?? undefined) ||
        isToday(task.deadline) ||
        isToday((task as Task & { createdAt?: string | Date }).createdAt)
      );
    });
  }, [allTasks]);

  const listForFilters = useMemo(() => {
    if (scheduleDateFrom || scheduleDateTo) return allTasks;
    return todayTasks;
  }, [allTasks, todayTasks, scheduleDateFrom, scheduleDateTo]);

  const clientFilterOptions = useMemo(
    () => collectMyTaskClientFilterOptions(listForFilters),
    [listForFilters],
  );

  const filteredTasks = useMemo(() => {
    return listForFilters.filter((task) => {
      const query = search.toLowerCase();
      const clientName = resolveMyTaskClientLabel(task).toLowerCase();
      const serviceInfo = (
        task.serviceInformation ??
        task.institutions?.[0]?.institution ??
        ""
      ).toLowerCase();
      const description = task.description?.toLowerCase() ?? "";
      const taskId = String(task.id ?? "").toLowerCase();

      const matchesSearch =
        !query ||
        serviceInfo.includes(query) ||
        description.includes(query) ||
        taskId.includes(query) ||
        clientName.includes(query);

      const displayStatus = resolveTaskDisplayStatus(task, undefined, now);
      const matchesStatus =
        statusFilter === "all" ||
        displayStatus.toLowerCase() === statusFilter.toLowerCase();

      const matchesTaskType = matchesMyTaskTypeFilter(task, taskTypeFilter);
      const matchesClient = matchesMyTaskClientFilter(task, clientFilter);
      const matchesScheduleDates = matchesMyTaskScheduleDateRange(
        task,
        scheduleDateFrom,
        scheduleDateTo,
      );

      return (
        matchesSearch
        && matchesStatus
        && matchesTaskType
        && matchesClient
        && matchesScheduleDates
      );
    });
  }, [listForFilters, search, statusFilter, taskTypeFilter, clientFilter, scheduleDateFrom, scheduleDateTo, now]);

  const totalPages = Math.ceil(filteredTasks.length / pageSize) || 1;
  const paginatedTasks = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredTasks.slice(start, start + pageSize);
  }, [filteredTasks, currentPage, pageSize]);

  const showLoading = !mounted || isLoading;

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    setCurrentPage(1);
  }, [search, pageSize, statusFilter, taskTypeFilter, clientFilter, scheduleDateFrom, scheduleDateTo]);

  useEffect(() => {
    if (clientFilter === "all") return;
    if (clientFilterOptions.some((option) => option.value === clientFilter)) return;
    setClientFilter("all");
  }, [clientFilter, clientFilterOptions]);

  function openProcessDialog(task: Task) {
    setProcessTarget(task);
  }

  async function confirmStartTask(task: Task) {
    setUpdatingTaskId(String(task.id));
    try {
      const result = await startTask(String(task.id));
      if (!result.success) {
        toast.error(result.errors?.message || "Could not start task");
        return;
      }
      toast.success("Task started");
      await mutateTodayTasks();
      await mutate(SWR_CACH_KEYS.myTasks.key);
      await mutate(SWR_CACH_KEYS.myTasksList.key);
      await mutate(SWR_CACH_KEYS.myTasksBoard.key);
    } finally {
      setUpdatingTaskId(null);
    }
  }

  async function confirmProcessTask(nextProgress: number, notes?: string) {
    if (!processTarget) return;
    const progress = Math.min(100, Math.max(0, Number(nextProgress)));
    const isCompleted = progress >= 100;
    const noteText = notes?.trim() || "";

    setUpdatingTaskId(String(processTarget.id));
    try {
      const result = isCompleted
        ? await submitTaskForReview(String(processTarget.id), {
            progress: 100,
            notes: noteText || undefined,
          })
        : await editTask({
            taskId: processTarget.id,
            progress,
            notes: noteText || undefined,
          });
      if (result.success) {
        toast.success(
          isCompleted
            ? "Task submitted for review"
            : noteText
              ? "Message sent successfully"
              : "Progress saved",
        );
        await mutate(SWR_CACH_KEYS.myTasks.key);
        await mutate(SWR_CACH_KEYS.myTasksList.key);
        await mutate(SWR_CACH_KEYS.myTasksToday.key);
        await mutate(SWR_CACH_KEYS.myTasksBoard.key);
        await mutate(SWR_CACH_KEYS.tasks.key);
        await mutate(
          (key) =>
            (typeof key === "string" &&
              (key.includes("dashboard") || key.includes("task"))) ||
            (Array.isArray(key) &&
              (String(key[0]).includes("dashboard") ||
                String(key[0]).includes("task"))),
          undefined,
          { revalidate: true },
        );
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("task-updated"));
          localStorage.setItem("deero-task-updated", String(Date.now()));
        }
        setProcessTarget(null);
      } else {
        toast.error(result.errors?.message ?? "Failed to update task");
      }
    } finally {
      setUpdatingTaskId(null);
    }
  }

  return (
    <ManagementPageShell
      title="Today tasks"
      subtitle="Track and manage all tasks scheduled for today."
    >
      <div className={dashboardCardClass}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-zinc-50 px-4 sm:px-6 py-3">
          <div className={cn("flex items-center gap-2", dashboardLabelClass)}>
            <span>Show</span>
            <select
              value={pageSize}
              onChange={(e) => setPageSize(Number(e.target.value))}
              className={cn("w-16", compactSelectClass)}
            >
              <option value={10}>10</option>
              <option value={25}>25</option>
              <option value={50}>50</option>
              <option value={100}>100</option>
            </select>
          </div>

          <div className={cn("flex items-center gap-2", dashboardLabelClass)}>
            <span>Status</span>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className={cn("w-32 px-2", compactSelectClass)}
            >
              {TASK_STATUS_FILTER_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label === "All" ? "All Status" : option.label}
                </option>
              ))}
            </select>
          </div>

          <div className={cn("flex items-center gap-2", dashboardLabelClass)}>
            <span>Task type</span>
            <select
              aria-label="Task type filter"
              value={taskTypeFilter}
              onChange={(e) => setTaskTypeFilter(e.target.value as MyTaskTypeFilter)}
              className={cn("w-36 px-2", compactSelectClass)}
            >
              {MY_TASK_TYPE_FILTER_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>

          <div className={cn("flex items-center gap-2", dashboardLabelClass)}>
            <span>Client</span>
            <select
              aria-label="Client filter"
              value={clientFilter}
              onChange={(e) => setClientFilter(e.target.value)}
              className={cn("max-w-[11rem] min-w-[8rem] px-2", compactSelectClass)}
            >
              {clientFilterOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>

          <div className={cn("flex items-center gap-2", dashboardLabelClass)}>
            <span>From</span>
            <input
              type="date"
              aria-label="Schedule from date"
              value={scheduleDateFrom}
              onChange={(e) => setScheduleDateFrom(e.target.value)}
              className={cn("w-[9.5rem]", compactSelectClass)}
            />
          </div>

          <div className={cn("flex items-center gap-2", dashboardLabelClass)}>
            <span>To</span>
            <input
              type="date"
              aria-label="Schedule to date"
              value={scheduleDateTo}
              min={scheduleDateFrom || undefined}
              onChange={(e) => setScheduleDateTo(e.target.value)}
              className={cn("w-[9.5rem]", compactSelectClass)}
            />
          </div>

          <div className="min-w-4 flex-1" />

          <div className="group relative w-full sm:w-52">
            <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-zinc-400" />
            <input
              type="text"
              placeholder="Search tasks..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className={compactInputClass}
            />
          </div>
        </div>

        <div className={dashboardTableWrapClass}>
          <Table className="w-full min-w-[900px] table-fixed [&_th]:px-3.5 [&_td]:px-3.5">
            <colgroup>
              <col className="w-[80px]" />
              <col className="w-[280px]" />
              <col className="w-[155px]" />
              <col className="w-[185px]" />
              <col className="w-[115px]" />
              <col className="w-[85px]" />
            </colgroup>
              <TableHeader className={dashboardTableHeaderClass}>
                <TableRow className={dashboardTableHeadRowClass}>
                  <TableHead
                    className={cn(dashboardTableHeadClass, "text-left")}
                  >
                    No
                  </TableHead>
                  <TableHead
                    className={cn(dashboardTableHeadClass, "text-left")}
                  >
                    Task
                  </TableHead>
                  <TableHead
                    className={cn(dashboardTableHeadClass, "text-left")}
                  >
                    Progress
                  </TableHead>
                  <TableHead
                    className={cn(dashboardTableHeadClass, "text-left")}
                  >
                    Schedule
                  </TableHead>
                  <TableHead
                    className={cn(dashboardTableHeadClass, "text-right")}
                  >
                    Status
                  </TableHead>
                  <TableHead
                    className={cn(dashboardTableHeadClass, "text-right")}
                  >
                    Action
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {showLoading ? (
                  [...Array(5)].map((_, i) => (
                    <TableRow key={i} className="h-14 animate-pulse">
                      {[...Array(6)].map((__, j) => (
                        <TableCell key={j} className="px-6 py-4">
                          <div className="h-4 w-full rounded bg-zinc-100" />
                        </TableCell>
                      ))}
                    </TableRow>
                  ))
                ) : paginatedTasks.length === 0 ? (
                  <TableRow>
                    <TableCell
                      colSpan={6}
                      className="text-muted-foreground px-6 py-10 text-center"
                    >
                      No tasks for today
                    </TableCell>
                  </TableRow>
                ) : (
                  paginatedTasks.map((task) => {
                    const displayStatus = resolveTaskDisplayStatus(task, undefined, now);
                    const progressGate = evaluateScheduledTask(task, now);
                    const overdueViewOnly = isEmployeeOverdueViewOnly(task, actor, now);
                    const busy = updatingTaskId === String(task.id);

                    return (
                      <TableRow
                        key={task.id}
                        className={dashboardTableBodyRowClass}
                      >
                        <TableCell className={dashboardTableCellClass}>
                          <span className={dashboardTableIdClass}>
                            {String(task.id).slice(0, 8)}
                          </span>
                        </TableCell>
                        <TableCell className={dashboardTableCellClass}>
                          <div className="flex min-w-0 flex-col gap-0.5">
                            <span
                              className={cn(dashboardTextSecondary, "line-clamp-2 leading-snug")}
                              title={task.serviceInformation || task.description || "N/A"}
                            >
                              {task.serviceInformation || task.description || "N/A"}
                            </span>
                            <small
                              className="truncate text-[11px] text-zinc-400"
                              title={resolveMyTaskClientLabel(task)}
                            >
                              Client: {resolveMyTaskClientLabel(task)}
                            </small>
                          </div>
                        </TableCell>
                        <TableCell className={dashboardTableCellClass}>
                          <div className="flex items-center gap-2">
                            <span className="w-9 shrink-0 text-xs font-semibold tabular-nums text-zinc-700">
                              {task.progress ?? 0}%
                            </span>
                            <div className="h-2 flex-1 overflow-hidden rounded-full bg-zinc-100">
                              <div
                                className="h-full rounded-full bg-primary transition-all duration-300"
                                style={{
                                  width: Math.min(100, Math.max(0, Number(task.progress ?? 0))) + "%",
                                }}
                              />
                            </div>
                          </div>
                        </TableCell>
                        <TableCell className={dashboardTableCellClass}>
                          <div className="flex items-center gap-2">
                            <CalendarDays
                              className={cn(
                                "size-4 shrink-0",
                                displayStatus === "overdue"
                                  ? "text-rose-500"
                                  : displayStatus === "in_progress"
                                    ? "text-orange-500"
                                    : "text-emerald-500",
                              )}
                            />
                            <div className="min-w-0 leading-tight">
                              {formatScheduledTask(task) ? (
                                <>
                                  <span className="block truncate text-[11px] font-semibold text-zinc-700">{formatScheduledTask(task)?.date}</span>
                                  <span className="mt-0.5 block text-[10px] text-zinc-500">{formatScheduledTask(task)?.time}</span>
                                </>
                              ) : (
                                <>
                              <span
                                className={cn(
                                  "block truncate text-[11px] font-semibold",
                                  displayStatus === "overdue"
                                    ? "text-rose-600"
                                    : displayStatus === "in_progress"
                                      ? "text-orange-500"
                                      : "text-zinc-700",
                                )}
                              >
                                {displayStatus === "completed"
                                  ? "Completed"
                                  : formatTaskDeadline(task.deadline, {
                                      status: task.status,
                                      progress: task.progress,
                                      startDate: task.startDate,
                                      extraTimeMinutes: task.extraTimeMinutes,
                                    })}
                              </span>
                              <span
                                className={cn(
                                  "mt-0.5 block text-[10px]",
                                  displayStatus === "overdue"
                                    ? "font-semibold text-rose-500"
                                    : "text-zinc-500",
                                )}
                              >
                                {taskDeadlineDate(task)}
                              </span>
                                </>
                              )}
                            </div>
                          </div>
                        </TableCell>
                        <TableCell
                          className={cn(dashboardTableCellClass, "text-right")}
                        >
                          <span
                            className={cn(
                              dashboardStatusBadgeClass,
                              getTaskStatusBadgeClass(displayStatus),
                            )}
                          >
                            {formatStatusLabel(displayStatus)}
                          </span>
                        </TableCell>
                        <TableCell
                          className={cn(dashboardTableCellClass, "text-right")}
                        >
                          <div className="flex justify-end gap-2">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className={cn(actionBtnView, "relative")}
                              title={
                                task.progressNotes &&
                                task.progressNotes.length > 0
                                  ? `${task.progressNotes.length} message(s) on this task`
                                  : "View"
                              }
                              onClick={() => {
                                setSelectedTask(task);
                                setViewOpen(true);
                              }}
                            >
                              <Eye className="size-4" />
                              {task.progressNotes &&
                              task.progressNotes.length > 0 ? (
                                <span className="absolute -top-1 -right-1 flex size-3.5 items-center justify-center rounded-full bg-blue-600 text-[9px] font-bold text-white ring-2 ring-white shadow-xs">
                                  {task.progressNotes.length > 9
                                    ? "9+"
                                    : task.progressNotes.length}
                                </span>
                              ) : null}
                            </Button>
                            {!overdueViewOnly ? (
                              progressGate.canStartTask ? (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  title="Start task"
                                  disabled={busy}
                                  onClick={() => confirmStartTask(task)}
                                  className={actionBtnView}
                                >
                                  <Play className="size-4" />
                                </Button>
                              ) : (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  title={progressGate.canUpdateProgress ? "Update progress" : progressGate.reason}
                                  disabled={busy || !progressGate.canUpdateProgress}
                                  onClick={() => openProcessDialog(task)}
                                  className={cn(actionBtnView, !progressGate.canUpdateProgress && "cursor-not-allowed opacity-40")}
                                >
                                  <Gauge className="size-4" />
                                </Button>
                              )
                            ) : null}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
        </div>

        <div className={dashboardPaginationClass}>
          <div>
            {filteredTasks.length === 0
              ? "0 of 0"
              : `${Math.min(filteredTasks.length, (currentPage - 1) * pageSize + 1)}-${Math.min(filteredTasks.length, currentPage * pageSize)} of ${filteredTasks.length}`}
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              disabled={currentPage === 1}
              className="rounded-md border border-zinc-200 px-2 py-1 transition-all hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              &lt;
            </button>
            <div className="rounded-md border border-zinc-200 px-3 py-1 text-zinc-400">
              {currentPage} of {totalPages}
            </div>
            <button
              type="button"
              onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
              disabled={currentPage === totalPages || totalPages === 0}
              className="rounded-md border border-zinc-200 px-2 py-1 transition-all hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              &gt;
            </button>
          </div>
        </div>
      </div>

      <TaskViewModal
        open={viewOpen}
        onOpenChange={setViewOpen}
        task={selectedTask}
      />

      <ProcessTaskConfirmModal
        open={Boolean(processTarget)}
        onOpenChange={(open) => {
          if (!open) setProcessTarget(null);
        }}
        task={processTarget}
        loading={Boolean(
          processTarget && updatingTaskId === String(processTarget.id),
        )}
        onConfirm={confirmProcessTask}
      />
    </ManagementPageShell>
  );
}
