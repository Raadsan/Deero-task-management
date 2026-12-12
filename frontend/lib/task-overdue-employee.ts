import { isScheduleManager } from "@/lib/scheduled-task-window";
import { Task } from "@/lib/types";
import { resolveTaskDisplayStatus } from "@/lib/utils";

type Actor = { id?: string | null; role?: string | null; name?: string | null };

function taskFeatures(task: Task): Record<string, unknown> | null {
  if (!task.features || typeof task.features !== "object" || Array.isArray(task.features)) {
    return null;
  }
  return task.features as Record<string, unknown>;
}

export function canManageOverdueTask(actor: Actor | null | undefined, task: Task): boolean {
  if (!actor?.id) return false;
  if (isScheduleManager(actor.role)) return true;

  const features = taskFeatures(task);
  if (features?.assignedById && String(features.assignedById) === String(actor.id)) {
    return true;
  }

  const supervisor = String(task.supervisor || "").trim();
  if (supervisor && (supervisor === actor.id || supervisor === actor.name)) {
    return true;
  }

  return false;
}

/** True when the UI should show view-only actions (no start, progress, hold, edit). */
export function isEmployeeOverdueViewOnly(
  task: Task,
  actor: Actor | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (canManageOverdueTask(actor, task)) return false;
  return resolveTaskDisplayStatus(task, actor?.id ?? undefined, nowMs) === "overdue";
}