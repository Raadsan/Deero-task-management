"use client";

import { approveTask, rejectTask } from "@/lib/apis/taskApi";
import { getBackendSessionClient } from "@/lib/apis/readApi";
import { authClient } from "@/lib/auth-client";
import { btnFormSubmit } from "@/lib/dashboard-ui";
import { canUserReviewTask, isTaskPendingReview } from "@/lib/task-review";
import { Task } from "@/lib/types";
import { useState } from "react";
import toast from "react-hot-toast";
import useSWR from "swr";

type Props = {
  task: Task;
  actor?: { id?: string; name?: string; role?: string | null };
  onDone?: () => void | Promise<void>;
};

export default function TaskReviewActions({ task, actor: actorProp, onDone }: Props) {
  const session = authClient.useSession();
  const { data: backendSession } = useSWR("task-review-actor-session", getBackendSessionClient, {
    revalidateOnFocus: true,
  });
  const user = (actorProp ??
    backendSession?.data?.user ??
    session.data?.user) as { id?: string; name?: string; role?: string } | undefined;

  const [comments, setComments] = useState("");
  const [extraMinutes, setExtraMinutes] = useState("");
  const [busy, setBusy] = useState<"approve" | "reject" | null>(null);

  if (!isTaskPendingReview(task)) return null;
  if (!canUserReviewTask(task, user)) return null;

  async function handleApprove() {
    setBusy("approve");
    try {
      const result = await approveTask(String(task.id), comments.trim() || undefined);
      if (!result.success) {
        toast.error(result.errors?.message || "Could not approve task");
        return;
      }
      toast.success("Task approved and completed");
      setComments("");
      await onDone?.();
    } finally {
      setBusy(null);
    }
  }

  async function handleReject() {
    if (!comments.trim()) {
      toast.error("Revision comments are required");
      return;
    }
    const grant = Math.max(0, Number(extraMinutes) || 0);
    if (grant < 1) {
      toast.error("Enter extra revision time in minutes (e.g. 30)");
      return;
    }
    setBusy("reject");
    try {
      const result = await rejectTask(String(task.id), {
        comments: comments.trim(),
        extraTimeMinutes: grant,
      });
      if (!result.success) {
        toast.error(result.errors?.message || "Could not reject submission");
        return;
      }
      toast.success("Submission rejected; revision time started");
      setComments("");
      setExtraMinutes("");
      await onDone?.();
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="rounded-xl border border-sky-200 bg-sky-50/80 p-4 space-y-3">
      <p className="text-sm font-semibold text-sky-900">Pending review</p>
      <textarea
        value={comments}
        onChange={(e) => setComments(e.target.value)}
        placeholder="Review comments (required for rejection)"
        rows={3}
        className="w-full resize-none rounded-lg border border-sky-200 bg-white p-2 text-xs"
      />
      <label className="flex flex-col gap-1 text-xs text-sky-900">
        Extra revision time (minutes) — required on reject
        <input
          type="number"
          min={1}
          required
          placeholder="e.g. 30 or 120"
          value={extraMinutes}
          onChange={(e) => setExtraMinutes(e.target.value)}
          className="h-9 rounded-lg border border-sky-200 bg-white px-2"
        />
        <span className="text-[11px] text-sky-800/80">
          Assignee is in progress until this time ends. Overdue only if they do not submit again before it ends. Planned schedule date is unchanged.
        </span>
      </label>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void handleApprove()}
          className={btnFormSubmit}
        >
          {busy === "approve" ? "Approving…" : "Approve & Complete"}
        </button>
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void handleReject()}
          className="h-10 rounded-lg border border-rose-200 bg-white px-4 text-xs font-semibold text-rose-700 hover:bg-rose-50"
        >
          {busy === "reject" ? "Rejecting…" : "Reject & return to in progress"}
        </button>
      </div>
    </div>
  );
}