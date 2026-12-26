import { employeeOverdueViewOnlyError } from "./task-overdue-employee.js";
import { objectFeatures } from "./scheduled-task-window.js";
import { isScheduleManager } from "./scheduled-task-window.js";

/** Official persisted task statuses (snake_case in DB). */
export const TASK_STATUSES = [
  "pending",
  "in_progress",
  "pending_review",
  "overdue",
  "on_hold",
  "excused",
  "completed",
];

export function normalizeDbStatus(status) {
  const raw = String(status || "pending").toLowerCase();
  return TASK_STATUSES.includes(raw) ? raw : "pending";
}

export function isTerminalStatus(status) {
  return normalizeDbStatus(status) === "completed";
}

export function isProgressLockedStatus(status) {
  const s = normalizeDbStatus(status);
  return s === "pending"
    || s === "pending_review"
    || s === "on_hold"
    || s === "excused"
    || s === "completed"
    || s === "overdue";
}

export function canManageTaskLifecycle(role) {
  return isScheduleManager(role);
}

export function canReviewTask(user, task) {
  if (!user?.id) return false;
  if (String(task?.status || "").toLowerCase() !== "pending_review") return false;
  if (canManageTaskLifecycle(user.role)) return true;
  return true;
}

export function canPutTaskOnHold(user, task) {
  if (!user?.id) return false;
  if (canManageTaskLifecycle(user.role)) return true;
  if (!task?.assgineeId) return false;
  return String(task.assgineeId) === String(user.id);
}

export function canResumeTaskFromHold(user, task) {
  return canPutTaskOnHold(user, task);
}

/** True when the latest review outcome was rejection (task should not stay completed). */
export function taskWasRejectedBackToProgress(task) {
  const base = objectFeatures(task?.features) || {};
  const subs = Array.isArray(base.reviewSubmissions) ? base.reviewSubmissions : [];
  if (subs.some((row) => String(row?.decision || "pending").toLowerCase() === "pending")) {
    return false;
  }
  const history = Array.isArray(base.reviewHistory) ? base.reviewHistory : [];
  if (!history.length) return false;
  const sorted = [...history].sort(
    (a, b) => new Date(String(a?.at || 0)).getTime() - new Date(String(b?.at || 0)).getTime(),
  );
  const last = sorted[sorted.length - 1];
  const decision = String(last?.decision || last?.reviewAction || "").toLowerCase();
  return decision === "rejected" || decision === "reject" || decision.includes("rejected");
}

export function reopenFeaturesAfterRejection(features) {
  const next = { ...(objectFeatures(features) || {}) };
  delete next.actualCompletedAt;
  next.projectStatus = "IN_PROGRESS";
  return next;
}

export function appendStatusHistory(features, entry) {
  const base = { ...(objectFeatures(features) || {}) };
  const history = Array.isArray(base.statusHistory) ? base.statusHistory : [];
  base.statusHistory = [
    ...history,
    {
      taskId: entry.taskId ?? null,
      fromStatus: entry.fromStatus ?? null,
      toStatus: entry.toStatus ?? null,
      changedById: entry.changedById ?? null,
      changedByName: entry.changedByName ?? "",
      reason: entry.reason ?? "",
      reviewDecision: entry.reviewDecision ?? null,
      scheduleSnapshot: entry.scheduleSnapshot ?? null,
      at: entry.at || new Date().toISOString(),
    },
  ].slice(-250);
  return base;
}

function scheduleSnapshot(task) {
  const f = objectFeatures(task?.features) || {};
  return {
    startDate: task?.startDate ? new Date(task.startDate).toISOString() : null,
    deadline: task?.deadline ? new Date(task.deadline).toISOString() : null,
    extraTimeMinutes: Number(task?.extraTimeMinutes ?? 0),
    scheduledDate: f.scheduledDate || null,
    startTime: f.startTime || null,
    endTime: f.endTime || null,
    originalEndTime: f.originalEndTime || null,
    originalEndDate: f.originalEndDate || null,
  };
}

export function recordStatusTransition(features, task, { toStatus, user, reason, reviewDecision } = {}) {
  const fromStatus = normalizeDbStatus(task?.status);
  const next = toStatus ? normalizeDbStatus(toStatus) : fromStatus;
  if (fromStatus === next) return objectFeatures(features) || {};
  return appendStatusHistory(features, {
    taskId: task?.id,
    fromStatus,
    toStatus: next,
    changedById: user?.id ?? null,
    changedByName: user?.name ?? "",
    reason: reason || "",
    reviewDecision: reviewDecision || null,
    scheduleSnapshot: scheduleSnapshot(task),
  });
}

export function pendingReviewSubmission(features) {
  const base = objectFeatures(features) || {};
  const subs = Array.isArray(base.reviewSubmissions) ? base.reviewSubmissions : [];
  return subs.find((row) => String(row?.decision || "pending").toLowerCase() === "pending") || null;
}

export function appendReviewSubmission(features, submission) {
  const base = { ...(objectFeatures(features) || {}) };
  const subs = Array.isArray(base.reviewSubmissions) ? base.reviewSubmissions : [];
  if (subs.some((row) => String(row?.decision || "pending").toLowerCase() === "pending")) {
    return { error: "This task already has a submission awaiting review." };
  }
  base.reviewSubmissions = [...subs, submission].slice(-50);
  return { features: base };
}

export function settleReviewSubmission(features, { decision, reviewerId, reviewerName, comments }) {
  const base = { ...(objectFeatures(features) || {}) };
  const subs = Array.isArray(base.reviewSubmissions) ? [...base.reviewSubmissions] : [];
  const index = subs.findIndex((row) => String(row?.decision || "pending").toLowerCase() === "pending");
  if (index < 0) return { error: "No pending submission to review." };
  const row = subs[index];
  const reviewedAt = new Date().toISOString();
  const approved = decision === "approved";
  subs[index] = {
    ...row,
    decision: approved ? "approved" : "rejected",
    reviewedAt,
    reviewerId: reviewerId || null,
    reviewerName: reviewerName || "",
    reviewComments: comments || "",
  };
  base.reviewSubmissions = subs;
  const reviews = Array.isArray(base.reviewHistory) ? base.reviewHistory : [];
  base.reviewHistory = [
    ...reviews,
    {
      submissionId: row.id,
      decision: approved ? "approved" : "rejected",
      reviewAction: approved ? "Approved" : "Rejected",
      comments: comments || "",
      reviewComments: comments || "",
      reviewerId: reviewerId || null,
      reviewerName: reviewerName || "",
      submittedById: row.employeeId || null,
      submittedByName: row.employeeName || "",
      submittedAt: row.submittedAt || null,
      progressAtSubmission: Number(row.progress ?? 0),
      fromStatus: "pending_review",
      toStatus: approved ? "completed" : "in_progress",
      at: reviewedAt,
    },
  ].slice(-100);
  return { features: base, submission: row };
}

export function assertEmployeeMayUpdateProgress(task, actor, { isManager }) {
  const status = normalizeDbStatus(task.status);
  if (isManager) return null;
  const overdueError = employeeOverdueViewOnlyError(task, actor);
  if (overdueError) return overdueError;
  if (task.assgineeId !== actor?.id) {
    return "Only the assigned employee can update progress on this task.";
  }
  if (status === "pending_review") {
    return "Progress is locked while this task is pending review.";
  }
  if (status === "completed") {
    return "This task is completed and cannot be changed.";
  }
  if (status === "on_hold") {
    return "This task is on hold. Progress updates are locked until a manager resumes it.";
  }
  return null;
}

export function assertEmployeeMaySetStatus(status, isManager) {
  if (isManager) return null;
  if (status !== undefined && status !== null && String(status).trim() !== "") {
    return "Employees cannot change task status directly.";
  }
  return null;
}