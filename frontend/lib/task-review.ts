import { resolveTaskDisplayStatus } from "@/lib/utils";
import type { Task } from "@/lib/types";

export type TaskAssigneeRef = {
  assgineeId?: string;
  assignedToId?: string;
  assignedTo?: { id?: string | null } | null;
};

export function taskAssigneeId(task: TaskAssigneeRef) {
  return String(
    task.assgineeId ?? task.assignedToId ?? task.assignedTo?.id ?? "",
  ).trim();
}

export function isTaskPendingReview(
  task: Pick<Task, "status" | "deadline" | "extraTimeMinutes" | "progress" | "features" | "startDate">,
): boolean {
  const raw = String(task.status || "")
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  if (raw === "pending_review") return true;
  return resolveTaskDisplayStatus(task) === "pending_review";
}

/** Mirrors backend `canReviewTask`: any signed-in employee/manager/admin may review pending tasks. */
export function canUserReviewTask(
  task: Task,
  user?: { id?: string; role?: string | null },
): boolean {
  if (!user?.id) return false;
  return isTaskPendingReview(task);
}