"use server";

import { handleError } from "@/lib/error/handle-error";
import api from "@/lib/apis/axios";
import { ActionResponse, ErrorResponse, Client, User } from "@/lib/types";
import { getUserSession } from "./authApi";
import { getAllBranches, getBranchById, BranchRecord } from "./portfolioApi";
import { seesAllBranchesForUser } from "@/lib/portfolio-access";

export type TaskFormClientOption = {
  id: string;
  institution: string;
  pendingServices: Array<{
    agreementId: string | null;
    projectId?: string | null;
    serviceId?: string | null;
    serviceCode?: string | null;
    subServiceId?: string | null;
    source?: "agreement" | "project" | "catalog";
    label: string;
    serviceName: string;
    subServiceName: string;
    features: string[];
  }>;
};

export async function getTaskFormClientsByBranch(
  portfolioId: string,
): Promise<ActionResponse<TaskFormClientOption[]>> {
  try {
    if (!portfolioId) {
      return { success: true, data: [] };
    }

    const response = await api.get("/api/tasks/form/clients", {
      params: { portfolioId },
    });
    if (!response.data.success) {
      return {
        success: false,
        errors: { message: response.data.error || "Failed to load clients" },
      };
    }

    const clients = (response.data.data as TaskFormClientOption[]).map((client) => ({
      id: String(client.id),
      institution: client.institution,
      pendingServices: (client.pendingServices ?? []).map((service) => ({
        agreementId: service.agreementId ?? null,
        projectId: service.projectId ?? null,
        serviceId: service.serviceId ?? null,
        serviceCode: service.serviceCode ?? null,
        subServiceId: service.subServiceId ?? null,
        source: service.source,
        label: service.label,
        serviceName: service.serviceName,
        subServiceName: service.subServiceName,
        features: Array.isArray(service.features) ? service.features : [],
      })),
    }));

    return { success: true, data: clients };
  } catch (error) {
    return handleError({ errors: error, type: "server" }) as ErrorResponse;
  }
}

export async function getTaskFormBranchOptions(): Promise<
  ActionResponse<{
    portfolios: Array<{ id: string; name: string }>;
    defaultBranchId: string;
    singleBranch: boolean;
  }>
> {
  try {
    const session = await getUserSession();
    if (!session.data) {
      return { success: false, errors: { message: "Unauthorized" } };
    }

    const user = session.data.user as {
      portfolioId?: string | null;
      role?: string | null;
    };
    const branchesRes = await getAllBranches();
    const activeBranches = (branchesRes.data ?? []).filter(
      (portfolio) => portfolio.isActive !== false,
    );

    let userBranch: BranchRecord | null =
      activeBranches.find((portfolio) => portfolio.id === user.portfolioId) ?? null;

    if (!userBranch && user.portfolioId) {
      const branchResult = await getBranchById(user.portfolioId);
      if (branchResult.success && branchResult.data) {
        userBranch = branchResult.data;
      }
    }

    const seesAllBranches = seesAllBranchesForUser(
      user.role,
      userBranch,
      user.portfolioId,
    );
    const portfolios = seesAllBranches
      ? activeBranches
      : user.portfolioId
        ? activeBranches.filter((portfolio) => portfolio.id === user.portfolioId)
        : activeBranches;

    const defaultBranchId =
      user.portfolioId && portfolios.some((portfolio) => portfolio.id === user.portfolioId)
        ? user.portfolioId
        : (portfolios.find((portfolio) => portfolio.usesRootLogin)?.id ?? portfolios[0]?.id ?? "");

    return {
      success: true,
      data: {
        portfolios: portfolios.map((portfolio) => ({
          id: portfolio.id,
          name: portfolio.name,
          primaryColor: portfolio.primaryColor,
          secondaryColor: portfolio.secondaryColor,
        })),
        defaultBranchId,
        singleBranch: portfolios.length <= 1,
      },
    };
  } catch (error) {
    return handleError({ errors: error, type: "server" }) as ErrorResponse;
  }
}

export async function GetAssigneesAndInstitutions({
  ownAssigned,
  portfolioId,
}: {
  ownAssigned?: boolean;
  portfolioId?: string;
}): Promise<
  ActionResponse<{
    institutions: Pick<Client, "id" | "institution">[] | undefined;
    assignees: Pick<User, "name" | "id" | "email" | "role" | "department">[] | undefined;
  }>
> {
  try {
    const [institutionsRes, assigneesRes] = await Promise.all([
      getAllInstitutions(),
      getAllAssignees({ ownAssigned, portfolioId }),
    ]);

    return {
      success: true,
      data: {
        institutions: institutionsRes.data,
        assignees: assigneesRes.data,
      },
    };
  } catch (error) {
    return handleError({ errors: error, type: "server" }) as ErrorResponse;
  }
}

export async function getAllInstitutions(): Promise<
  ActionResponse<Pick<Client, "id" | "institution">[]>
> {
  try {
    const response = await api.get("/api/clients");
    if (response.data.success) {
      const data = response.data.data.map((c: any) => ({
        id: c.id,
        institution: c.institution,
      }));
      return { success: true, data };
    }
    return { success: false, errors: { message: "Failed to fetch institutions" } };
  } catch (error) {
    return handleError({ errors: error, type: "server" }) as ErrorResponse;
  }
}

export async function getAllAssignees({
  ownAssigned,
  portfolioId,
}: {
  ownAssigned?: boolean;
  portfolioId?: string;
}): Promise<ActionResponse<Pick<User, "name" | "email" | "id" | "role" | "department">[]>> {
  try {
    const session = await getUserSession();
    if (!session.data) return { success: false, errors: { message: "Unauthorized" } };

    const currentUserId = session.data.user.id;
    const currentUserRole = session.data.user.role;

    if (ownAssigned) {
      return {
        success: true,
        data: [{ id: currentUserId, name: session.data.user.name, email: session.data.user.email, role: currentUserRole, department: session.data.user.department }],
      };
    }

    const response = await api.get("/api/staffs");
    if (response.data.success) {
      let users = response.data.data;

      if (portfolioId) {
        const selectedBranch = await getBranchById(portfolioId);
        const isRootBranch = selectedBranch.data?.usesRootLogin === true;
        users = users.filter(
          (u: { portfolioId?: string | null }) =>
            u.portfolioId === portfolioId ||
            (isRootBranch && !u.portfolioId),
        );
      }

      if (currentUserRole === "admin") {
        users = users.filter((u: { role?: string }) => u.role !== "superadmin");
      } else if (currentUserRole === "user") {
        users = users.filter((u: { id: string }) => u.id === currentUserId);
      }

      const data = users.map((u: {
        id: string;
        name: string;
        email: string;
        role: string;
        department?: string | null;
      }) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        role: u.role,
        department: u.department,
      }));
      return { success: true, data };
    }
    return { success: false, errors: { message: "Failed to fetch assignees" } };
  } catch (error) {
    return handleError({ errors: error, type: "server" }) as ErrorResponse;
  }
}

export async function generateCustomId(params: {
  entityTybe: string;
}): Promise<ActionResponse<string>> {
  try {
    const response = await api.get(`/api/utils/generate-id?type=${params.entityTybe}`);
    return { success: true, data: response.data.data };
  } catch (error) {
    return handleError({ errors: error, type: "server" }) as ErrorResponse;
  }
}