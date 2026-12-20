"use client";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { excuseTask } from "@/lib/apis/taskApi";
import { authClient } from "@/lib/auth-client";
import { SWR_CACH_KEYS } from "@/lib/constants";
import { btnFormSubmit } from "@/lib/dashboard-ui";
import {
  APP_TIMEZONE,
  excuseSnapshot,
  isScheduleManager,
  isTaskHoldActive,
  zonedNowParts,
} from "@/lib/scheduled-task-window";
import { useNow } from "@/lib/use-now";
import { taskPrimaryScheduledDateIso } from "@/lib/my-task-filters";
import { taskAssigneeId } from "@/lib/task-review";
import { Task } from "@/lib/types";
import { resolveTaskDisplayStatus } from "@/lib/utils";
import { useState } from "react";
import toast from "react-hot-toast";
import { useSWRConfig } from "swr";

type ExcuseTask = {
  id: string;
  status?: string;
  features?: unknown;
  startDate?: string | Date | null;
  deadline?: string | Date | null;
  assgineeId?: string;
  assignedToId?: string;
  assignedTo?: { id?: string };
};

function whenLabel(value?: string | null) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("en-US", {
    timeZone: APP_TIMEZONE,
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export default function TaskExcusePanel({ task }: { task: ExcuseTask }) {
  const { mutate } = useSWRConfig();
  const now = useNow();
  const session = authClient.useSession();
  const clientRole = (session.data?.user as { role?: string } | undefined)?.role;
  const userId = (session.data?.user as { id?: string } | undefined)?.id;
  const canManage = isScheduleManager(clientRole);
  const isAssignee = Boolean(userId && taskAssigneeId(task) === String(userId));
  const features = task.features;
  const scheduledDate = taskPrimaryScheduledDateIso(task as Task);
  const excuse = excuseSnapshot(features, scheduledDate);
  const today = zonedNowParts(now).date;
  const display = resolveTaskDisplayStatus(task as Task, userId, now);
  const terminal = display === "completed" || display === "pending_review";
  const onHold = isTaskHoldActive(features);
  const canExcuse =
    (canManage || isAssignee)
    && !terminal
    && !onHold
    && !excuse.active
    && /^\d{4}-\d{2}-\d{2}$/.test(scheduledDate)
    && (canManage || scheduledDate === today)
    && display !== "excused"
    && (display === "pending" || display === "in_progress" || display === "overdue" || canManage);

  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);

  if (!excuse.active && !canExcuse) return null;

  async function refresh() {
    await Promise.all([
      mutate(SWR_CACH_KEYS.tasks.key),
      mutate(SWR_CACH_KEYS.myTasks.key),
      mutate(SWR_CACH_KEYS.myTasksList.key),
      mutate(SWR_CACH_KEYS.myTasksToday.key),
      mutate(SWR_CACH_KEYS.myTasksCompany.key),
      mutate(SWR_CACH_KEYS.myTasksBoard.key),
    ]);
  }

  async function confirmExcuse() {
    setSaving(true);
    const result = await excuseTask(task.id, reason.trim());
    setSaving(false);
    if (!result.success) {
      toast.error(result.errors?.message || "Could not save excuse");
      return;
    }
    setOpen(false);
    setReason("");
    await refresh();
    toast.success("Excuse recorded for this scheduled day");
  }

  return (
    <>
      <div className="rounded-lg border border-teal-100 bg-teal-50/50 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-xs font-bold uppercase tracking-wide text-teal-900">
              {excuse.active ? "Excused" : "Daily excuse"}
            </p>
            {excuse.active ? (
              <div className="mt-1 space-y-0.5 text-sm text-zinc-700">
                <p>Scheduled day: {excuse.date}</p>
                {excuse.reason ? <p>Reason: {excuse.reason}</p> : <p className="text-zinc-500">No reason recorded.</p>}
                {excuse.excusedAt ? <p>Recorded: {whenLabel(excuse.excusedAt)}</p> : null}
                {excuse.excusedByName ? <p>By: {excuse.excusedByName}</p> : null}
              </div>
            ) : (
              <p className="mt-1 text-sm text-zinc-600">
                Task still <strong>pending</strong> and not started? You can mark an excuse for today — no need to click
                Start first. Reason is optional.
              </p>
            )}
          </div>
          {canExcuse ? (
            <Button type="button" size="sm" variant="outline" onClick={() => { setReason(""); setOpen(true); }}>
              Mark excuse
            </Button>
          ) : null}
        </div>
      </div>

      <Dialog open={open} onOpenChange={(next) => { if (!next) setOpen(null); }}>
        <DialogContent className="border-zinc-200 bg-white sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Mark excuse for today?</DialogTitle>
            <DialogDescription>
              This scheduled day will show as <strong>Excused</strong> instead of overdue. You can leave the reason empty or
              add a short note (e.g. client not available, other work).
            </DialogDescription>
          </DialogHeader>
          <textarea
            className="min-h-20 w-full rounded-md border border-zinc-200 px-3 py-2 text-sm outline-none focus:border-primary"
            placeholder="Optional reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setOpen(null)}>Cancel</Button>
            <Button type="button" className={btnFormSubmit} disabled={saving} onClick={confirmExcuse}>
              {saving ? "Saving…" : "Save excuse"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}