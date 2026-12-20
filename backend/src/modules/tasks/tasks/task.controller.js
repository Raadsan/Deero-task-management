import { prisma } from "../../../lib/prisma.js";
import { sendTaskAssignmentEmail } from "../../../lib/email.js";
import { generateCustomId } from "../../../lib/id-generator.js";
import {
  clientBranchWhere,
  denyIfOutOfScope,
  getScope,
  mergeWhere,
  taskBranchWhere,
} from "../../../lib/portfolio-scope.js";
import {
  buildTaskFormClientOptions,
  taskFormClientInclude,
  taskFormClientWhere,
} from "../../../lib/task-form-clients.js";
import {
  normalizeTaskWriteStatus,
} from "../../../lib/task-status.js";
import {
  buildManagementTaskWhere,
  enrichManagementTask,
  filterTasksByManagementStatus,
  filterTasksByScheduledDateRange,
  managementDisplayStatus,
  managementTaskInclude,
  taskMatchesManagementSearch,
} from "../../../lib/task-management-filters.js";
import { evaluateTaskLifecycle, initialPersistedStatusForCreate } from "../../../lib/task-lifecycle.js";
import { employeeOverdueViewOnlyError } from "../../../lib/task-overdue-employee.js";
import { assertTransferPreservesTaskState, canTransferTask, mergeAssignedByOnCreate } from "../../../lib/task-transfer.js";
import { fridayScheduleErrorForReschedule } from "../../../lib/company-working-days.js";
import {
  appendReviewSubmission,
  assertEmployeeMaySetStatus,
  assertEmployeeMayUpdateProgress,
  canPutTaskOnHold,
  canResumeTaskFromHold,
  canReviewTask,
  recordStatusTransition,
  settleReviewSubmission,
} from "../../../lib/task-status-workflow.js";
import {
  appendProgressHistory,
  applyScheduledFeatures,
  durationTaskActualStart,
  evaluateScheduledTask,
  isDurationBasedProjectTask,
  isScheduleManager,
  lockHoldFields,
  mergeScheduleChange,
  objectFeatures,
  pastScheduleError,
  PROJECT_REGISTRATION_SCHEDULE_OPTIONS,
  putTaskOnHold,
  putScheduleExcuse,
  scheduleExcuseEntries,
  resumeTaskHold,
  scheduleChanged,
  scheduleSignature,
  isGeneralStandaloneDeadlineInPast,
} from "../../../lib/scheduled-task-window.js";
import {
  buildStandaloneClientFeatures,
  expandClientScheduleOccurrences,
  initialStandaloneClientTaskCreateState,
  mergeDeliverablesIntoFeatures,
  standaloneTaskFieldsFromOccurrence,
  taskHasScheduleSignature,
  validateClientScheduleInput,
} from "../../../lib/standalone-client-task-schedule.js";
import { resolveCompanyWorkingDays } from "../../../lib/company-working-days.js";
import {
  computeExpectedEndFromAnchor,
  resolveEstimatedDuration,
} from "../../../lib/task-estimated-duration.js";

export const getTaskFormClients = async (req, res) => {
  try {
    const scope = getScope(req);
    const portfolioId = String(req.query.portfolioId ?? req.query.branchId ?? "").trim();
    if (!portfolioId) {
      return res.status(400).json({ success: false, error: "portfolioId is required" });
    }

    const [clients, catalogServices] = await Promise.all([
      prisma.client.findMany({
        where: mergeWhere(taskFormClientWhere(), clientBranchWhere(scope)),
        include: taskFormClientInclude(),
        orderBy: { institution: "asc" },
      }),
      prisma.service.findMany({
        where: {
          isActive: true,
          source: { not: "LEGACY" },
          portfolioId,
        },
        include: {
          subService: { orderBy: [{ sortOrder: "asc" }, { name: "asc" }] },
        },
        orderBy: [{ serviceCode: "asc" }, { serviceName: "asc" }],
      }),
    ]);

    const data = buildTaskFormClientOptions(clients, portfolioId, catalogServices);
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};

export const getAllTasks = async (req, res) => {
  try {
    const { requestTaskStatusMaintenance } = await import("../../../lib/task-status-maintenance.js");
    requestTaskStatusMaintenance(prisma);
    const scope = getScope(req);
    const managementMode = String(req.query.management) === "1";
    const hasManagementFilters = managementMode || [
      "status",
      "taskType",
      "task_type",
      "clientId",
      "client_id",
      "projectId",
      "project_id",
      "serviceId",
      "service_id",
      "employeeId",
      "employee_id",
      "assgineeId",
      "scheduledFrom",
      "scheduled_from",
      "dateFrom",
      "scheduledTo",
      "scheduled_to",
      "dateTo",
      "search",
    ].some((key) => req.query[key] != null && String(req.query[key]).trim() !== "" && String(req.query[key]) !== "all");

    const where = hasManagementFilters
      ? buildManagementTaskWhere(scope, req.query)
      : mergeWhere({ isPersonal: false }, taskBranchWhere(scope));

  const include = hasManagementFilters ? managementTaskInclude : {
      user: { select: { id: true, name: true, portfolioId: true, image: true, jobTitle: true } },
      project: {
        select: {
          id: true,
          name: true,
          clientId: true,
          client: { select: { id: true, institution: true } },
        },
      },
      clientTask: {
        include: {
          Client: {
            select: {
              id: true,
              institution: true,
              clientSubService: {
                select: { subService: { select: { id: true, name: true } } },
              },
            },
          },
        },
      },
      transferHistory: {
        include: {
          fromAssignee: { select: { id: true, name: true, portfolioId: true } },
          toAssignee: { select: { id: true, name: true, portfolioId: true } },
          transferredBy: { select: { id: true, name: true } },
        },
        orderBy: { createdAt: "asc" },
      },
    };

    let tasks = await prisma.task.findMany({
      where,
      include,
      orderBy: { createdAt: "desc" },
    });

    const statusFilter = String(req.query.status || "all").toLowerCase();
    const search = req.query.search;
    const scheduledFrom = req.query.scheduledFrom || req.query.scheduled_from || req.query.dateFrom;
    const scheduledTo = req.query.scheduledTo || req.query.scheduled_to || req.query.dateTo;
    const now = new Date();
    if (hasManagementFilters) {
      if (scheduledFrom || scheduledTo) {
        tasks = filterTasksByScheduledDateRange(tasks, scheduledFrom, scheduledTo);
      }
      if (search) {
        tasks = tasks.filter((task) => taskMatchesManagementSearch(task, search));
      }
      tasks = filterTasksByManagementStatus(tasks, statusFilter, now);
    }

    const enriched = tasks.map((task) => enrichManagementTask(task, tasks));

    res.json({ success: true, data: enriched, meta: hasManagementFilters ? { filtered: true, count: enriched.length } : undefined });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};

export const getMyTasks = async (req, res) => {
  try {
    const { requestTaskStatusMaintenance } = await import("../../../lib/task-status-maintenance.js");
    requestTaskStatusMaintenance(prisma);
    const scope = getScope(req);
    // Fallback: if scope.user is null (transient error), use raw session user
    const userId = scope.user?.id ?? req.session?.user?.id;
    if (!userId) {
      return res.status(401).json({ success: false, error: "Unauthorized" });
    }

    const taskScope = String(req.query.scope ?? "personal").toLowerCase();
    const now = new Date();
    const where = {
      assgineeId: userId,
    };

    if (taskScope === "personal") {
      where.isPersonal = true;
    } else if (taskScope === "company") {
      where.isPersonal = false;
    }

    const tasks = await prisma.task.findMany({
      where,
      include: {
        user: { select: { id: true, name: true, portfolioId: true, image: true, jobTitle: true } },
        clientTask: {
          include: {
            Client: { select: { id: true, institution: true } },
          },
        },
        project: {
          select: {
            id: true,
            name: true,
            clientId: true,
            client: { select: { id: true, institution: true } },
          },
        },
        transferHistory: {
          include: {
            fromAssignee: { select: { id: true, name: true, portfolioId: true } },
            toAssignee: { select: { id: true, name: true, portfolioId: true } },
            transferredBy: { select: { id: true, name: true } },
          },
          orderBy: { createdAt: "asc" },
        },
      },
      orderBy: { createdAt: "desc" },
    });

    res.json({ success: true, data: tasks });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};

async function findAccessibleTask(scope, taskId, include = { user: true }) {
  const userId = scope.user?.id;

  if (userId) {
    const ownTask = await prisma.task.findFirst({
      where: { id: taskId, assgineeId: userId },
      include: {
        ...include,
        transferHistory: {
          include: {
            fromAssignee: { select: { id: true, name: true, portfolioId: true } },
            toAssignee: { select: { id: true, name: true, portfolioId: true } },
            transferredBy: { select: { id: true, name: true } },
          },
          orderBy: { createdAt: "asc" },
        },
      },
    });
    if (ownTask) return ownTask;
  }

  return prisma.task.findFirst({
    where: mergeWhere({ id: taskId }, taskBranchWhere(scope)),
    include: {
      ...include,
      transferHistory: {
        include: {
          fromAssignee: { select: { id: true, name: true, portfolioId: true } },
          toAssignee: { select: { id: true, name: true, portfolioId: true } },
          transferredBy: { select: { id: true, name: true } },
        },
        orderBy: { createdAt: "asc" },
      },
    },
  });
}

const RESERVED_TASK_IDS = new Set(["mine", "assigned", "graph", "metrics", "report"]);

export const getTaskById = async (req, res) => {
  const { id } = req.params;

  if (id === "mine" || id === "assigned") {
    return getMyTasks(req, res);
  }
  if (RESERVED_TASK_IDS.has(id)) {
    return res.status(404).json({ success: false, message: "Task not found" });
  }

  try {
    const scope = getScope(req);
    const task = await findAccessibleTask(scope, id, {
      user: true,
      clientTask: { include: { Client: true } },
    });

    if (!task) return res.status(404).json({ success: false, message: "Task not found" });

    // Find siblings (tasks created at the same time with same details)
    let siblings = [];
    if (task.createdAt) {
      const fiveMinutesAgo = new Date(task.createdAt.getTime() - 5 * 60 * 1000);
      const fiveMinutesLater = new Date(task.createdAt.getTime() + 5 * 60 * 1000);
      siblings = await prisma.task.findMany({
        where: {
          description: task.description,
          serviceInformation: task.serviceInformation,
          createdAt: {
            gte: fiveMinutesAgo,
            lte: fiveMinutesLater,
          },
        },
        select: {
          id: true,
          assgineeId: true,
          user: { select: { id: true, name: true } },
        },
      });
    }

    res.json({ success: true, data: { ...task, siblings } });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};

export const createTask = async (req, res) => {
  const data = req.body;
  try {
    const scope = getScope(req);
    
    // Normalize target assignee IDs into an array
    let targetAssigneeIds = [];
    if (Array.isArray(data.assigneeIds) && data.assigneeIds.length > 0) {
      targetAssigneeIds = data.assigneeIds.filter(Boolean);
    } else if (Array.isArray(data.assgineeId) && data.assgineeId.length > 0) {
      targetAssigneeIds = data.assgineeId.filter(Boolean);
    } else if (data.assgineeId) {
      targetAssigneeIds = [data.assgineeId];
    } else if (data.assigneeId) {
      targetAssigneeIds = [data.assigneeId];
    }

    if (!targetAssigneeIds.length) {
      return res.status(400).json({ success: false, error: "Assignee not found" });
    }

    const standaloneGeneralTask = Boolean(data.standaloneGeneralTask);

    if (standaloneGeneralTask && data.clientId) {
      return res.status(400).json({
        success: false,
        error: "General tasks cannot be linked to a client.",
      });
    }

    if (standaloneGeneralTask && !data.clientSchedule) {
      return res.status(400).json({
        success: false,
        error: "General tasks require scheduling (date, time, or recurring pattern).",
      });
    }

    if (data.clientId) {
      const scopedClient = await prisma.client.findFirst({
        where: mergeWhere({ id: data.clientId }, clientBranchWhere(scope)),
        select: { id: true },
      });
      if (!scopedClient) {
        return res.status(403).json({
          success: false,
          error: "Client is outside your portfolio scope",
        });
      }
      if (!data.clientSchedule) {
        return res.status(400).json({
          success: false,
          error: "Client tasks require scheduling (date, time, or recurring pattern).",
        });
      }
    }

    const createdTasks = [];
    const manager = isScheduleManager(scope.user?.role ?? req.session?.user?.role);
    const useClientSchedule = Boolean(
      data.clientSchedule && (data.clientId || standaloneGeneralTask),
    );
    let scheduleOccurrences = [];

    if (useClientSchedule) {
      const scheduleValidation = validateClientScheduleInput(data.clientSchedule);
      if (!scheduleValidation.ok) {
        return res.status(400).json({ success: false, error: scheduleValidation.error });
      }
      const workingDays = resolveCompanyWorkingDays(data.schedule?.workingDays);
      const companyHours = String(data.schedule?.hours || data.clientSchedule?.companyWorkingHours || "09:00-17:00");
      scheduleOccurrences = expandClientScheduleOccurrences(
        { ...data.clientSchedule, companyWorkingHours: companyHours },
        workingDays,
      );
      if (!scheduleOccurrences.length) {
        return res.status(400).json({
          success: false,
          error: "No valid working-day occurrences were generated for this schedule.",
        });
      }
    }

    const creationUnits = useClientSchedule
      ? scheduleOccurrences.flatMap((occurrence) => targetAssigneeIds.map((assigneeId) => ({ occurrence, assigneeId })))
      : targetAssigneeIds.map((assigneeId) => ({ occurrence: null, assigneeId }));

    const duplicateCache = new Map();

    for (let i = 0; i < creationUnits.length; i++) {
      const { occurrence, assigneeId: targetAssigneeId } = creationUnits[i];
      const assignee = await prisma.staff.findUnique({
        where: { id: targetAssigneeId },
        select: { id: true, portfolioId: true },
      });
      if (!assignee) continue;
      if (denyIfOutOfScope(res, scope, assignee.portfolioId)) continue;

      if (useClientSchedule && occurrence && data.clientId) {
        const cacheKey = `${data.clientId}:${targetAssigneeId}`;
        if (!duplicateCache.has(cacheKey)) {
          const existing = await prisma.task.findMany({
            where: {
              assgineeId: targetAssigneeId,
              projectId: null,
              clientTask: { some: { clientId: data.clientId } },
            },
            select: { id: true, features: true },
            take: 300,
          });
          duplicateCache.set(cacheKey, existing);
        }
        const signature = scheduleSignature(occurrence);
        const already = duplicateCache.get(cacheKey)?.some((row) => taskHasScheduleSignature(row, signature));
        if (already) continue;
      }

      let taskId = (i === 0 && data.id) ? data.id : await generateCustomId({ entityTybe: "tasks" });

      const checklist = Array.isArray(data.features) ? data.features : data.features?.deliverables;
      const now = new Date();
      let taskData;

      if (useClientSchedule && occurrence) {
        const companyHours = String(data.schedule?.hours || data.clientSchedule?.companyWorkingHours || "09:00-17:00");
        const scheduleFields = standaloneTaskFieldsFromOccurrence(occurrence, targetAssigneeId, companyHours);
        const features = mergeDeliverablesIntoFeatures(
          mergeAssignedByOnCreate(
            {
              ...buildStandaloneClientFeatures(occurrence, checklist, companyHours, {
                workingDays: data.schedule?.workingDays,
                holidays: data.schedule?.holidays,
              }),
              ...(standaloneGeneralTask ? { standaloneGeneralTask: true } : {}),
            },
            scope.user?.id ?? req.session?.user?.id,
          ),
          checklist,
        );
        const initial = initialStandaloneClientTaskCreateState(
          occurrence,
          { ...scheduleFields, features },
          now,
        );
        taskData = {
          id: taskId,
          description: data.description,
          status: initial.status,
          priority: data.priority?.toLowerCase(),
          department: data.department || "General",
          deadline: initial.deadline,
          extraTimeMinutes: Math.max(0, Number(data.extraTimeMinutes) || 0),
          completedAt: initial.completedAt,
          progressUpdatedAt: initial.progressUpdatedAt,
          startDate: initial.startDate,
          assgineeId: targetAssigneeId,
          supervisor: data.supervisor || "",
          progress: initial.progress,
          serviceInformation: data.serviceInformation || "",
          isPersonal: Boolean(data.isPersonal),
          features: initial.features,
        };
      } else {
        const normalized = normalizeTaskWriteStatus({
          status: data.status,
          progress: data.progress,
          deadline: data.deadline,
          startDate: data.startDate,
          extraTimeMinutes: data.extraTimeMinutes,
          currentStatus: "pending",
          currentProgress: data.progress ?? 0,
          isCreate: true,
          isManager: manager,
        });
        if (normalized.error) {
          return res.status(400).json({ success: false, error: normalized.error });
        }

        const generalDeadline = data.deadline ? new Date(data.deadline) : null;
        const autoCompleteGeneral = isGeneralStandaloneDeadlineInPast(generalDeadline, now);

        const initialStatus = autoCompleteGeneral
          ? "completed"
          : initialPersistedStatusForCreate(
            {
              progress: normalized.progress,
              deadline: generalDeadline,
              startDate: data.startDate ? new Date(data.startDate) : null,
              extraTimeMinutes: Math.max(0, Number(data.extraTimeMinutes) || 0),
              features: Array.isArray(data.features) ? data.features : data.features,
            },
            now,
          );

        let generalFeatures = Array.isArray(data.features)
          ? data.features
          : mergeAssignedByOnCreate(data.features, scope.user?.id ?? req.session?.user?.id);
        if (autoCompleteGeneral && generalFeatures && typeof generalFeatures === "object" && !Array.isArray(generalFeatures)) {
          generalFeatures = {
            ...generalFeatures,
            actualCompletedAt: now.toISOString(),
            autoCompletedOnCreate: true,
            autoCompletedReason: "historical_expected_end",
          };
        }

        taskData = {
          id: taskId,
          description: data.description,
          status: initialStatus,
          priority: data.priority?.toLowerCase(),
          department: data.department || "General",
          deadline: generalDeadline,
          extraTimeMinutes: Math.max(0, Number(data.extraTimeMinutes) || 0),
          completedAt: autoCompleteGeneral || normalized.status === "completed"
            ? (data.completedAt ? new Date(data.completedAt) : now)
            : null,
          progressUpdatedAt: autoCompleteGeneral || normalized.progress > 0 ? now : null,
          startDate: data.startDate ? new Date(data.startDate) : null,
          assgineeId: targetAssigneeId,
          supervisor: data.supervisor || "",
          progress: autoCompleteGeneral ? 100 : normalized.progress,
          serviceInformation: data.serviceInformation || "",
          isPersonal: Boolean(data.isPersonal),
          features: generalFeatures,
        };
      }

      if (!data.clientId) {
        const result = await prisma.task.create({ data: taskData });
        createdTasks.push(result);
        if (!data.isPersonal) {
          void notifyTaskAssignee(result, req.user?.name || req.session?.user?.name || "Management").catch((err) => {
            console.error("Failed to create assignee notification:", err);
          });
        }
      } else {
        const result = await prisma.$transaction(
          async (tx) => {
            const task = await tx.task.create({ data: taskData });
            await tx.clientTask.create({
              data: {
                clientId: data.clientId,
                taskId: task.id,
              },
            });
            return task;
          },
          { maxWait: 10000, timeout: 20000 },
        );
        createdTasks.push(result);
        if (useClientSchedule && occurrence) {
          const cacheKey = `${data.clientId}:${targetAssigneeId}`;
          const list = duplicateCache.get(cacheKey);
          if (list) list.push({ id: result.id, features: result.features });
        }
        void notifyTaskAssignee(result, req.user?.name || req.session?.user?.name || "Management").catch((err) => {
          console.error("Failed to create assignee notification:", err);
        });
      }
    }

    if (!createdTasks.length) {
      return res.status(400).json({ success: false, error: "Failed to create task for any assignee" });
    }

    res.status(201).json({ success: true, data: createdTasks[0], createdTasks });
  } catch (error) {
    console.error("Create Task Error:", error);
    const message = error.message || "Internal Server Error";
    const statusCode = message.includes("completed") ? 400 : 500;
    res.status(statusCode).json({ success: false, error: message });
  }
};

async function notifyTaskAssignee(result, creatorName) {
  const taskWithUser = await prisma.task.findUnique({
    where: { id: result.id },
    include: { user: true },
  });

  const notifId = Math.random().toString(36).substring(2, 15);
  await prisma.$executeRawUnsafe(
    `INSERT INTO notifications (id, taskId, taskName, assigneeName, deadline, type, userId, isSeen) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    notifId,
    result.id,
    `${result.description.substring(0, 50)}...`,
    taskWithUser?.user?.name || "User",
    result.deadline,
    "new-assignment",
    result.assgineeId,
    0,
  );

  // Send assignment email notification to user's email
  if (taskWithUser?.user?.email) {
    void sendTaskAssignmentEmail({
      toEmail: taskWithUser.user.email,
      assigneeName: taskWithUser.user.name,
      taskTitle: result.serviceInformation || result.description.substring(0, 60),
      taskDescription: result.description,
      deadline: result.deadline,
      creatorName,
    }).catch((err) => {
      console.error("Failed to send task assignment email:", err);
    });
  }
}

export const updateTask = async (req, res) => {
  const { id } = req.params;
  const { description, status, priority, department, deadline, extraTimeMinutes, startDate, completedAt, assgineeId, assigneeIds, supervisor, progress, serviceInformation, features, notes } = req.body;
  try {
    const scope = getScope(req);
    const originalTask = await findAccessibleTask(scope, id, { user: true });

    if (!originalTask) {
      return res.status(404).json({ success: false, error: "Task not found" });
    }

    const noteText = typeof notes === "string" ? notes.trim() : "";
    if (noteText.length > 2000) {
      return res.status(400).json({ success: false, error: "Note must be 2000 characters or fewer" });
    }
    const actorRole = scope.user?.role ?? req.session?.user?.role ?? "";
    const normalizedRole = String(actorRole).toLowerCase().replace(/[_-]+/g, " ").trim();
    const canWriteNote = originalTask.assgineeId === scope.user?.id || normalizedRole === "admin" || normalizedRole === "superadmin" || normalizedRole.includes("manager");
    if (noteText && !canWriteNote) {
      return res.status(403).json({ success: false, error: "You do not have permission to add notes to this task" });
    }
    const manager = isScheduleManager(actorRole);
    const actor = {
      id: scope.user?.id ?? req.session?.user?.id,
      role: actorRole,
      name: scope.user?.name ?? req.session?.user?.name,
    };
    const overdueLock = employeeOverdueViewOnlyError(originalTask, actor);
    if (overdueLock) {
      return res.status(403).json({ success: false, error: overdueLock });
    }
    if (!manager && status !== undefined) {
      const statusError = assertEmployeeMaySetStatus(status, false);
      if (statusError) {
        return res.status(403).json({ success: false, error: statusError });
      }
    }
    const originalFeatures = objectFeatures(originalTask.features);
    const incomingFeatures = objectFeatures(features);
    const scheduleIsChanging = Boolean(incomingFeatures && originalFeatures && scheduleChanged(originalFeatures, incomingFeatures));
    if (scheduleIsChanging && !manager) {
      return res.status(403).json({ success: false, error: "Only a manager can reschedule this task" });
    }
    if (scheduleIsChanging && originalFeatures?.holdActive) {
      return res.status(400).json({ success: false, error: "Resume the task before changing its schedule" });
    }

    let workingFeatures = originalFeatures ? { ...originalFeatures } : null;
    if (scheduleIsChanging && incomingFeatures) {
      workingFeatures = lockHoldFields(
        originalFeatures,
        mergeScheduleChange(originalFeatures, incomingFeatures, originalTask.status),
      );
      const friday = fridayScheduleErrorForReschedule(originalFeatures, workingFeatures);
      if (friday) return res.status(400).json({ success: false, error: friday });
      const past = pastScheduleError(workingFeatures, new Date(), PROJECT_REGISTRATION_SCHEDULE_OPTIONS);
      if (past) return res.status(400).json({ success: false, error: past });
    }
    const workingTask = workingFeatures ? { ...originalTask, features: workingFeatures } : originalTask;
    const scheduleGate = evaluateScheduledTask(workingTask, new Date());
    const progressProvided = progress !== undefined && progress !== null && progress !== "";
    const nextProgressNumber = progressProvided ? Number(progress) : Number(originalTask.progress ?? 0);
    const progressChanged = progressProvided && nextProgressNumber !== Number(originalTask.progress ?? 0);
    if (progressChanged && !manager) {
      const progressError = assertEmployeeMayUpdateProgress(originalTask, scope.user, { isManager: false });
      if (progressError) {
        return res.status(403).json({ success: false, error: progressError });
      }
    }
    if (
      scheduleGate.scheduled
      && !scheduleGate.canUpdateProgress
      && (progressChanged || noteText)
      && !manager
    ) {
      return res.status(403).json({ success: false, error: scheduleGate.reason });
    }
    if (scheduleGate.scheduled && progressChanged) {
      workingFeatures = appendProgressHistory(workingFeatures || {}, {
        at: new Date().toISOString(),
        employeeId: scope.user?.id ?? "",
        employeeName: scope.user?.name ?? req.session?.user?.name ?? "User",
        previous: Number(originalTask.progress ?? 0),
        next: nextProgressNumber,
      });
    }
    const scheduledEvaluation = scheduleGate.scheduled
      ? evaluateScheduledTask({ ...workingTask, features: workingFeatures, progress: nextProgressNumber }, new Date())
      : scheduleGate;
    if (scheduleGate.scheduled) {
      workingFeatures = applyScheduledFeatures(workingFeatures || {}, scheduledEvaluation, new Date());
    }

    const progressNote = noteText ? {
      id: "note-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8),
      text: noteText,
      progress: scheduleGate.scheduled ? nextProgressNumber : Number(progress ?? originalTask.progress ?? 0),
      authorId: scope.user?.id ?? "",
      authorName: scope.user?.name ?? req.session?.user?.name ?? "User",
      authorRole: scope.user?.role ?? req.session?.user?.role ?? "user",
      createdAt: new Date().toISOString(),
    } : null;

    let calculatedProgress = progress;
    let calculatedStatus = status;

    if (Array.isArray(features) && features.length > 0) {
      const doneCount = features.filter((f) => Boolean(f.done || f.completed)).length;
      calculatedProgress = Math.round((doneCount / features.length) * 100);
      if (calculatedProgress === 100 && manager) {
        calculatedStatus = "completed";
      } else if (calculatedProgress > 0) {
        calculatedStatus = "in_progress";
      }
    }

    const normalized = normalizeTaskWriteStatus({
      status: calculatedStatus ?? status,
      progress: calculatedProgress ?? progress,
      deadline: deadline !== undefined ? deadline : originalTask.deadline,
      startDate: startDate !== undefined ? startDate : originalTask.startDate,
      extraTimeMinutes: extraTimeMinutes !== undefined
        ? extraTimeMinutes
        : originalTask.extraTimeMinutes,
      currentStatus: originalTask.status,
      currentProgress: originalTask.progress,
      isManager: manager,
    });

    if (normalized.error && !scheduledEvaluation.scheduled) {
      return res.status(400).json({ success: false, error: normalized.error });
    }

    const writeStatus = scheduledEvaluation.status === "on_hold"
      ? "on_hold"
      : scheduledEvaluation.status === "pending_review"
        ? "pending_review"
        : scheduledEvaluation.scheduled && scheduledEvaluation.status
          ? scheduledEvaluation.status
          : normalized.status;
    const writeProgress = scheduledEvaluation.scheduled
      ? Math.min(100, Math.max(0, nextProgressNumber))
      : normalized.progress;

    if (writeStatus === "completed" && !manager) {
      return res.status(403).json({ success: false, error: "Only a manager can approve and complete a task." });
    }

    // Find siblings (tasks created at the same time with same details)
    let siblings = [];
    if (originalTask.createdAt) {
      const fiveMinutesAgo = new Date(originalTask.createdAt.getTime() - 5 * 60 * 1000);
      const fiveMinutesLater = new Date(originalTask.createdAt.getTime() + 5 * 60 * 1000);
      siblings = await prisma.task.findMany({
        where: {
          description: originalTask.description,
          serviceInformation: originalTask.serviceInformation,
          createdAt: {
            gte: fiveMinutesAgo,
            lte: fiveMinutesLater,
          },
        },
      });
    }

    if (!siblings.length || scheduledEvaluation.scheduled) {
      siblings = [originalTask];
    }

    const requestedAssigneeIds = Array.isArray(assigneeIds) && assigneeIds.length > 0
      ? assigneeIds
      : assgineeId ? [assgineeId] : [originalTask.assgineeId];

    const targetAssigneeIds = Array.from(new Set(requestedAssigneeIds.map(String)));

    // Delete tasks for assignees that were deselected
    const tasksToDelete = siblings.filter(s => !targetAssigneeIds.includes(s.assgineeId));
    for (const t of tasksToDelete) {
      await prisma.task.delete({ where: { id: t.id } });
    }

    const existingAssigneeIds = siblings.filter(s => targetAssigneeIds.includes(s.assgineeId)).map(s => s.assgineeId);
    const newAssigneesToAdd = targetAssigneeIds.filter(id => !existingAssigneeIds.includes(id));

    // Get client task details if associated
    const clientTask = await prisma.clientTask.findFirst({
      where: { taskId: id },
    });

    // Create tasks for newly added assignees
    for (const newAssigneeId of newAssigneesToAdd) {
      const newTaskId = await generateCustomId({ entityTybe: "tasks" });
      const taskData = {
        id: newTaskId,
        description: description ?? originalTask.description,
        status: writeStatus,
        priority: (priority ?? originalTask.priority)?.toLowerCase(),
        department: department ?? originalTask.department ?? "General",
        deadline: deadline !== undefined ? (deadline ? new Date(deadline) : null) : originalTask.deadline,
        extraTimeMinutes: extraTimeMinutes !== undefined ? Math.max(0, Number(extraTimeMinutes) || 0) : originalTask.extraTimeMinutes,
        completedAt: writeStatus === "completed" ? (completedAt ? new Date(completedAt) : new Date()) : null,
        progressUpdatedAt: writeProgress > 0 ? new Date() : null,
        startDate: scheduledEvaluation.scheduled && scheduledEvaluation.startAt
          ? scheduledEvaluation.startAt
          : startDate !== undefined ? (startDate ? new Date(startDate) : null) : originalTask.startDate,
        assgineeId: newAssigneeId,
        supervisor: supervisor ?? originalTask.supervisor ?? "",
        progress: writeProgress,
        serviceInformation: serviceInformation ?? originalTask.serviceInformation ?? "",
        isPersonal: originalTask.isPersonal,
        features: features ?? originalTask.features,
      };

      if (!clientTask?.clientId) {
        const result = await prisma.task.create({ data: taskData });
        void notifyTaskAssignee(result, req.user?.name || req.session?.user?.name || "Management").catch(console.error);
      } else {
        const result = await prisma.$transaction(async (tx) => {
          const task = await tx.task.create({ data: taskData });
          await tx.clientTask.create({
            data: {
              clientId: clientTask.clientId,
              taskId: newTaskId,
            },
          });
          return task;
        });
        void notifyTaskAssignee(result, req.user?.name || req.session?.user?.name || "Management").catch(console.error);
      }
    }

    // Update remaining sibling tasks
    const tasksToUpdate = siblings.filter(s => targetAssigneeIds.includes(s.assgineeId));
    let mainUpdatedTask = null;

    for (const t of tasksToUpdate) {
      const shouldCaptureOriginalDeadline =
        extraTimeMinutes !== undefined &&
        Math.max(0, Number(extraTimeMinutes) || 0) > 0 &&
        !t.originalDeadline;

      const updated = await prisma.task.update({
        where: { id: t.id },
        data: {
          ...(description !== undefined ? { description } : {}),
          status: writeStatus,
          ...(priority !== undefined ? { priority: priority?.toLowerCase() } : {}),
          ...(department !== undefined ? { department } : {}),
          ...(deadline !== undefined
            ? { deadline: deadline ? new Date(deadline) : null }
            : {}),
          ...(extraTimeMinutes !== undefined
            ? { extraTimeMinutes: Math.max(0, Number(extraTimeMinutes) || 0) }
            : {}),
          ...(shouldCaptureOriginalDeadline
            ? { originalDeadline: t.deadline }
            : {}),
          ...(scheduledEvaluation.scheduled
              && scheduledEvaluation.startAt
              && !isDurationBasedProjectTask({ ...t, features: workingFeatures })
            ? { startDate: scheduledEvaluation.startAt }
            : startDate !== undefined
              ? { startDate: startDate ? new Date(startDate) : null }
              : {}),
          ...(supervisor !== undefined ? { supervisor } : {}),
          progress: writeProgress,
          ...(t.progress !== writeProgress ? { progressUpdatedAt: new Date() } : {}),
          ...(writeStatus === "completed"
            ? { completedAt: completedAt ? new Date(completedAt) : (t.completedAt || new Date()) }
            : { completedAt: null }),
          ...(serviceInformation !== undefined ? { serviceInformation } : {}),
          ...(scheduledEvaluation.scheduled
            ? { features: lockHoldFields(originalFeatures, workingFeatures) }
            : features !== undefined && !Array.isArray(features)
              ? { features: lockHoldFields(originalFeatures, features) }
              : features !== undefined
                ? { features }
                : {}),
          ...(progressNote && t.id === id ? { progressNotes: [...(Array.isArray(t.progressNotes) ? t.progressNotes : []), progressNote] } : {}),
        },
        include: {
          user: true,
          transferHistory: {
            include: {
              fromAssignee: { select: { id: true, name: true, portfolioId: true } },
              toAssignee: { select: { id: true, name: true, portfolioId: true } },
              transferredBy: { select: { id: true, name: true } },
            },
            orderBy: { createdAt: "asc" },
          },
        },
      });

      if (t.id === id) {
        mainUpdatedTask = updated;
      }

      if (progressNote && t.id === id) {
        try {
          const noteNotifId = Math.random().toString(36).substring(2, 15);
          const targetUserId = progressNote.authorId === updated.assgineeId
            ? (updated.supervisor || null)
            : updated.assgineeId;

          await prisma.$executeRawUnsafe(
            `INSERT INTO notifications (id, taskId, taskName, assigneeName, deadline, type, userId, isSeen) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            noteNotifId,
            updated.id,
            `Note on ${updated.serviceInformation || updated.description || "Task"}: "${progressNote.text.substring(0, 45)}"`,
            progressNote.authorName || "User",
            updated.deadline || new Date(),
            "task-comment",
            targetUserId || updated.assgineeId,
            0,
          );
        } catch (err) {
          console.error("Failed to create note notification:", err);
        }
      }

      if (t.status !== writeStatus) {
        try {
          const notifId = Math.random().toString(36).substring(2, 15);
          await prisma.$executeRawUnsafe(
            `INSERT INTO notifications (id, taskId, taskName, assigneeName, deadline, type, userId, isSeen) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            notifId,
            updated.id,
            `${(updated.serviceInformation || updated.description || "Task").substring(0, 50)} (${writeStatus.replace("_", " ")})`,
            updated.user?.name || "User",
            updated.deadline || new Date(),
            writeStatus === "in_progress" ? "status-in_progress" : "status-update",
            updated.assgineeId,
            0,
          );
        } catch (err) {
          console.error("Failed to create status notification:", err);
        }
      }
    }

    if (!mainUpdatedTask && tasksToUpdate.length > 0) {
      mainUpdatedTask = tasksToUpdate[0];
    }

    res.json({ success: true, data: mainUpdatedTask });
  } catch (error) {
    console.error("Update Task Error:", error);
    res.status(500).json({ success: false, error: error.message });
  }
};



export const deleteTask = async (req, res) => {
  const { id } = req.params;
  try {
    const scope = getScope(req);
    const existing = await findAccessibleTask(scope, id, { user: true });
    if (!existing) {
      return res.status(404).json({ success: false, error: "Task not found" });
    }
    await prisma.task.delete({ where: { id } });
    res.json({ success: true, message: "Task deleted" });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};

export const getMonthlyGraphData = async (req, res) => {
  const { startDate, endDate } = req.query;
  try {
    const scope = getScope(req);
    const fromDate = startDate ? new Date(startDate) : undefined;
    const toDate = endDate ? new Date(endDate) : undefined;
    if (toDate) toDate.setHours(23, 59, 59, 999);

    const where = mergeWhere(
      { isPersonal: false },
      taskBranchWhere(scope),
      fromDate || toDate ? { createdAt: { gte: fromDate, lte: toDate } } : {},
    );

    const tasks = await prisma.task.findMany({
      where,
      select: { createdAt: true, status: true },
    });

    // Group by "Month Year" string
    const monthMap = new Map();
    const MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

    tasks.forEach((task) => {
      const d = new Date(task.createdAt);
      const key = `${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
      if (!monthMap.has(key)) {
        monthMap.set(key, { month: key, "Registered Tasks": 0, "Completed Tasks": 0, _ts: d.getTime() });
      }
      const entry = monthMap.get(key);
      entry["Registered Tasks"] += 1;
      if (task.status === "completed") {
        entry["Completed Tasks"] += 1;
      }
    });

    // Sort chronologically
    const data = Array.from(monthMap.values())
      .sort((a, b) => a._ts - b._ts)
      .map(({ _ts, ...rest }) => rest);

    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};

export const getYearlyGraphData = async (req, res) => {
  const { startDate, endDate } = req.query;
  try {
    const scope = getScope(req);
    const fromDate = startDate ? new Date(startDate) : undefined;
    const toDate = endDate ? new Date(endDate) : undefined;
    if (toDate) toDate.setHours(23, 59, 59, 999);

    const where = mergeWhere(
      { isPersonal: false },
      taskBranchWhere(scope),
      fromDate || toDate ? { createdAt: { gte: fromDate, lte: toDate } } : {},
    );

    const tasks = await prisma.task.findMany({
      where,
      select: { createdAt: true, status: true },
    });

    // Group by year
    const yearMap = new Map();

    tasks.forEach((task) => {
      const year = String(new Date(task.createdAt).getFullYear());
      if (!yearMap.has(year)) {
        yearMap.set(year, { year, "Registered Tasks": 0, "Completed Tasks": 0 });
      }
      const entry = yearMap.get(year);
      entry["Registered Tasks"] += 1;
      if (task.status === "completed") {
        entry["Completed Tasks"] += 1;
      }
    });

    const data = Array.from(yearMap.values()).sort((a, b) =>
      Number(a.year) - Number(b.year)
    );

    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};

export const getDashboardMetrics = async (req, res) => {
  const { startDate, endDate } = req.query;
  try {
    const scope = getScope(req);
    const fromDate = startDate ? new Date(startDate) : undefined;
    const toDate = endDate ? new Date(endDate) : undefined;
    if (toDate) toDate.setHours(23, 59, 59, 999);

    const dateWhere =
      fromDate || toDate ? { createdAt: { gte: fromDate, lte: toDate } } : {};
    const taskWhere = mergeWhere({ isPersonal: false }, taskBranchWhere(scope), dateWhere);
    const clientWhere = mergeWhere(clientBranchWhere(scope), dateWhere);

    const [totalTasks, completedTasks, pendingTasks, overdueTasks, totalClients] = await Promise.all([
      prisma.task.count({ where: taskWhere }),
      prisma.task.count({ where: mergeWhere(taskWhere, { status: "completed" }) }),
      prisma.task.count({ where: mergeWhere(taskWhere, { status: "pending" }) }),
      prisma.task.count({ where: mergeWhere(taskWhere, { status: "overdue" }) }),
      prisma.client.count({ where: clientWhere }),
    ]);

    res.json({
      success: true,
      data: [
        { title: "Total Tasks", totalTasks },
        { title: "Completed Tasks", totalTasks: completedTasks },
        { title: "In Process Tasks", totallPending: pendingTasks },
        { title: "Overdue Tasks", totalTasks: overdueTasks },
        { title: "Total Clients", totalEarning: totalClients },
      ],
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};

export const getTasksReport = async (req, res) => {
  const { userIdForTaskReport, startDate, endDate } = req.query;
  try {
    const { requestTaskStatusMaintenance } = await import("../../../lib/task-status-maintenance.js");
    requestTaskStatusMaintenance(prisma);
    const scope = getScope(req);
    const from = startDate ? new Date(startDate) : undefined;
    const to = endDate ? new Date(endDate) : undefined;
    const useManagementWhere = [
      "status",
      "taskType",
      "clientId",
      "projectId",
      "serviceId",
      "employeeId",
      "scheduledFrom",
      "scheduledTo",
      "search",
    ].some((key) => req.query[key] && String(req.query[key]) !== "all");

    let where = useManagementWhere
      ? buildManagementTaskWhere(scope, { ...req.query, employeeId: req.query.employeeId || userIdForTaskReport })
      : mergeWhere({ isPersonal: false }, taskBranchWhere(scope), userIdForTaskReport ? { assgineeId: userIdForTaskReport } : {});

    if (from || to) {
      where.createdAt = { ...(where.createdAt || {}), ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) };
    }

    let tasks = await prisma.task.findMany({
      where,
      include: managementTaskInclude,
      orderBy: { createdAt: "desc" },
    });

    const statusFilter = String(req.query.status || "all").toLowerCase();
    const search = req.query.search;
    const scheduledFrom = req.query.scheduledFrom || req.query.scheduled_from || req.query.dateFrom;
    const scheduledTo = req.query.scheduledTo || req.query.scheduled_to || req.query.dateTo;
    const now = new Date();
    if (scheduledFrom || scheduledTo) {
      tasks = filterTasksByScheduledDateRange(tasks, scheduledFrom, scheduledTo);
    }
    if (search) tasks = tasks.filter((task) => taskMatchesManagementSearch(task, search));
    tasks = filterTasksByManagementStatus(tasks, statusFilter, now);

    const employeeId = userIdForTaskReport || req.query.employeeId;
    const user = employeeId ? await prisma.staff.findUnique({ where: { id: String(employeeId) } }) : null;

    const data = {
      meta: {
        userName: user?.name || "All Employees",
        userEmail: user?.email || "",
        period: startDate && endDate ? `From ${startDate} to ${endDate}` : "All Time",
        totalTasks: tasks.length,
        completedTasks: tasks.filter((t) => managementDisplayStatus(t, now) === "completed").length,
        pending: tasks.filter((t) => managementDisplayStatus(t, now) === "pending").length,
        pendingReview: tasks.filter((t) => managementDisplayStatus(t, now) === "pending_review").length,
        overdue: tasks.filter((t) => managementDisplayStatus(t, now) === "overdue").length,
      },
      tasks: tasks.map((t) => ({
        id: t.id,
        description: t.description,
        taskType: t.projectId ? "project" : "standalone",
        project: t.project?.name || "N/A",
        status: managementDisplayStatus(t, now),
        priority: t.priority,
        startDate: t.startDate,
        deadline: t.deadline,
        createdAt: t.createdAt,
        client: t.project?.client?.institution || t.clientTask[0]?.Client?.institution || "N/A",
        progress: t.progress,
      })),
    };

    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
};

function holdActor(scope, req) {
  return {
    userId: scope.user?.id || null,
    userName: scope.user?.name || req.session?.user?.name || "Manager",
  };
}

async function applyHoldChange(scope, taskId, change, actor) {
  const accessible = await findAccessibleTask(scope, taskId, { user: true });
  if (!accessible) return { status: 404, body: { success: false, error: "Task not found" } };
  try {
    const updated = await prisma.$transaction(async (tx) => {
      const task = await tx.task.findFirst({ where: { id: accessible.id } });
      if (!task) {
        const missing = new Error("Task not found");
        missing.statusCode = 404;
        throw missing;
      }
      const outcome = change(task);
      if (!outcome.ok) {
        const rejected = new Error(outcome.error);
        rejected.statusCode = outcome.status || 400;
        throw rejected;
      }
      const now = new Date();
      const nextFeat = objectFeatures(outcome.features) || {};
      const holding = Boolean(nextFeat.holdActive);
      const wasHeld = Boolean(objectFeatures(task.features)?.holdActive);
      const statusForEval = holding
        ? "on_hold"
        : wasHeld
          ? "in_progress"
          : task.status;
      const evaluation = evaluateScheduledTask(
        { ...task, status: statusForEval, features: outcome.features, progress: task.progress },
        now,
      );
      const features = applyScheduledFeatures(outcome.features, evaluation, now);
      const excuseAdded =
        scheduleExcuseEntries(nextFeat).length
        > scheduleExcuseEntries(task.features).length;
      let status = holding ? "on_hold" : excuseAdded ? task.status : "in_progress";
      if (!holding) {
        const evalStatus = excuseAdded ? task.status : "in_progress";
        const life = evaluateTaskLifecycle(
          { ...task, status: evalStatus, features, progress: task.progress },
          now,
        );
        if (life.persistStatus && life.persistStatus !== "on_hold") {
          status = life.persistStatus;
        }
      }
      const nextFeatures = recordStatusTransition(features, task, {
        toStatus: status,
        user: { id: actor?.userId, name: actor?.userName },
        reason: holding
          ? "Task placed on hold"
          : excuseAdded
            ? "Schedule excuse recorded"
            : "Task resumed from hold",
      });
      return tx.task.update({
        where: { id: task.id },
        data: {
          features: nextFeatures,
          status,
        },
      });
    });
    return { status: 200, body: { success: true, data: updated } };
  } catch (error) {
    const status = error.statusCode || 500;
    return { status, body: { success: false, error: error.message } };
  }
}

export const startTask = async (req, res) => {
  const { id } = req.params;
  const scope = getScope(req);
  const userId = scope.user?.id ?? req.session?.user?.id;
  if (!userId) return res.status(401).json({ success: false, error: "Unauthorized" });
  const manager = isScheduleManager(scope.user?.role);

  try {
    const task = await findAccessibleTask(scope, id, { user: true });
    if (!task) return res.status(404).json({ success: false, error: "Task not found" });
    const featuresForStart = objectFeatures(task.features) || {};
    const isStandaloneManual =
      Boolean(featuresForStart.standaloneClientTask) && !isDurationBasedProjectTask(task);
    const canStartDuration =
      isDurationBasedProjectTask(task)
      && (Boolean(featuresForStart.standaloneClientTask) || Boolean(task.projectId) || Boolean(featuresForStart.projectTask));
    if (!canStartDuration && !isStandaloneManual) {
      return res.status(400).json({ success: false, error: "This task cannot be started from the schedule view." });
    }
    if (!manager && task.assgineeId !== userId) {
      return res.status(403).json({ success: false, error: "Only the assigned employee or a manager can start this task." });
    }
    const overdueLock = employeeOverdueViewOnlyError(task, {
      id: userId,
      role: scope.user?.role ?? req.session?.user?.role,
      name: scope.user?.name ?? req.session?.user?.name,
    });
    if (overdueLock) {
      return res.status(403).json({ success: false, error: overdueLock });
    }
    const features = featuresForStart;
    if (durationTaskActualStart(features)) {
      return res.status(400).json({ success: false, error: "This task has already been started." });
    }
    if (String(task.status || "").toLowerCase() === "completed") {
      return res.status(400).json({ success: false, error: "This task is already completed." });
    }
    const now = new Date();
    const nextFeatures = {
      ...features,
      actualStartAt: now.toISOString(),
      projectStatus: "IN_PROGRESS",
    };
    if (
      isDurationBasedProjectTask(task)
      && !featuresForStart.standaloneClientTask
    ) {
      const durationSpec = resolveEstimatedDuration(nextFeatures);
      const expectedFromStart = durationSpec
        ? computeExpectedEndFromAnchor(now, durationSpec, nextFeatures)
        : null;
      if (expectedFromStart) {
        nextFeatures.expectedEndDate = expectedFromStart.expectedEndDate;
        nextFeatures.expectedEndTime = expectedFromStart.expectedEndTime;
        nextFeatures.expectedEndAt = expectedFromStart.expectedEndAt;
      }
    }
    const evaluation = evaluateScheduledTask(
      { ...task, features: nextFeatures, status: "in_progress", progress: Number(task.progress ?? 0) },
      now,
    );
    const updated = await prisma.task.update({
      where: { id: task.id },
      data: {
        status: "in_progress",
        progress: Number(task.progress ?? 0),
        features: applyScheduledFeatures(nextFeatures, evaluation, now),
      },
      include: {
        user: { select: { id: true, name: true, portfolioId: true, image: true, jobTitle: true } },
      },
    });
    return res.json({ success: true, data: updated });
  } catch (error) {
    console.error("startTask error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
};

export const holdTask = async (req, res) => {
  const scope = getScope(req);
  const actor = holdActor(scope, req);
  if (!actor.userId) {
    return res.status(401).json({ success: false, error: "Unauthorized" });
  }
  const accessible = await findAccessibleTask(scope, req.params.id, { user: true });
  if (!accessible) {
    return res.status(404).json({ success: false, error: "Task not found" });
  }
  const role = scope.user?.role ?? req.session?.user?.role;
  if (!canPutTaskOnHold({ id: actor.userId, role }, accessible)) {
    return res.status(403).json({
      success: false,
      error: "Only a manager or the assigned employee can put this task on hold.",
    });
  }
  const overdueLock = employeeOverdueViewOnlyError(accessible, {
    id: actor.userId,
    role,
    name: actor.userName,
  });
  if (overdueLock) {
    return res.status(403).json({ success: false, error: overdueLock });
  }
  const result = await applyHoldChange(scope, req.params.id, (task) => putTaskOnHold(task.features, {
    reason: req.body?.reason,
    userId: actor.userId,
    userName: actor.userName,
    progress: task.progress,
    taskStatus: task.status,
    taskId: task.id,
    now: new Date(),
  }), actor);
  return res.status(result.status).json(result.body);
};

export const resumeTask = async (req, res) => {
  const scope = getScope(req);
  const actor = holdActor(scope, req);
  if (!actor.userId) {
    return res.status(401).json({ success: false, error: "Unauthorized" });
  }
  const accessible = await findAccessibleTask(scope, req.params.id, { user: true });
  if (!accessible) {
    return res.status(404).json({ success: false, error: "Task not found" });
  }
  const role = scope.user?.role ?? req.session?.user?.role;
  if (!canResumeTaskFromHold({ id: actor.userId, role }, accessible)) {
    return res.status(403).json({
      success: false,
      error: "Only a manager or the assigned employee can resume this task.",
    });
  }
  const overdueLock = employeeOverdueViewOnlyError(accessible, {
    id: actor.userId,
    role,
    name: actor.userName,
  });
  if (overdueLock) {
    return res.status(403).json({ success: false, error: overdueLock });
  }
  const result = await applyHoldChange(scope, req.params.id, (task) => resumeTaskHold(task.features, {
    userId: actor.userId,
    userName: actor.userName,
    taskId: task.id,
    now: new Date(),
  }), actor);
  return res.status(result.status).json(result.body);
};

export const excuseTask = async (req, res) => {
  const scope = getScope(req);
  const actor = holdActor(scope, req);
  if (!actor.userId) {
    return res.status(401).json({ success: false, error: "Unauthorized" });
  }
  const accessible = await findAccessibleTask(scope, req.params.id, { user: true });
  if (!accessible) {
    return res.status(404).json({ success: false, error: "Task not found" });
  }
  const role = scope.user?.role ?? req.session?.user?.role;
  if (!canPutTaskOnHold({ id: actor.userId, role }, accessible)) {
    return res.status(403).json({
      success: false,
      error: "Only a manager or the assigned employee can excuse this task.",
    });
  }
  const result = await applyHoldChange(
    scope,
    req.params.id,
    (task) => putScheduleExcuse(task.features, {
      reason: req.body?.reason,
      userId: actor.userId,
      userName: actor.userName,
      manager: isScheduleManager(role),
      taskStatus: task.status,
      progress: task.progress,
      taskStartDate: task.startDate,
      taskDeadline: task.deadline,
      now: new Date(),
    }),
    actor,
  );
  return res.status(result.status).json(result.body);
};

async function notifyReviewer(task, reviewerUserId, type, message) {
  if (!reviewerUserId) return;
  try {
    const notifId = Math.random().toString(36).substring(2, 15);
    await prisma.$executeRawUnsafe(
      `INSERT INTO notifications (id, taskId, taskName, assigneeName, deadline, type, userId, isSeen) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      notifId,
      task.id,
      message.substring(0, 120),
      task.user?.name || "User",
      task.deadline || new Date(),
      type,
      reviewerUserId,
      0,
    );
  } catch (error) {
    console.error("Failed to create review notification:", error);
  }
}

export const submitTaskForReview = async (req, res) => {
  const { id } = req.params;
  const scope = getScope(req);
  const userId = scope.user?.id ?? req.session?.user?.id;
  if (!userId) return res.status(401).json({ success: false, error: "Unauthorized" });

  try {
    const task = await findAccessibleTask(scope, id, { user: true });
    if (!task) return res.status(404).json({ success: false, error: "Task not found" });
    if (task.assgineeId !== userId) {
      return res.status(403).json({ success: false, error: "Only the assignee can submit this task for review." });
    }
    const overdueLock = employeeOverdueViewOnlyError(task, {
      id: userId,
      role: scope.user?.role ?? req.session?.user?.role,
      name: scope.user?.name ?? req.session?.user?.name,
    });
    if (overdueLock) {
      return res.status(403).json({ success: false, error: overdueLock });
    }
    if (String(task.status).toLowerCase() === "pending_review") {
      return res.status(400).json({ success: false, error: "This task is already pending review." });
    }
  if (String(task.status).toLowerCase() === "completed") {
      return res.status(400).json({ success: false, error: "This task is already completed." });
    }
    const progress = Math.min(100, Math.max(0, Number(req.body?.progress ?? task.progress ?? 0)));
    if (progress < 100) {
      return res.status(400).json({ success: false, error: "Set progress to 100% before submitting for review." });
    }

    const gate = evaluateScheduledTask(task, new Date());
    if (gate.scheduled && !gate.canUpdateProgress && gate.status !== "in_progress") {
      return res.status(403).json({ success: false, error: gate.reason || "Cannot submit this task yet." });
    }

    const submissionId = `sub-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const submission = {
      id: submissionId,
      progress: 100,
      notes: String(req.body?.notes || "").trim(),
      attachments: Array.isArray(req.body?.attachments) ? req.body.attachments : [],
      employeeId: userId,
      employeeName: scope.user?.name || req.session?.user?.name || "Employee",
      submittedAt: new Date().toISOString(),
      decision: "pending",
    };

    const appended = appendReviewSubmission(task.features, submission);
    if (appended.error) {
      return res.status(400).json({ success: false, error: appended.error });
    }

    const nextFeatures = recordStatusTransition(appended.features, task, {
      toStatus: "pending_review",
      user: { id: userId, name: submission.employeeName },
      reason: submission.notes || "Submitted for review",
      reviewDecision: "submitted",
    });

    const updated = await prisma.task.update({
      where: { id: task.id },
      data: {
        status: "pending_review",
        progress: 100,
        progressUpdatedAt: new Date(),
        features: nextFeatures,
      },
      include: { user: true },
    });

    const supervisorId = String(task.supervisor || "").trim();
    const reviewerId = supervisorId && supervisorId.length > 20 ? supervisorId : null;
    void notifyReviewer(
      updated,
      reviewerId,
      "task-review",
      `Task submitted for review: ${updated.serviceInformation || updated.description}`,
    );

    return res.json({ success: true, data: updated });
  } catch (error) {
    console.error("submitTaskForReview:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
};

export const approveTask = async (req, res) => {
  const { id } = req.params;
  const scope = getScope(req);
  const actor = scope.user ?? req.session?.user;
  if (!actor?.id) return res.status(401).json({ success: false, error: "Unauthorized" });

  try {
    const task = await findAccessibleTask(scope, id, { user: true });
    if (!task) return res.status(404).json({ success: false, error: "Task not found" });
    if (!canReviewTask(actor, task)) {
      return res.status(403).json({ success: false, error: "You are not authorized to approve this task." });
    }
    if (String(task.status).toLowerCase() !== "pending_review") {
      return res.status(400).json({ success: false, error: "Only tasks pending review can be approved." });
    }

    const settled = settleReviewSubmission(task.features, {
      decision: "approved",
      reviewerId: actor.id,
      reviewerName: actor.name || "Reviewer",
      comments: String(req.body?.comments || "").trim(),
    });
    if (settled.error) return res.status(400).json({ success: false, error: settled.error });

    const now = new Date();
    let nextFeatures = recordStatusTransition(settled.features, task, {
      toStatus: "completed",
      user: { id: actor.id, name: actor.name },
      reason: settled.submission?.notes || "Approved",
      reviewDecision: "approved",
    });

    const approvedAt = now.toISOString();
    const feat = objectFeatures(nextFeatures) || {};
    nextFeatures = {
      ...feat,
      actualCompletedAt: feat.actualCompletedAt || approvedAt,
    };

    const updated = await prisma.task.update({
      where: { id: task.id },
      data: {
        status: "completed",
        progress: 100,
        completedAt: now,
        features: applyScheduledFeatures(nextFeatures, { scheduled: true, status: "completed", projectStatus: "COMPLETED" }, now),
      },
      include: { user: true },
    });

    void notifyReviewer(
      updated,
      updated.assgineeId,
      "task-approved",
      `Your task was approved: ${updated.serviceInformation || updated.description}`,
    );

    return res.json({ success: true, data: updated });
  } catch (error) {
    console.error("approveTask:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
};

export const rejectTask = async (req, res) => {
  const { id } = req.params;
  const scope = getScope(req);
  const actor = scope.user ?? req.session?.user;
  if (!actor?.id) return res.status(401).json({ success: false, error: "Unauthorized" });

  const comments = String(req.body?.comments || req.body?.reason || "").trim();
  if (!comments) {
    return res.status(400).json({ success: false, error: "Revision comments are required when rejecting a submission." });
  }

  try {
    const task = await findAccessibleTask(scope, id, { user: true });
    if (!task) return res.status(404).json({ success: false, error: "Task not found" });
    if (!canReviewTask(actor, task)) {
      return res.status(403).json({ success: false, error: "You are not authorized to reject this task." });
    }
    if (String(task.status).toLowerCase() !== "pending_review") {
      return res.status(400).json({ success: false, error: "Only tasks pending review can be rejected." });
    }

    const settled = settleReviewSubmission(task.features, {
      decision: "rejected",
      reviewerId: actor.id,
      reviewerName: actor.name || "Reviewer",
      comments,
    });
    if (settled.error) return res.status(400).json({ success: false, error: settled.error });

    const grantMinutes = Math.max(0, Number(req.body?.extraTimeMinutes ?? req.body?.additionalMinutes ?? 0) || 0);
    if (grantMinutes < 1) {
      return res.status(400).json({
        success: false,
        error: "Extra revision time (minutes) is required when rejecting. Example: 30 for 30 minutes.",
      });
    }
    const nextExtra = Math.max(0, Number(task.extraTimeMinutes || 0)) + grantMinutes;

    const now = new Date();
    let nextFeatures = recordStatusTransition(settled.features, task, {
      toStatus: "in_progress",
      user: { id: actor.id, name: actor.name },
      reason: comments,
      reviewDecision: "rejected",
    });

    {
      const schedule = { ...(objectFeatures(nextFeatures) || {}) };
      const history = Array.isArray(schedule.scheduleAdjustments) ? schedule.scheduleAdjustments : [];
      const graceUntil = new Date(now.getTime() + grantMinutes * 60_000).toISOString();
      nextFeatures = {
        ...schedule,
        scheduleAdjustments: [
          ...history,
          {
            type: "extra_time_granted",
            minutes: grantMinutes,
            grantedAt: now.toISOString(),
            graceUntil,
            reason: comments,
            grantedById: actor.id,
            grantedByName: actor.name,
            originalDeadline: task.deadline,
            originalExtraMinutes: task.extraTimeMinutes,
          },
        ],
      };
    }

    const submissionProgress = Math.min(
      100,
      Math.max(0, Number(settled.submission?.progress ?? task.progress ?? 0)),
    );

    const draftForEval = {
      ...task,
      status: "in_progress",
      progress: submissionProgress,
      extraTimeMinutes: nextExtra,
      features: nextFeatures,
    };
    const evaluation = evaluateScheduledTask(draftForEval, now);
    const rejectedStatus = "in_progress";
  const rejectedProjectStatus = rejectedStatus === "overdue" ? "OVERDUE" : "IN_PROGRESS";
    let mergedFeatures = applyScheduledFeatures(nextFeatures, {
      ...evaluation,
      status: rejectedStatus,
      projectStatus: rejectedProjectStatus,
    }, now);
    const schedulePayload = { ...(objectFeatures(mergedFeatures) || {}) };
    delete schedulePayload.actualCompletedAt;
    mergedFeatures = schedulePayload;

    const updated = await prisma.task.update({
      where: { id: task.id },
      data: {
        status: rejectedStatus,
        progress: submissionProgress,
        completedAt: null,
        extraTimeMinutes: nextExtra,
        features: mergedFeatures,
      },
      include: { user: true },
    });

    void notifyReviewer(
      updated,
      updated.assgineeId,
      "task-rejected",
      `Your submission needs revisions: ${updated.serviceInformation || updated.description}`,
    );

    return res.json({ success: true, data: updated });
  } catch (error) {
    console.error("rejectTask:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
};

async function notifyAssigneeTransfer({ task, userId, title, type }) {
  if (!userId) return;
  try {
    const notifId = Math.random().toString(36).substring(2, 15);
    await prisma.$executeRawUnsafe(
      `INSERT INTO notifications (id, taskId, taskName, assigneeName, deadline, type, userId, isSeen) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      notifId,
      task.id,
      title.substring(0, 120),
      task.user?.name || "User",
      task.deadline || new Date(),
      type,
      userId,
      0,
    );
  } catch (error) {
    console.error("Failed to create transfer notification:", error);
  }
}

export const transferTask = async (req, res) => {
  const { id } = req.params;
  const scope = getScope(req);
  const actor = {
    id: scope.user?.id ?? req.session?.user?.id,
    name: scope.user?.name ?? req.session?.user?.name,
    role: scope.user?.role ?? req.session?.user?.role,
  };
  if (!actor.id) {
    return res.status(401).json({ success: false, error: "Unauthorized" });
  }

  const toAssigneeId = String(req.body?.assigneeId || req.body?.newAssigneeId || "").trim();
  const reason = String(req.body?.reason || "").trim();
  const note = String(req.body?.note || req.body?.notes || "").trim();

  if (!toAssigneeId) {
    return res.status(400).json({ success: false, error: "New employee is required" });
  }
  if (!reason) {
    return res.status(400).json({ success: false, error: "Transfer reason is required" });
  }
  if (reason.length > 500) {
    return res.status(400).json({ success: false, error: "Reason must be 500 characters or fewer" });
  }

  try {
    const task = await prisma.task.findFirst({
      where: mergeWhere({ id }, taskBranchWhere(scope)),
      select: {
        id: true,
        assgineeId: true,
        status: true,
        progress: true,
        deadline: true,
        startDate: true,
        extraTimeMinutes: true,
        originalDeadline: true,
        completedAt: true,
        description: true,
        serviceInformation: true,
        supervisor: true,
        features: true,
        user: { select: { id: true, name: true, email: true } },
        transferHistory: { orderBy: { createdAt: "asc" } },
      },
    });
    if (!task) {
      return res.status(404).json({ success: false, error: "Task not found" });
    }

    if (!canTransferTask(actor, task)) {
      return res.status(403).json({ success: false, error: "You are not authorized to transfer this task" });
    }
    const overdueLock = employeeOverdueViewOnlyError(task, actor);
    if (overdueLock) {
      return res.status(403).json({ success: false, error: overdueLock });
    }

    if (String(task.status).toLowerCase() === "completed") {
      return res.status(400).json({ success: false, error: "Completed tasks cannot be reassigned" });
    }

    if (task.assgineeId === toAssigneeId) {
      return res.status(400).json({ success: false, error: "Select a different employee than the current assignee" });
    }

    const newAssignee = await prisma.staff.findUnique({
      where: { id: toAssigneeId },
      select: { id: true, name: true, email: true, banned: true, portfolioId: true },
    });
    if (!newAssignee || newAssignee.banned) {
      return res.status(400).json({ success: false, error: "The selected employee is not available for assignment" });
    }
    if (denyIfOutOfScope(res, scope, newAssignee.portfolioId)) return;

    const fromAssigneeId = task.assgineeId;
    const progressAtTransfer = Number(task.progress ?? 0);
    const snapshot = {
      progress: task.progress,
      status: task.status,
      deadline: task.deadline,
      startDate: task.startDate,
      extraTimeMinutes: task.extraTimeMinutes,
      originalDeadline: task.originalDeadline,
      completedAt: task.completedAt,
    };

    const updated = await prisma.$transaction(async (tx) => {
      await tx.taskTransferHistory.create({
        data: {
          taskId: task.id,
          fromAssigneeId,
          toAssigneeId,
          progressAtTransfer,
          deadlineAtTransfer: task.deadline,
          transferredById: actor.id,
          reason,
          note: note || null,
        },
      });

      const row = await tx.task.update({
        where: { id: task.id },
        data: { assgineeId: toAssigneeId },
        include: {
          user: { select: { id: true, name: true, email: true, portfolioId: true } },
          transferHistory: {
            include: {
              fromAssignee: { select: { id: true, name: true } },
              toAssignee: { select: { id: true, name: true } },
              transferredBy: { select: { id: true, name: true } },
            },
            orderBy: { createdAt: "asc" },
          },
        },
      });

      const integrityError = assertTransferPreservesTaskState(snapshot, row);
      if (integrityError) {
        throw new Error(integrityError);
      }
      return row;
    });

    const taskTitle = updated.serviceInformation || updated.description || "Task";
    void notifyAssigneeTransfer({
      task: updated,
      userId: toAssigneeId,
      title: `Task transferred to you: ${taskTitle}`,
      type: "new-assignment",
    });
    void notifyAssigneeTransfer({
      task: { ...updated, user: task.user },
      userId: fromAssigneeId,
      title: `Task transferred away: ${taskTitle}`,
      type: "task-transfer",
    });

    if (newAssignee.email) {
      void sendTaskAssignmentEmail({
        toEmail: newAssignee.email,
        assigneeName: newAssignee.name,
        taskTitle,
        taskDescription: updated.description,
        deadline: updated.deadline,
        creatorName: actor.name || "Management",
      }).catch(console.error);
    }

    return res.json({ success: true, data: updated });
  } catch (error) {
    console.error("transferTask:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
};
