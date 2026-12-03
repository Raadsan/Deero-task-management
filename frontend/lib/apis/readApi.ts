import type { ActionResponse, AllClients, AuthSession, Task, TaskNotification } from "@/lib/types";
import { formatDate, formatPhoneNumber } from "@/lib/utils";

import { API_URL } from "./config";

export type ManagementTaskFilters = {
  status?: string;
  taskType?: string;
  clientId?: string;
  projectId?: string;
  serviceId?: string;
  employeeId?: string;
  scheduledFrom?: string;
  scheduledTo?: string;
  search?: string;
};

function mapTaskRow(task: any): Task {
  const assigneeId = String(task.assgineeId ?? task.user?.id ?? "");
  return {
    ...task,
    assgineeId: assigneeId || task.assgineeId,
    assignedToId: assigneeId || task.assignedToId,
    progressNotes: (() => {
      if (Array.isArray(task.progressNotes)) return task.progressNotes;
      if (typeof task.progressNotes === "string" && task.progressNotes.trim()) {
        try {
          const parsed = JSON.parse(task.progressNotes);
          return Array.isArray(parsed) ? parsed : [];
        } catch {
          return [];
        }
      }
      return [];
    })(),
    assignedTo: task.user?.id
      ? {
          id: task.user.id,
          name: task.user.name ?? "Unassigned",
          portfolioId: task.user.portfolioId ?? null,
          image: task.user.image ?? null,
          jobTitle: task.user.jobTitle ?? null,
        }
      : { id: "", name: "Unassigned", portfolioId: null, image: null, jobTitle: null },
    isPersonal: Boolean(task.isPersonal),
    projectId: task.projectId ?? null,
    project: task.project
      ? {
          id: task.project.id,
          name: task.project.name,
          clientId: task.project.clientId,
          client: task.project.client,
        }
      : null,
    taskType: task.taskType ?? (task.projectId ? "project" : "standalone"),
    displayStatus: task.displayStatus,
    siblings: (task.siblings ?? []).map((s: any) => ({
      id: s.id,
      assgineeId: s.assgineeId,
      user: s.user,
    })),
    institutions: (task.clientTask ?? []).map((item: any) => ({
      ...item.Client,
      services:
        item.Client?.clientSubService
          ?.map((entry: any) => entry.subService?.name)
          .filter(Boolean) ?? [],
    })),
  } as Task;
}

export async function getManagementTasksClient(
  filters: ManagementTaskFilters = {},
): Promise<ActionResponse<Task[]>> {
  try {
    const params = new URLSearchParams();
    params.set("management", "1");
    if (filters.status && filters.status !== "all") params.set("status", filters.status);
    if (filters.taskType && filters.taskType !== "all") params.set("taskType", filters.taskType);
    if (filters.clientId && filters.clientId !== "all") params.set("clientId", filters.clientId);
    if (filters.projectId && filters.projectId !== "all") params.set("projectId", filters.projectId);
    if (filters.serviceId && filters.serviceId !== "all") params.set("serviceId", filters.serviceId);
    if (filters.employeeId && filters.employeeId !== "all") params.set("employeeId", filters.employeeId);
    if (filters.scheduledFrom) params.set("scheduledFrom", filters.scheduledFrom);
    if (filters.scheduledTo) params.set("scheduledTo", filters.scheduledTo);
    if (filters.search?.trim()) params.set("search", filters.search.trim());

    const response = await fetch(`${API_URL}/api/tasks?${params.toString()}`, {
      credentials: "include",
      cache: "no-store",
    });
    const result = await response.json();
    if (!response.ok || !result.success) {
      return { success: false, errors: { message: result.error || "Failed to fetch tasks" } };
    }
    return {
      success: true,
      data: result.data.map(mapTaskRow),
    };
  } catch {
    return { success: false, errors: { message: "Failed to fetch tasks" } };
  }
}

export async function getAllTasksClient(): Promise<ActionResponse<Task[]>> {
  try {
    const response = await fetch(`${API_URL}/api/tasks`, {
      credentials: "include",
      cache: "no-store",
    });
    const result = await response.json();
    if (!response.ok || !result.success) {
      return { success: false, errors: { message: result.error || "Failed to fetch tasks" } };
    }

    return {
      success: true,
      data: result.data.map(mapTaskRow),
    };
  } catch {
    return { success: false, errors: { message: "Failed to fetch tasks" } };
  }
}

export async function getAllUsersClient(): Promise<ActionResponse<any[]>> {
  try {
    const response = await fetch(`${API_URL}/api/staffs`, {
      credentials: "include",
      cache: "no-store",
    });
    const result = await response.json();
    if (!response.ok || !result.success) {
      return { success: false, errors: { message: result.error || "Failed to fetch users" } };
    }
    return {
      success: true,
      data: result.data.map((user: any) => ({
        ...user,
        createdAt: formatDate(user.createdAt),
      })),
    };
  } catch {
    return { success: false, errors: { message: "Failed to fetch users" } };
  }
}

export async function getTaskNotificationsClient(
  userId: string,
): Promise<ActionResponse<TaskNotification[]>> {
  try {
    const response = await fetch(
      `${API_URL}/api/notifications?userId=${encodeURIComponent(userId)}`,
      { credentials: "include", cache: "no-store" },
    );
    const result = await response.json();
    if (!response.ok || !result.success) return { success: false, data: [] };
    return { success: true, data: result.data ?? [] };
  } catch {
    return { success: false, data: [] };
  }
}

export async function getAllClientsClient(): Promise<ActionResponse<AllClients[]>> {
  try {
    const response = await fetch(`${API_URL}/api/clients`, {
      credentials: "include",
      cache: "no-store",
    });
    const result = await response.json();
    if (!response.ok || !result.success) {
      return { success: false, errors: { message: result.error || "Failed to fetch clients" } };
    }

    const data = result.data.map((client: any) => ({
      ...client,
      clientCode: client.clientCode ?? null,
      alternativePhone: (() => {
        const alt = String(client.alternativePhone ?? "").trim();
        if (!alt || alt.startsWith("NO_PHONE_")) return "";
        return formatPhoneNumber(alt, "addCountryKey");
      })(),
      createdByName: client.createdByName ?? null,
      clientType: client.clientType ?? "ONE_TIME",
      isDraft: client.isDraft === true,
      createdAt: formatDate(client.createdAt),
      email: (() => {
        const email = String(client.email ?? "").trim();
        return !email || email.includes("@deero.internal") || /^client-\d+@deero\.so$/i.test(email)
          ? ""
          : email;
      })(),
      phone: String(client.phone ?? "").startsWith("NO_PHONE_")
        ? ""
        : formatPhoneNumber(client.phone, "addCountryKey"),
      serviceAgreements: (client.serviceAgreements ?? []).map((agreement: any) => {
        const service = agreement.service ??
          client.clientService?.find((item: any) => item.serviceId === agreement.serviceId)?.service;
        return {
          agreementId: agreement.id,
          serviceName: service?.serviceName ?? "",
          subServiceName: agreement.subService?.name ?? "",
          serviceStatus: agreement.serviceStatus ?? "pending",
          portfolioId: service?.portfolioId ?? service?.portfolio?.id ?? null,
          branchName: service?.portfolio?.name ?? "",
          base: agreement.base,
          description: agreement.description,
          discount: agreement.discount,
          finalAmount:
            Number(agreement.finalAmount) > 0
              ? Number(agreement.finalAmount)
              : Number(agreement.base ?? 0) * (1 - Number(agreement.discount ?? 0)),
          vatAmount: Number(agreement.packageSnapshot?.vatAmount ?? 0),
          createdAt: formatDate(agreement.createdAt ?? ""),
          rawCreatedAt: agreement.createdAt,
        };
      }),
      service: {
        service: client.clientService?.map((item: any) => item.service) || [],
        subServices: [],
      },
    }));
    return {
      success: true,
      data,
      canEditOpeningBalance: Boolean(result.canEditOpeningBalance),
    };
  } catch {
    return { success: false, errors: { message: "Failed to fetch clients" } };
  }
}

/** Session from the Express auth API (uses the login cookie on the API origin). */
export async function getBackendSessionClient(): Promise<ActionResponse<AuthSession | null>> {
  try {
    const response = await fetch(`${API_URL}/api/auth/get-session`, {
      credentials: "include",
      cache: "no-store",
    });
    if (!response.ok) {
      return { success: false, data: null };
    }
    const data = (await response.json()) as AuthSession | null;
    if (!data?.user) {
      return { success: false, data: null };
    }
    return { success: true, data };
  } catch {
    return { success: false, data: null };
  }
}
