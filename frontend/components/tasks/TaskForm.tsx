"use client";

import { createTask, editTask, holdTask, resumeTask } from "@/lib/apis/taskApi";
import {
  getAllAssignees,
  getTaskFormBranchOptions,
  getTaskFormClientsByBranch,
} from "@/lib/apis/sharedApi";
import { ROUTES, SWR_CACH_KEYS, TASK_PRIORITIES } from "@/lib/constants";
import { btnFormCancel, btnFormSubmit } from "@/lib/dashboard-ui";
import { evaluateScheduledTask, holdSnapshot } from "@/lib/scheduled-task-window";
import { canManageOverdueTask, isEmployeeOverdueViewOnly } from "@/lib/task-overdue-employee";
import { hasTransferHistory, transferProgressFloor } from "@/lib/task-transfer";
import { useNow } from "@/lib/use-now";
import { cn, getTaskStatus, resolveTaskDisplayStatus } from "@/lib/utils";
import { ArrowRightLeft, CheckSquare, Clock, Lock, MessageSquareText, Plus, UserCheck, Users, X } from "lucide-react";
import { CreateTaskSchema, TaskSchema } from "@/lib/validations";
import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useRouter } from "next/navigation";
import { startTransition, useEffect, useState, useTransition, useMemo } from "react";
import { useForm } from "react-hook-form";
import toast from "react-hot-toast";
import useSWR from "swr";
import { useSWRConfig } from "swr";
import { z } from "zod";
import ButtonBuilder from "../Shared/ButtonBuilder";
import { Button } from "../ui/button";

import {
  DatePicker,
  GetSelectItem,
  SelectElement,
  TextInput,
  TextInputWithTaxtArea,
} from "../Shared/FormElements";

import { authClient } from "@/lib/auth-client";
import { TaskPriority, TaskStatus } from "@/lib/schema";
import { Task } from "@/lib/types";
import Loader from "../Shared/Loader";
import StandaloneClientScheduleSection from "./StandaloneClientScheduleSection";
import {
  buildClientSchedulePayload,
  defaultStandaloneClientSchedule,
  featuresFromClientSchedule,
  scheduleStateFromTaskFeatures,
  validateStandaloneClientSchedule,
  type StandaloneClientScheduleState,
} from "@/lib/standalone-client-schedule";
import {
  isGeneralStandaloneDeadlineInPast,
  isScheduleManager,
  zonedInstant,
} from "@/lib/scheduled-task-window";
import { DEFAULT_COMPANY_WORKING_DAYS } from "@/lib/company-working-days";

interface Props {
  formType: "edit" | "create" | "own:edit";
  currentTask?: Task;
  initialData?: any;
  onSuccess?: () => void;
  onCancel?: () => void;
}
type TaskKind = "client" | "general";

function defaultDueDate() {
  return new Date(); // defaults to right now (current time)
}

function extraTimeDate(deadline?: Date, minutes = 0) {
  if (!deadline || minutes <= 0) return undefined;
  return new Date(deadline.getTime() + minutes * 60_000);
}

function formatExtraDuration(totalHours?: number) {
  const totalMinutes = Math.max(0, Math.round(Number(totalHours || 0) * 60));
  if (!totalMinutes) return "No extra time added";
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  return [
    days ? `${days} day${days === 1 ? "" : "s"}` : "",
    hours ? `${hours} hour${hours === 1 ? "" : "s"}` : "",
    minutes ? `${minutes} minute${minutes === 1 ? "" : "s"}` : "",
  ].filter(Boolean).join(" ");
}

export default function TaskForm({
  formType,
  currentTask,
  initialData,
  onSuccess,
  onCancel,
}: Props) {
  const isCreate = formType === "create";
  const formSchema = isCreate ? CreateTaskSchema : TaskSchema;
  type FormValues = z.infer<typeof formSchema>;

  const hasClientInit = currentTask?.institutions && currentTask.institutions.length > 0;
  const initialKind =
    initialData?.taskKind ??
    (currentTask ? (hasClientInit ? "client" : "general") : (initialData?.clientInstitutionId ? "client" : null));

  const [taskKind, setTaskKind] = useState<TaskKind | null>(initialKind);
  const [taskFeatures, setTaskFeatures] = useState<Array<{ id: string; name: string; done: boolean }>>([]);
  const [holdReason, setHoldReason] = useState("");
  const [clientSchedule, setClientSchedule] = useState<StandaloneClientScheduleState>(() =>
    defaultStandaloneClientSchedule(),
  );
  const [clientScheduleError, setClientScheduleError] = useState<string | null>(null);
  const taskOnHold = holdSnapshot(currentTask?.features).active;
  const standaloneClientEditSchedule = !isCreate
    ? scheduleStateFromTaskFeatures(currentTask?.features, currentTask?.startDate)
    : null;

  const {
    handleSubmit,
    register,
    setValue,
    reset,
    getValues,
    watch,
    formState: { errors, touchedFields, submitCount },
  } = useForm<FormValues>({
    defaultValues: {
      taskKind: initialKind ?? undefined,
      taskName: currentTask && !hasClientInit ? (currentTask.serviceInformation || "") : "",
      description: initialData?.description ?? currentTask?.description ?? "",
      assigneeId: initialData?.assigneeId ?? currentTask?.assignedTo?.id ?? "",
      status: taskOnHold ? TaskStatus.on_hold : ((currentTask?.status as TaskStatus) ?? TaskStatus.pending),
      clientInstitutionId: String(initialData?.clientInstitutionId ?? currentTask?.institutions?.[0]?.id ?? ""),
      department: initialData?.department ?? currentTask?.department ?? "",
      priority: currentTask?.priority
        ? (currentTask.priority.charAt(0).toUpperCase() +
          currentTask.priority.slice(1)) as TaskPriority
        : "Normal",
      supervisor: currentTask?.supervisor ?? "",
      startDate: initialData?.startDate
        ? new Date(initialData.startDate)
        : currentTask?.startDate
          ? new Date(currentTask.startDate)
          : defaultDueDate(),
      deadline: initialData?.deadline
        ? new Date(initialData.deadline)
        : currentTask?.deadline
          ? new Date(currentTask.deadline)
          : defaultDueDate(),
      extraTimeHours: Number(currentTask?.extraTimeMinutes ?? 0) / 60,
      progress: currentTask?.progress || 0,
      serviceInformation: initialData?.serviceInformation ?? currentTask?.serviceInformation ?? "",
      completedAt: initialData?.completedAt
        ? new Date(initialData.completedAt)
        : currentTask?.completedAt
          ? new Date(currentTask.completedAt)
          : defaultDueDate(),
    },
    resolver: standardSchemaResolver(formSchema),
    mode: isCreate ? "onSubmit" : "onTouched",
    reValidateMode: "onChange",
  });

  function fieldInvalid(field: any) {
    if (isCreate) return submitCount > 0 && Boolean(errors[field as keyof typeof errors]);
    if (!touchedFields[field as keyof typeof touchedFields] && submitCount === 0) return false;
    return Boolean(errors[field as keyof typeof errors]);
  }

  function fieldMessage(field: any) {
    if (isCreate) return undefined;
    if (!touchedFields[field as keyof typeof touchedFields] && submitCount === 0) return undefined;
    return errors[field as keyof typeof errors]?.message;
  }

  const taskStatus = getTaskStatus(formType);
  const session = authClient.useSession();
  const canEditClientSchedule =
    Boolean(standaloneClientEditSchedule)
    && isScheduleManager(session.data?.user?.role as string | undefined);
  const showBranchFields = formType !== "own:edit";

  const { data: branchOptionsRes } = useSWR(
    showBranchFields ? "task-form-portfolios" : null,
    getTaskFormBranchOptions,
  );
  const branchOptions = branchOptionsRes?.data?.portfolios ?? [];
  const singleBranch = branchOptionsRes?.data?.singleBranch ?? false;

  const editBranchId =
    currentTask?.assignedTo?.portfolioId != null
      ? String(currentTask.assignedTo.portfolioId)
      : (currentTask as any)?.user?.portfolioId != null
        ? String((currentTask as any).user.portfolioId)
        : (currentTask as any)?.portfolioId != null
          ? String((currentTask as any).portfolioId)
          : "";

  const defaultBranchId = branchOptionsRes?.data?.defaultBranchId ?? "";
  const [selectedBranchId, setSelectedBranchId] = useState(() => editBranchId || (isCreate ? defaultBranchId : ""));

  // Dynamic portfolio colors based on the currently selected branch
  // (must be AFTER selectedBranchId useState to avoid TDZ)
  const selectedBranch = branchOptions.find((p: any) => String(p.id) === String(selectedBranchId));
  const formPrimaryColor: string = (selectedBranch as any)?.primaryColor ?? "var(--portfolio-primary)";
  const formSecondaryColor: string = (selectedBranch as any)?.secondaryColor ?? "var(--portfolio-secondary)";

  // Auto-select the user's portfolio as soon as branch options are available
  useEffect(() => {
    if (!showBranchFields) return;

    const availablePortfolios = branchOptionsRes?.data?.portfolios ?? [];
    if (!availablePortfolios.length) return;

    const editBranchIsAvailable = availablePortfolios.some(
      (portfolio) => String(portfolio.id) === editBranchId,
    );

    if (editBranchId && editBranchIsAvailable) {
      setSelectedBranchId(editBranchId);
      return;
    }

    const defaultId = branchOptionsRes?.data?.defaultBranchId;
    if (defaultId) {
      const isCurrentValid = availablePortfolios.some(
        (portfolio) => String(portfolio.id) === String(selectedBranchId),
      );
      if (!selectedBranchId || !isCurrentValid) {
        setSelectedBranchId(defaultId);
      }
    }
  }, [showBranchFields, editBranchId, branchOptionsRes?.data, selectedBranchId]);

  const { data: assigneesRes } = useSWR(
    selectedBranchId ? ["task-form-assignees", selectedBranchId, formType] : null,
    () =>
      getAllAssignees({
        portfolioId: selectedBranchId,
        ownAssigned: formType === "own:edit",
      }),
  );
  const EMPTY_ASSIGNEES = useMemo(() => [], []);
  const assignees = assigneesRes?.data ?? EMPTY_ASSIGNEES;

  const selectedBranchName =
    branchOptions.find((portfolio) => String(portfolio.id) === String(selectedBranchId))?.name ?? "";

  const {
    data: branchClientsRes,
    error: branchClientsError,
    isLoading: branchClientsLoading,
  } = useSWR(
    isCreate && selectedBranchId
      ? ["task-form-clients", selectedBranchId]
      : null,
    () => getTaskFormClientsByBranch(selectedBranchId),
  );
  const branchClients = branchClientsRes?.success === false ? [] : (branchClientsRes?.data ?? []);
  const branchClientsLoadFailed = Boolean(branchClientsError) || branchClientsRes?.success === false;
  const EMPTY_PENDING_SERVICES = useMemo(() => [], []);

  const currentUserId = session.data?.user?.id;

  const [selectedAssigneeIds, setSelectedAssigneeIds] = useState<string[]>(() => {
    if (currentTask?.assignedTo?.id) return [String(currentTask.assignedTo.id)];
    if (initialData?.assigneeId) return [String(initialData.assigneeId)];
    return [];
  });

  const startDateValue = watch("startDate");
  const deadlineValue = watch("deadline");
  const extraTimeHoursValue = watch("extraTimeHours");
  const [extraTimeUntil, setExtraTimeUntil] = useState<Date | undefined>(() =>
    extraTimeDate(
      currentTask?.deadline ? new Date(currentTask.deadline) : undefined,
      Number(currentTask?.extraTimeMinutes ?? 0),
    ),
  );

  function toggleAssignee(id: string) {
    const targetId = String(id);
    setSelectedAssigneeIds((prev) => {
      let next: string[];
      if (prev.includes(targetId)) {
        next = prev.filter((i) => i !== targetId);
      } else {
        next = [...prev, targetId];
      }
      setValue("assigneeId", next[0] || "", { shouldValidate: true });
      return next;
    });
  }

  const [transiton, setStartTransition] = useTransition();
  const now = useNow();
  const scheduleGate = evaluateScheduledTask(currentTask, now);
  const scheduleLocked = scheduleGate.scheduled && !scheduleGate.canUpdateProgress;
  const taskActor = {
    id: currentUserId,
    role: session.data?.user?.role,
    name: session.data?.user?.name,
  };
  const router = useRouter();
  const { mutate } = useSWRConfig();
  const isModal = Boolean(onSuccess || onCancel);

  const watchInstitutionId = watch("clientInstitutionId");
  const watchTaskName = watch("taskName");

  function handleTaskKindChange(kind: TaskKind) {
    setTaskKind(kind);
    setValue("taskKind", kind, { shouldValidate: false });
    setValue("clientInstitutionId", "", { shouldValidate: false });
    setValue("serviceInformation", "", { shouldValidate: false });
    setValue("taskName", "", { shouldValidate: false });
    setValue("description", "", { shouldValidate: false });
    setValue("assigneeId", "", { shouldValidate: false });
    setClientScheduleError(null);
    if (kind === "client") {
      setClientSchedule(defaultStandaloneClientSchedule());
      setTaskFeatures([]);
    }
  }

  const watchServiceInformation = watch("serviceInformation");
  const selectedClient = branchClients.find(
    (client) => client.id === watchInstitutionId,
  );
  const pendingServiceOptions = selectedClient?.pendingServices ?? EMPTY_PENDING_SERVICES;
  const watchAssingneeId = watch("assigneeId");
  const isAssignee = String(currentUserId) === String(watchAssingneeId);
  const assigneeOverdueLocked = Boolean(
    currentTask
    && isAssignee
    && isEmployeeOverdueViewOnly(currentTask, taskActor, now),
  );

  const watchedPriority = watch("priority");
  const watchedStatus = watch("status");
  const watchedProgress = watch("progress");
  const completedAtValue = watch("completedAt");
  const watchedDeadline = watch("deadline");

  const isDeadlinePast = watchedDeadline
    ? new Date(watchedDeadline).getTime() < Date.now()
    : false;
  const generalHistoricalAutoComplete =
    isCreate
    && taskKind === "general"
    && Boolean(watchedDeadline)
    && isGeneralStandaloneDeadlineInPast(watchedDeadline, now);

  useEffect(() => {
    const fromTask = scheduleStateFromTaskFeatures(currentTask?.features, currentTask?.startDate);
    if (fromTask) setClientSchedule(fromTask);
  }, [currentTask?.id, currentTask?.features, currentTask?.startDate]);

  useEffect(() => {
    if (!isCreate) return;
    if (watchedStatus === TaskStatus.completed && Number(watchedProgress) !== 100) {
      setValue("progress", 100, { shouldValidate: true });
    }
  }, [isCreate, watchedStatus, watchedProgress, setValue]);

  useEffect(() => {
    if (formType === "create") return;
    if (watchedStatus === TaskStatus.completed) {
      if (getValues("progress") !== 100) {
        setValue("progress", 100, { shouldValidate: true });
      }
    }
  }, [formType, watchedStatus, setValue, getValues]);


  useEffect(() => {
    if (!isCreate) return;
    if (!watchInstitutionId || !pendingServiceOptions.length) return;

    const currentVal = getValues("serviceInformation");
    const exactMatch = pendingServiceOptions.find((s) => s.label === currentVal);

    if (!currentVal || !exactMatch) {
      const searchTarget = (initialData?.serviceInformation || "").toLowerCase();
      const partialMatch = pendingServiceOptions.find(
        (s) =>
          (searchTarget && s.label.toLowerCase().includes(searchTarget)) ||
          (searchTarget && s.serviceName.toLowerCase().includes(searchTarget)) ||
          (searchTarget && searchTarget.includes(s.serviceName.toLowerCase())),
      );

      const autoSelected = partialMatch ? partialMatch.label : pendingServiceOptions[0].label;
      setValue("serviceInformation", autoSelected, {
        shouldValidate: true,
        shouldTouch: true,
      });
    }
  }, [isCreate, watchInstitutionId, pendingServiceOptions, initialData, getValues, setValue]);

  useEffect(() => {
    if (!isCreate || taskKind === "client") return;
    if (!watchServiceInformation || !pendingServiceOptions.length) {
      if (taskFeatures.length > 0) {
        setTaskFeatures([]);
      }
      return;
    }
    const matchedService = pendingServiceOptions.find(
      (s) => s.label === watchServiceInformation,
    );
    if (matchedService?.features?.length) {
      setTaskFeatures(
        matchedService.features.map((f, i) => ({
          id: String(i),
          name: f,
          done: false,
        })),
      );
    } else {
      if (taskFeatures.length > 0) {
        setTaskFeatures([]);
      }
    }
  }, [isCreate, taskKind, watchServiceInformation, pendingServiceOptions]);

  useEffect(() => {
    if (!currentTask?.features) return;
    const isClientTask =
      (currentTask.institutions && currentTask.institutions.length > 0)
      || taskKind === "client";
    if (isClientTask) {
      setTaskFeatures([]);
      return;
    }
    if (Array.isArray(currentTask.features)) {
      setTaskFeatures(
        currentTask.features.map((f: any, i: number) => ({
          id: String(f.id ?? i),
          name: f.name ?? String(f),
          done: Boolean(f.done || f.completed),
        })),
      );
      return;
    }
    const deliverables = (currentTask.features as { deliverables?: unknown }).deliverables;
    if (Array.isArray(deliverables)) {
      setTaskFeatures(
        deliverables.map((f: any, i: number) => ({
          id: String(f.id ?? i),
          name: f.name ?? String(f),
          done: Boolean(f.done || f.completed),
        })),
      );
    }
  }, [currentTask, taskKind]);

  function toggleFeatureDone(index: number, isDone: boolean) {
    const updated = [...taskFeatures];
    updated[index] = { ...updated[index], done: isDone };
    setTaskFeatures(updated);

    if (updated.length > 0) {
      const doneCount = updated.filter((f) => f.done).length;
      const newProgress = Math.round((doneCount / updated.length) * 100);
      setValue("progress", newProgress, { shouldValidate: true });
      if (taskKind !== "client" && newProgress > 0 && watchedStatus === TaskStatus.pending) {
        setValue("status", TaskStatus.in_progress, { shouldValidate: true });
      }
    }
  }

  useEffect(() => {
    if (currentTask) {
      const currentDeadline = currentTask.deadline ? new Date(currentTask.deadline) : defaultDueDate();
      setExtraTimeUntil(extraTimeDate(currentDeadline, Number(currentTask.extraTimeMinutes ?? 0)));
      const isClient = currentTask.institutions && currentTask.institutions.length > 0;
      const targetAssigneeId = String(
        currentTask.assignedTo?.id ??
        (currentTask as any)?.assgineeId ??
        (currentTask as any)?.user?.id ??
        "",
      );
      
      const siblingIds = (currentTask as any).siblings?.map((s: any) => String(s.assgineeId)) || [targetAssigneeId];
      setSelectedAssigneeIds(siblingIds);

      setTaskKind(isClient ? "client" : "general");
      reset({
        taskKind: isClient ? "client" : "general",
        taskName: !isClient ? (currentTask.serviceInformation || "") : "",
        description: currentTask.description,
        assigneeId: targetAssigneeId,
        status: currentTask.status.toLowerCase() as TaskStatus,
        clientInstitutionId: String(currentTask.institutions?.[0]?.id || ""),
        department: currentTask.department,
        priority: (currentTask.priority.charAt(0).toUpperCase() +
          currentTask.priority.slice(1)) as TaskPriority,
        supervisor: currentTask.supervisor,
        startDate: currentTask.startDate ? new Date(currentTask.startDate) : defaultDueDate(),
        deadline: currentTask.deadline
          ? new Date(currentTask.deadline)
          : defaultDueDate(),
        extraTimeHours: Number(currentTask.extraTimeMinutes ?? 0) / 60,
        progress: currentTask.progress || 0,
        serviceInformation: currentTask.serviceInformation || "",
        completedAt: currentTask.completedAt ? new Date(currentTask.completedAt) : defaultDueDate(),
      });
    }
  }, [currentTask, reset]);

  useEffect(() => {
    if (!isCreate && currentTask) {
      const targetAssigneeId = String(
        currentTask.assignedTo?.id ??
        (currentTask as any)?.assgineeId ??
        (currentTask as any)?.user?.id ??
        "",
      );
      if (targetAssigneeId && getValues("assigneeId") !== targetAssigneeId) {
        setValue("assigneeId", targetAssigneeId, { shouldValidate: true });
      }
    }
  }, [isCreate, currentTask, assignees, getValues, setValue]);

  function refreshTasksList() {
    mutate(SWR_CACH_KEYS.tasks.key);
    mutate(SWR_CACH_KEYS.myTasks.key);
    mutate(SWR_CACH_KEYS.myTasksList.key);
    mutate(SWR_CACH_KEYS.myTasksToday.key);
    mutate(SWR_CACH_KEYS.myTasksBoard.key);
    mutate(
      (key) =>
        (typeof key === "string" && (key.includes("dashboard") || key.includes("task"))) ||
        (Array.isArray(key) && (String(key[0]).includes("dashboard") || String(key[0]).includes("task"))),
      undefined,
      { revalidate: true },
    );
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("task-updated"));
      localStorage.setItem("deero-task-updated", String(Date.now()));
    }
  }

  function handleSubmitForm(data: FormValues) {
    const taskId = currentTask?.id;
    if (!isCreate && !taskId) {
      toast.error("Task data is not loaded yet");
      return;
    }

    if (showBranchFields && !selectedBranchId) {
      toast.error("Please select a portfolio first");
      return;
    }

    if (formType === "create") {
      const createData = data as z.infer<typeof CreateTaskSchema>;
      const isGeneral = createData.taskKind === "general";
      if (!isGeneral) {
        const scheduleErr = validateStandaloneClientSchedule(clientSchedule);
        if (scheduleErr) {
          setClientScheduleError(scheduleErr);
          toast.error(scheduleErr);
          return;
        }
        setClientScheduleError(null);
      }
      const targetAssignees = selectedAssigneeIds.length > 0 ? selectedAssigneeIds : [createData.assigneeId];
      setStartTransition(async () => {
          const clientObj = branchClients.find((c) => String(c.id) === String(createData.clientInstitutionId));
          const clientName = clientObj?.institution ?? "";
          const taskOrService = createData.taskName
            ? (createData.serviceInformation ? `${createData.serviceInformation} - ${createData.taskName}` : createData.taskName)
            : (createData.serviceInformation || "");
          const finalServiceInfo = isGeneral
            ? createData.taskName
            : (clientName ? `${clientName} - ${taskOrService}` : taskOrService);

          const result = await createTask({
            clientId: isGeneral ? undefined : createData.clientInstitutionId,
            serviceInformation: finalServiceInfo,
            assgineeId: targetAssignees[0],
            assigneeIds: targetAssignees,
            description: createData.description,
            status: TaskStatus.pending,
            department: createData.department,
            priority: createData.priority,
            supervisor: createData.supervisor?.trim() || "",
            startDate: isGeneral ? (createData.startDate ?? null) : null,
            deadline: isGeneral ? (createData.deadline ?? null) : null,
            extraTimeMinutes: Math.round(Number(createData.extraTimeHours ?? 0) * 60),
            progress: isGeneral && createData.status === TaskStatus.completed
              ? 100
              : Number(createData.progress ?? 0),
            completedAt:
              isGeneral && createData.status === TaskStatus.completed
                ? (createData.completedAt ?? new Date())
                : null,
            isPersonal: false,
            features: isGeneral && taskFeatures.length ? taskFeatures : undefined,
            clientSchedule: isGeneral ? undefined : buildClientSchedulePayload(clientSchedule),
            schedule: isGeneral
              ? undefined
              : {
                  workingDays: clientSchedule.workingDays?.length
                    ? clientSchedule.workingDays
                    : [...DEFAULT_COMPANY_WORKING_DAYS],
                  holidays: clientSchedule.holidays ?? [],
                  hours: clientSchedule.companyWorkingHours,
                },
          });
        if (result?.success) {
          const createdCount = Number((result as { meta?: { count?: number } })?.meta?.count);
          toast.success(
            createdCount > 1
              ? `Created ${createdCount} scheduled tasks.`
              : "Successfully created task.",
          );
          refreshTasksList();
          // Reset form state so next creation starts clean
          reset({
            taskKind: undefined,
            taskName: "",
            description: "",
            assigneeId: "",
            status: TaskStatus.pending,
            clientInstitutionId: "",
            department: "",
            priority: "Normal" as TaskPriority,
            supervisor: "",
            startDate: defaultDueDate(),
            deadline: defaultDueDate(),
            extraTimeHours: 0,
            progress: 0,
            serviceInformation: "",
            completedAt: defaultDueDate(),
          });
          setExtraTimeUntil(undefined);
          setTaskKind(null);
          setTaskFeatures([]);
          setClientSchedule(defaultStandaloneClientSchedule());
          setClientScheduleError(null);
          setSelectedAssigneeIds([]);
          // Re-apply the user's default portfolio so next creation is pre-selected
          const defaultId = branchOptionsRes?.data?.defaultBranchId;
          if (defaultId) setSelectedBranchId(defaultId);
          if (onSuccess) return onSuccess();
          return router.push(ROUTES.tasks);
        }
        toast.error(result?.errors?.message || "Failed to created Task");
      });
    } else if (formType === "edit") {
      if (canEditClientSchedule) {
        const scheduleErr = validateStandaloneClientSchedule(clientSchedule);
        if (scheduleErr) {
          setClientScheduleError(scheduleErr);
          toast.error(scheduleErr);
          return;
        }
        setClientScheduleError(null);
      }
      if (data.status === TaskStatus.on_hold && !taskOnHold && !holdReason.trim()) {
        toast.error("A reason is required to put this task on hold");
        return;
      }
      startTransition(async () => {
        if (data.status === TaskStatus.on_hold && !taskOnHold) {
          const held = await holdTask(String(taskId), holdReason.trim());
          if (!held.success) {
            toast.error(held.errors?.message || "Could not put the task on hold");
            return;
          }
        } else if (data.status !== TaskStatus.on_hold && taskOnHold) {
          const resumed = await resumeTask(String(taskId));
          if (!resumed.success) {
            toast.error(resumed.errors?.message || "Could not resume the task");
            return;
          }
        }
        const existingFeatures =
          currentTask?.features && typeof currentTask.features === "object" && !Array.isArray(currentTask.features)
            ? (currentTask.features as Record<string, unknown>)
            : null;
        const scheduledFeatures =
          canEditClientSchedule
            ? featuresFromClientSchedule(clientSchedule, existingFeatures)
            : null;
        const editFeaturesPayload = scheduledFeatures
          ?? (taskFeatures.length ? taskFeatures : undefined);
        const scheduleStartInstant =
          scheduledFeatures && canEditClientSchedule
            ? zonedInstant(clientSchedule.scheduledDate, clientSchedule.startTime)
            : null;

        const result = await editTask({
          taskId,
          startDate: scheduleStartInstant ?? data.startDate,
          deadline: data.deadline,
          extraTimeMinutes: Math.round(Number(data.extraTimeHours ?? 0) * 60),
          status: data.status === TaskStatus.on_hold ? (currentTask?.status || TaskStatus.in_progress) : data.status,
          assgineeId: selectedAssigneeIds[0] || data.assigneeId,
          assigneeIds: selectedAssigneeIds,
          description: data.description,
          department: data.department,
          priority: data.priority,
          supervisor: data.supervisor,
          progress: data.progress,
          completedAt: data.status === TaskStatus.completed ? (data.completedAt ?? new Date()) : null,
          serviceInformation: data.serviceInformation,
          ...(editFeaturesPayload ? { features: editFeaturesPayload } : {}),
        });
        if (result.success) {
          toast.success(data.status === TaskStatus.on_hold ? "Task put on hold" : "Successfully Edited Task");
          refreshTasksList();
          if (onSuccess) return onSuccess();
          return router.push(ROUTES.tasks);
        }
        toast.error(result.errors?.message || "OOh! Failed to edit the task");
      });
    } else if (formType === "own:edit") {
      startTransition(async () => {
        const result = await editTask({
          ownEdit: true,
          taskId,
          deadline: data.deadline,
          extraTimeMinutes: Math.round(Number(data.extraTimeHours ?? 0) * 60),
          status: data.status === TaskStatus.on_hold ? (currentTask?.status || TaskStatus.in_progress) : data.status,
          assgineeId: data.assigneeId,
          description: data.description,
          department: data.department,
          priority: data.priority,
          supervisor: data.supervisor,
          progress: data.progress,
          completedAt: data.status === TaskStatus.completed ? (data.completedAt ?? new Date()) : null,
          serviceInformation: data.serviceInformation,
        });
        if (result.success) {
          toast.success("Successfully Edited Task");
          refreshTasksList();
          if (onSuccess) return onSuccess();
          return router.push(ROUTES.tasks);
        }
        toast.error(result.errors?.message || "OOh! Failed to edit the task");
      });
    }
  }

  return (
    <form
      onSubmit={handleSubmit(handleSubmitForm)}
      className={cn(
        "flex w-full flex-col",
        isModal ? "min-h-0 flex-1 overflow-hidden" : "flex-wrap gap-[20px]",
      )}
    >
      <div
        className={cn(
          "flex w-full flex-col",
          isModal
            ? "min-h-0 flex-1 gap-5 overflow-y-auto px-6 pt-5 pb-6"
            : "flex-wrap gap-[20px]",
        )}
      >
        {showBranchFields && (
          <SelectElement
            labelText="Select Portfolio"
            placeholder="Select portfolio first"
            value={selectedBranchName}
            disbaleSelect={transiton || singleBranch}
            compact={isModal}
            elementRenderer={() =>
              branchOptions.map((portfolio) => (
                <GetSelectItem key={portfolio.id} value={portfolio.name} label={portfolio.name} />
              ))
            }
            onChange={(value) => {
              const portfolio = branchOptions.find((item) => item.name === value);
              const nextBranchId = portfolio?.id ?? "";
              if (String(nextBranchId) === String(selectedBranchId)) return;
              setSelectedBranchId(nextBranchId);
              setValue("assigneeId", "", { shouldValidate: false });
              if (isCreate) {
                setTaskKind(null);
                setValue("taskKind", undefined, { shouldValidate: false });
                setValue("clientInstitutionId", "", { shouldValidate: false });
                setValue("serviceInformation", "", { shouldValidate: false });
                setValue("taskName", "", { shouldValidate: false });
              }
            }}
          />
        )}

        {isCreate && selectedBranchId && (
          <div className="w-full max-w-[min(800px,100%)] space-y-3">
            <p className="text-sm font-medium text-zinc-700">Task type</p>
            <div
              className={cn(
                "flex flex-wrap gap-2 rounded-md",
                fieldInvalid("taskKind") && "ring-2 ring-red-500",
              )}
            >
              <button
                type="button"
                className={cn(
                  "h-9 px-4 rounded-lg text-sm font-semibold transition-all border",
                  taskKind === "client"
                    ? "text-white shadow-sm"
                    : "bg-white text-zinc-700 border-zinc-300 hover:bg-zinc-50",
                )}
                style={taskKind === "client" ? { backgroundColor: formPrimaryColor, borderColor: formPrimaryColor } : undefined}
                onClick={() => handleTaskKindChange("client")}
              >
                Client task
              </button>
              <button
                type="button"
                className={cn(
                  "h-9 px-4 rounded-lg text-sm font-semibold transition-all border",
                  taskKind === "general"
                    ? "text-white shadow-sm"
                    : "bg-white text-zinc-700 border-zinc-300 hover:bg-zinc-50",
                )}
                style={taskKind === "general" ? { backgroundColor: formPrimaryColor, borderColor: formPrimaryColor } : undefined}
                onClick={() => handleTaskKindChange("general")}
              >
                General task
              </button>
            </div>
          </div>
        )}

        {isCreate && taskKind === "client" && (
          <>
            <SelectElement
              labelText="Select Client"
              placeholder={
                branchClientsLoading
                  ? "Loading clients…"
                  : branchClientsLoadFailed
                    ? "Could not load clients"
                    : branchClients.length
                      ? "Select client"
                      : "No active clients found"
              }
              defaultValue={watchInstitutionId}
              disbaleSelect={
                transiton || branchClientsLoading || branchClientsLoadFailed || !branchClients.length
              }
              errorMessage={fieldMessage("clientInstitutionId")}
              invalid={fieldInvalid("clientInstitutionId")}
              compact={isModal}
              elementRenderer={() =>
                branchClients.map(({ institution, id }) => (
                  <GetSelectItem
                    key={id}
                    value={String(id)}
                    label={institution}
                  />
                ))
              }
              onChange={(value) => {
                setValue("clientInstitutionId", value, {
                  shouldValidate: true,
                  shouldTouch: true,
                });
                setValue("serviceInformation", "", { shouldValidate: false });
              }}
            />
            {branchClientsLoadFailed && !branchClientsLoading ? (
              <p className="text-sm text-red-600">
                {branchClientsRes?.errors?.message ?? "Failed to load clients. Refresh and try again."}
              </p>
            ) : null}
            <SelectElement
              labelText="Select Service"
              placeholder={
                !watchInstitutionId
                  ? "Select client first"
                  : pendingServiceOptions.length
                    ? "Select service"
                    : "No services in Services Management for this portfolio"
              }
              value={watchServiceInformation}
              defaultValue={watchServiceInformation}
              disbaleSelect={
                transiton || !watchInstitutionId || !pendingServiceOptions.length
              }
              errorMessage={fieldMessage("serviceInformation")}
              invalid={fieldInvalid("serviceInformation")}
              compact={isModal}
              elementRenderer={() =>
                pendingServiceOptions.map((service) => (
                  <GetSelectItem
                    key={`${service.source ?? "x"}-${service.agreementId ?? ""}-${service.projectId ?? ""}-${service.serviceId ?? ""}-${service.subServiceId ?? ""}-${service.label}`}
                    value={service.label}
                    label={service.label}
                  />
                ))
              }
              onChange={(value) => {
                setValue("serviceInformation", value, {
                  shouldValidate: true,
                  shouldTouch: true,
                });
              }}
            />
            {watchInstitutionId && !pendingServiceOptions.length ? (
              <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                No active services are set up for portfolio &quot;{selectedBranchName}&quot;. Add services in
                Services Management, link them on a client project, or add a client service agreement, then refresh.
              </p>
            ) : null}
          </>
        )}

        {taskFeatures.length > 0 && taskKind !== "client" && (
          <div className="w-full rounded-xl border border-indigo-100 bg-indigo-50/40 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <CheckSquare className="size-4 text-indigo-600" />
                <p className="text-xs font-bold uppercase tracking-wider text-indigo-900">
                  Service Deliverables & Features
                </p>
              </div>
              <span className="text-xs font-semibold text-indigo-700">
                {taskFeatures.filter((f) => f.done).length} / {taskFeatures.length} Done ({taskFeatures.length ? Math.round((taskFeatures.filter((f) => f.done).length / taskFeatures.length) * 100) : 0}%)
              </span>
            </div>

            <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
              {taskFeatures.map((feat, idx) => (
                <label
                  key={feat.id || idx}
                  className={cn(
                    "flex items-center justify-between p-2.5 rounded-lg border text-xs cursor-pointer transition-all",
                    feat.done
                      ? "bg-emerald-50 border-emerald-200 text-emerald-900 font-medium"
                      : "bg-white border-zinc-200 text-zinc-700 hover:border-indigo-300",
                  )}
                >
                  <div className="flex items-center gap-2.5">
                    <input
                      type="checkbox"
                      checked={Boolean(feat.done)}
                      onChange={(e) => toggleFeatureDone(idx, e.target.checked)}
                      className="size-4 rounded border-zinc-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    <span>{feat.name}</span>
                  </div>
                  {feat.done && (
                    <span className="text-[10px] font-bold text-emerald-700 uppercase bg-emerald-100 px-2 py-0.5 rounded-full">
                      Done ✓
                    </span>
                  )}
                </label>
              ))}
            </div>
          </div>
        )}

        {isCreate && taskKind && (
          <TextInput
            labelId="taskName"
            labelText="Task Name"
            placeholder={taskKind === "client" ? "Enter task name for this client work" : "Enter task name"}
            defaultValue={watchTaskName}
            otherProps={{ ...register("taskName") }}
            disbaled={transiton}
            errorMessage={fieldMessage("taskName")}
            invalid={fieldInvalid("taskName")}
            compact={isModal}
          />
        )}

        {((isCreate && taskKind === "client") || canEditClientSchedule) && (
          <StandaloneClientScheduleSection
            value={clientSchedule}
            onChange={(next) => {
              setClientSchedule(next);
              if (clientScheduleError) setClientScheduleError(null);
            }}
            primaryColor={formPrimaryColor}
            compact={isModal}
            error={clientScheduleError}
          />
        )}

        {!isCreate && (
          <TextInput
            labelId="serviceInformation"
            labelText="Service Information"
            placeholder="Enter service information"
            defaultValue={currentTask?.serviceInformation}
            otherProps={{ ...register("serviceInformation") }}
            disbaled={transiton || formType === "own:edit"}
            errorMessage={fieldMessage("serviceInformation")}
            invalid={fieldInvalid("serviceInformation")}
            compact={isModal}
          />
        )}

        {(!isCreate || taskKind) && (
          <>
            {/* Multi-Assignee Selection */}
            <div className="w-full space-y-2 rounded-xl border border-zinc-200 bg-zinc-50/60 p-3.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Users className="size-4" style={{ color: formPrimaryColor }} />
                  <label className="text-xs font-bold uppercase tracking-wider text-zinc-700">
                    Assigned Staff
                  </label>
                </div>
                <span
                  className="text-xs font-semibold px-2.5 py-0.5 rounded-full border"
                  style={{
                    color: formPrimaryColor,
                    backgroundColor: `color-mix(in srgb, ${formPrimaryColor} 10%, white)`,
                    borderColor: `color-mix(in srgb, ${formPrimaryColor} 25%, white)`,
                  }}
                >
                  {selectedAssigneeIds.length} Selected
                </span>
              </div>

              {/* Selected Assignees Chips */}
              <div className="flex flex-wrap gap-1.5 min-h-[36px] items-center p-1.5 rounded-lg border border-zinc-200 bg-white shadow-inner">
                {selectedAssigneeIds.length === 0 ? (
                  <span className="text-xs text-zinc-400 italic px-1">No staff selected yet</span>
                ) : (
                  selectedAssigneeIds.map((id) => {
                    const staffMember = assignees.find((a) => String(a.id) === String(id));
                    const name = staffMember?.name || id;
                    return (
                      <span
                        key={id}
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-white text-xs font-medium shadow-sm transition-all"
                        style={{ backgroundColor: formPrimaryColor }}
                      >
                        <UserCheck className="size-3 opacity-70" />
                        {name}
                        {(isCreate || formType === "edit") && (
                          <button
                            type="button"
                            onClick={() => toggleAssignee(id)}
                            className="hover:opacity-70 font-bold ml-1 text-xs"
                            title="Remove staff member"
                          >
                            <X className="size-3" />
                          </button>
                        )}
                      </span>
                    );
                  })
                )}
              </div>

              {/* Staff List Multi-Select */}
              {(isCreate || formType === "edit") && assignees.length > 0 && (
                <div className="mt-2 space-y-1.5">
                  <p className="text-[11px] font-semibold text-zinc-500">
                    Click to add/remove staff members:
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-36 overflow-y-auto pr-1">
                    {assignees.map((staff) => {
                      const isSelected = selectedAssigneeIds.includes(String(staff.id));
                      return (
                        <button
                          key={staff.id}
                          type="button"
                          disabled={transiton}
                          onClick={() => toggleAssignee(String(staff.id))}
                          className={cn(
                            "flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium text-left transition-all border",
                            isSelected
                              ? "font-semibold shadow-xs"
                              : "bg-white border-zinc-200 text-zinc-700 hover:border-zinc-300 hover:bg-zinc-100",
                          )}
                          style={isSelected ? {
                            backgroundColor: `color-mix(in srgb, ${formSecondaryColor} 15%, white)`,
                            borderColor: `color-mix(in srgb, ${formSecondaryColor} 50%, transparent)`,
                            color: `color-mix(in srgb, ${formSecondaryColor} 80%, black)`,
                          } : undefined}
                        >
                          <span className="truncate">{staff.name}</span>
                          {isSelected ? (
                            <span className="font-bold text-xs shrink-0 ml-1" style={{ color: formPrimaryColor }}>✓</span>
                          ) : (
                            <Plus className="size-3.5 text-zinc-400 shrink-0 ml-1" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            <SelectElement
              labelText="Priority"
              placeholder="Select priority"
              value={watchedPriority}
              defaultValue={watchedPriority}
              disbaleSelect={transiton || formType === "own:edit"}
              errorMessage={fieldMessage("priority")}
              invalid={fieldInvalid("priority")}
              compact={isModal}
              elementRenderer={() => {
                return TASK_PRIORITIES.map((priority, index) => {
                  return (
                    <GetSelectItem
                      key={index}
                      value={priority}
                      label={priority.charAt(0).toUpperCase() + priority.slice(1)}
                    />
                  );
                });
              }}
              onChange={(value) => {
                setValue("priority", value as TaskPriority, {
                  shouldValidate: true,
                  shouldTouch: true,
                });
              }}
            />
            <TextInput
              labelId="supervisor"
              labelText="Supervisor (optional)"
              placeholder="Enter supervisor name"
              defaultValue={getValues("supervisor")}
              otherProps={{ ...register("supervisor") }}
              disbaled={transiton || formType === "own:edit"}
              errorMessage={fieldMessage("supervisor")}
              invalid={fieldInvalid("supervisor")}
              compact={isModal}
            />

            <TextInputWithTaxtArea
              labelId="title"
              labelText="Description"
              placeholder={
                isCreate && taskKind === "general"
                  ? "Write the full task details here"
                  : "Write the task description here"
              }
              defaultValue={currentTask?.description}
              otherProps={{ ...register("description") }}
              disbaled={transiton || formType === "own:edit"}
              errorMessage={fieldMessage("description")}
              invalid={fieldInvalid("description")}
              wrapperStyle={
                isCreate && taskKind === "general" ? "min-h-[140px]" : "h-fit"
              }
              compact={isModal}
            />

            {(!isCreate || taskKind === "general") && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 py-1">
                <DatePicker
                  labelText="Start Date (optional)"
                  disbaled={transiton || session.data?.user.role === "user"}
                  date={startDateValue ?? new Date()}
                  showTimePicker
                  compact={isModal}
                  setDate={(date) => {
                    setValue("startDate", date, { shouldValidate: true });
                  }}
                  errorMessage={fieldMessage("startDate")}
                  invalid={fieldInvalid("startDate")}
                />

                <DatePicker
                  labelText="Due Date"
                  disbaled={transiton || session.data?.user.role === "user"}
                  date={deadlineValue}
                  showTimePicker
                  compact={isModal}
                  setDate={(date) => {
                    setValue("deadline", date, { shouldValidate: true });
                    const extraMinutes = Math.round(Number(extraTimeHoursValue ?? 0) * 60);
                    setExtraTimeUntil(extraTimeDate(date, extraMinutes));
                  }}
                  errorMessage={fieldMessage("deadline")}
                  invalid={fieldInvalid("deadline")}
                />
              </div>
            )}

            {generalHistoricalAutoComplete ? (
              <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-900">
                Due date/time is in the past. This general task will be saved as <strong>100% completed</strong> when
                you create it (no review required).
              </p>
            ) : null}

            {isCreate && taskKind === "general" && isDeadlinePast && !generalHistoricalAutoComplete && (
              <SelectElement
                disbaleSelect={transiton || session.data?.user.role === "user"}
                labelText="Select Task Status"
                placeholder="Select Status"
                value={watchedStatus}
                defaultValue={watchedStatus}
                errorMessage={fieldMessage("status")}
                invalid={fieldInvalid("status")}
                elements={taskStatus.filter(
                  (s) => s !== TaskStatus.pending && s !== TaskStatus.in_progress && s !== TaskStatus.on_hold,
                )}
                compact={isModal}
                onChange={(value) => {
                  const status = value as TaskStatus;
                  setValue("status", status, { shouldValidate: true });
                  if (status === TaskStatus.completed) {
                    setValue("progress", 100, { shouldValidate: true });
                    if (!getValues("completedAt")) {
                      setValue("completedAt", defaultDueDate(), { shouldValidate: true });
                    }
                  } else if (getValues("progress") === 100) {
                    setValue("progress", 0, { shouldValidate: true });
                  }
                }}
              />
            )}

            {!isCreate && (
              <SelectElement
                disbaleSelect={transiton || formType === "own:edit"}
                labelText="Select Task Status"
                placeholder="Select Status"
                value={watchedStatus}
                defaultValue={watchedStatus}
                errorMessage={fieldMessage("status")}
                invalid={fieldInvalid("status")}
                elements={taskStatus}
                compact={isModal}
                onChange={(value) => {
                  const status = value as TaskStatus;
                  setValue("status", status, { shouldValidate: true });
                  if (status === TaskStatus.completed) {
                    if (getValues("progress") !== 100) {
                      setValue("progress", 100, { shouldValidate: true });
                    }
                    if (!getValues("completedAt")) {
                      setValue("completedAt", defaultDueDate(), { shouldValidate: true });
                    }
                  }
                }}
              />
            )}

            {!isCreate && watchedStatus === TaskStatus.on_hold ? (
              taskOnHold ? (
                <p className="text-sm text-violet-700">
                  This task is on hold{holdSnapshot(currentTask?.features).reason ? `: ${holdSnapshot(currentTask?.features).reason}` : ""}. Choose another status and save to resume it.
                </p>
              ) : (
                <label className="block text-sm font-medium text-zinc-700">
                  Reason for On Hold
                  <textarea
                    className="mt-1.5 min-h-20 w-full rounded-md border border-zinc-200 px-3 py-2 text-sm outline-none focus:border-primary"
                    placeholder="Why is this task going on hold?"
                    value={holdReason}
                    onChange={(event) => setHoldReason(event.target.value)}
                  />
                </label>
              )
            ) : null}

            {String(watchedStatus).toLowerCase() === "completed" && (
              <DatePicker
                labelText="Completion Date (Completed At)"
                disbaled={transiton}
                date={completedAtValue ?? defaultDueDate()}
                showTimePicker
                compact={isModal}
                setDate={(date) => {
                  setValue("completedAt", date, { shouldValidate: true });
                }}
                errorMessage={fieldMessage("completedAt")}
                invalid={fieldInvalid("completedAt")}
              />
            )}

            {!isCreate && (
              <>
                {/* Staff Messages / Progress Notes display for Admin/Manager when editing */}
                {currentTask?.progressNotes && currentTask.progressNotes.length > 0 && (
                  <div className="rounded-xl border border-amber-200/80 bg-amber-50/60 p-4 space-y-3 my-2">
                    <div className="flex items-center gap-2">
                      <MessageSquareText className="size-4 text-[#7b1512]" />
                      <span className="text-xs font-bold uppercase tracking-wide text-[#7b1512]">
                        Staff Messages / Notes ({currentTask.progressNotes.length})
                      </span>
                    </div>
                    <div className="space-y-2.5 max-h-48 overflow-y-auto pr-1">
                      {[...currentTask.progressNotes].reverse().map((note: any) => (
                        <div key={note.id || note.text} className="rounded-lg border border-amber-200/60 bg-white p-3 shadow-xs">
                          <p className="text-xs leading-relaxed text-zinc-800 whitespace-pre-wrap font-medium">
                            "{note.text}"
                          </p>
                          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1 text-[10px] text-zinc-500">
                            <span>
                              <strong className="text-zinc-700">{note.authorName}</strong> ({String(note.authorRole).replace(/[_-]+/g, " ")})
                            </span>
                            <span>
                              {note.createdAt
                                ? new Date(note.createdAt).toLocaleString("en-US", {
                                    month: "short",
                                    day: "numeric",
                                    hour: "2-digit",
                                    minute: "2-digit",
                                  })
                                : ""}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <DatePicker
                  labelText="Extra Time Until (optional)"
                  disbaled={transiton || formType === "own:edit" || session.data?.user.role === "user"}
                  date={extraTimeUntil ?? deadlineValue}
                  showTimePicker
                  compact={isModal}
                  setDate={(date) => {
                    const dueDate = getValues("deadline") ?? defaultDueDate();
                    if (!getValues("deadline")) setValue("deadline", dueDate, { shouldValidate: true });

                    // Enforce: extra time must be after the original due date
                    const effectiveDate = date.getTime() < dueDate.getTime() ? dueDate : date;
                    const minutes = Math.max(0, Math.round((effectiveDate.getTime() - dueDate.getTime()) / 60_000));

                    setExtraTimeUntil(effectiveDate);
                    setValue("extraTimeHours", minutes / 60, { shouldValidate: true });

                    // Granting extra time reopens an overdue task. Its Start Date decides whether it is Pending or In Progress.
                    if (minutes > 0 && watchedStatus === TaskStatus.overdue) {
                      const startDate = getValues("startDate");
                      setValue(
                        "status",
                        startDate && startDate.getTime() > Date.now()
                          ? TaskStatus.pending
                          : TaskStatus.in_progress,
                        { shouldValidate: true },
                      );
                    }
                  }}
                />

                <TextInput
                  labelId="calculatedExtraTime"
                  labelText="Calculated Extra Time"
                  placeholder="No extra time added"
                  type="text"
                  otherProps={{ value: formatExtraDuration(extraTimeHoursValue), readOnly: true }}
                  disbaled={false}
                  inputStyle="bg-zinc-50 font-semibold text-slate-700"
                  compact={isModal}
                />
              </>
            )}

            {!isCreate && (
              <>
                {/* Show overdue banner only when task is overdue AND no extra time has been entered in the form yet */}
                {scheduleLocked ? (
                  <div className="flex items-center gap-2 rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-xs font-semibold text-zinc-700">
                    <Lock className="size-4 shrink-0 text-zinc-500" />
                    <span>{scheduleGate.reason}</span>
                  </div>
                ) : assigneeOverdueLocked ? (
                  <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-900">
                    <span>
                      This task is overdue. You can view details only. Contact a manager or authorized assigner to reschedule or reopen it.
                    </span>
                  </div>
                ) : resolveTaskDisplayStatus(currentTask, undefined, now) === "overdue" && canManageOverdueTask(taskActor, currentTask) ? (
                  <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs font-semibold text-amber-900">
                    <span>Task is overdue. Reschedule, adjust assignment, or manage completion per your manager permissions.</span>
                  </div>
                ) : Number(extraTimeHoursValue) > 0 ? (
                  <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs font-semibold text-emerald-800">
                    <Clock className="size-4 shrink-0 text-emerald-600" />
                    <span>Extra time added! New deadline: {extraTimeUntil ? extraTimeUntil.toLocaleString("en-US", { month: "short", day: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "N/A"}</span>
                  </div>
                ) : null}

                {currentTask && hasTransferHistory(currentTask) && (
                  <div className="flex items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50 p-3 text-xs font-semibold text-indigo-900">
                    <ArrowRightLeft className="size-4 shrink-0 text-indigo-600" />
                    <span>
                      Task was transferred! Progress at transfer: {transferProgressFloor(currentTask)}%. Current completion:{" "}
                      {Number(currentTask.progress ?? 0)}%.
                    </span>
                  </div>
                )}

                <TextInput
                  labelId="progress"
                  labelText={`Completion Percentage (%) ${currentTask && hasTransferHistory(currentTask) ? `(Min: ${transferProgressFloor(currentTask)}%)` : ""}`}
                  placeholder={`Enter percentage (${currentTask ? transferProgressFloor(currentTask) : 0}-100)`}
                  type="number"
                  defaultValue={String(getValues("progress"))}
                  otherProps={{
                    ...register("progress", {
                      valueAsNumber: true,
                      onChange: (e) => {
                        const val = Number(e.target.value);
                        const minVal = currentTask ? transferProgressFloor(currentTask) : 0;
                        const isAdmin = session.data?.user?.role === "admin" || session.data?.user?.role === "superadmin";
                        if (!isAdmin && val < minVal) {
                          setValue("progress", minVal, { shouldValidate: true });
                        }
                      },
                    }),
                  }}
                  disbaled={!isAssignee || assigneeOverdueLocked || scheduleLocked || transiton}
                  errorMessage={fieldMessage("progress")}
                  invalid={fieldInvalid("progress")}
                  compact={isModal}
                />
              </>
            )}
            {!isCreate && !isAssignee && session.data?.user.role !== "user" && (
              <p className="text-xs font-medium text-zinc-400">
                Only the assigned user can update the progress.
              </p>
            )}
          </>
        )}

      </div>

      <div
        className={cn(
          "flex w-full flex-row items-center gap-3",
          isModal
            ? "shrink-0 justify-end border-t border-zinc-100 bg-white px-6 py-4"
            : "mt-10 justify-center",
        )}
      >
        {transiton ? (
          <Loader />
        ) : (
          <>
            {isModal && onCancel && (
              <Button
                type="button"
                variant="outline"
                onClick={onCancel}
                className={btnFormCancel}
              >
                Cancel
              </Button>
            )}
            {isModal ? (
              <button
                type="submit"
                className={cn(btnFormSubmit, "text-white")}
                style={{ backgroundColor: formPrimaryColor, borderColor: formPrimaryColor }}
              >
                {formType === "edit" ? "Save" : "Add"}
              </button>
            ) : (
              <ButtonBuilder htmlType="submit" classNames="text-white" type="normal">
                {formType === "edit"
                  ? "Save Changes"
                  : formType == "own:edit"
                    ? "Save"
                    : "Create Task"}
              </ButtonBuilder>
            )}
          </>
        )}
      </div>
    </form>
  );
}
