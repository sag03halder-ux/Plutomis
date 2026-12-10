/**
 * Team API — Phase 6: org-members only.
 *
 * Routes through /api/v1/org-members. The old /api/v1/employees endpoint is gone.
 *
 * The exported `Employee` shape mirrors the old interface for backwards-compat
 * with code that hasn't migrated yet, but maps to the new member model underneath.
 */

import { API_URL } from "./auth-api";
import { getAuthHeader } from "./api/api-context";

export interface Employee {
  id: string;
  email: string;
  full_name: string | null;
  role: "owner" | "admin" | "member";
  organization_id: string;
  created_at: string;
  assigned_workspace_ids?: string[] | string | null;
}

interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: { code: string; message: string };
}

async function request<T>(
  path: string,
  options: RequestInit = {},
): Promise<{ data: T | null; error: { message: string } | null }> {
  try {
    const { headers: optionHeaders, ...restOptions } = options;
    const response = await fetch(`${API_URL}${path}`, {
      ...restOptions,
      credentials: "include",
      headers: {
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(optionHeaders || {}),
        ...getAuthHeader(),
      },
    });

    const body: ApiResponse<T> = await response.json();

    if (!response.ok || !body.success) {
      return {
        data: null,
        error: { message: body.error?.message || "Request failed" },
      };
    }

    return { data: body.data ?? null, error: null };
  } catch (err: any) {
    return {
      data: null,
      error: { message: err?.message || "Network error" },
    };
  }
}

export const teamApi = {
  // List org members (replaces /api/v1/employees)
  getEmployees: () =>
    request<Employee[]>("/api/v1/org-members", { method: "GET" }),

  // Invite a new member (replaces POST /api/v1/employees)
  createEmployee: (data: {
    email: string;
    role?: "member" | "admin";
    name?: string;
    workspace_ids?: string[];
  }) =>
    request<{
      invitation_id: string;
      email: string;
      role: string;
      email_sent: boolean;
      invite_url: string;
      email_error: string | null;
    }>("/api/v1/org-members/invite", {
      method: "POST",
      body: JSON.stringify({
        email: data.email,
        role: data.role ?? "member",
        name: data.name,
        workspace_ids: data.workspace_ids ?? [],
      }),
    }),

  // Update role (replaces PUT /api/v1/employees/:id)
  updateEmployee: (
    id: string,
    data: { role?: "owner" | "admin" | "member"; assigned_workspace_ids?: string[] },
  ) =>
    request<{ success: boolean }>(`/api/v1/org-members/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    }),

  // Remove member (replaces DELETE /api/v1/employees/:id)
  deleteEmployee: (id: string) =>
    request<{ success: boolean }>(`/api/v1/org-members/${id}`, { method: "DELETE" }),
};
