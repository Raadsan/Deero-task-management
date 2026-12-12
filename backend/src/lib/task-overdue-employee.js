import { evaluateTaskLifecycle } from "./task-lifecycle.js";
import { isScheduleManager, objectFeatures } from "./scheduled-task-window.js";

/** Admin / manager / supervisor / original assigner may manage overdue tasks. */
export function canManageOverdueTask(actor, task) {
  if (!actor?.id) return false;
  if (isScheduleManager(actor.role)) return true;

  const features = objectFeatures(task?.features);
  if (features?.assignedById && String(features.assignedById) === String(actor.id)) {
    return true;
  }

  const supervisor = String(task?.supervisor || "").trim();
  if (supervisor && (supervisor === actor.id || supervisor === actor.name)) {
    return true;
  }

  return false;
}

export function isTaskDisplayOverdue(task, now = new Date()) {
  const life = evaluateTaskLifecycle(task, now);
  return life.displayStatus === "overdue";
}

/** 403 message when an assignee (or other non-manager) must be view-only on overdue tasks. */
export function employeeOverdueViewOnlyError(task, actor, now = new Date()) {
  if (canManageOverdueTask(actor, task)) return null;
  if (isTaskDisplayOverdue(task, now)) {
    return "This task is overdue. Only a manager or authorized assigner can update it.";
  }
  return null;
}