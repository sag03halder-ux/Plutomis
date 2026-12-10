/**
 * API client for message templates
 *
 * All requests send cookies (for browser session) and accept JSON responses.
 * Returns { data, error } shape.
 */

import { API_URL } from "../auth-api";
import { getAuthHeader } from "./api-context";
import type { AttachmentRef } from "../message-attachments";

interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: { code: string; message: string };
}

/**
 * MessageTemplate as returned by the backend formatMessageTemplateForLegacy.
 * The backend uses `message` (snake_case legacy), NOT `content` from shared-types.
 */
export interface MessageTemplateApiResponse {
  id: string;
  $id: string;
  workspace_id: string;
  name: string | null;
  type: string;
  subject: string | null;
  message: string;
  is_default: boolean;
  usage_count: number;
  /** number of the newest saved version (starts at 1) */
  current_version?: number;
  /** files attached to the template: references to workspace Files, or the current pitch deck */
  attachments?: AttachmentRef[];
  created_at: string | null;
  updated_at: string | null;
  $createdAt: string | null;
  $updatedAt: string | null;
}

interface CreateTemplateRequest {
  name: string;
  message: string;
  type?: string;
  subject?: string;
  is_default?: boolean;
  usage_count?: number;
  workspace_id?: string;
  attachments?: AttachmentRef[];
}

interface UpdateTemplateRequest {
  name?: string;
  message?: string;
  type?: string;
  subject?: string;
  is_default?: boolean;
  usage_count?: number;
  workspace_id?: string;
  attachments?: AttachmentRef[];
}

async function request<T>(
  path: string,
  options: RequestInit = {},
): Promise<{ data: T | null; error: { message: string } | null }> {
  try {
    // Separate `headers` from the rest of options so the spread below does not
    // override the Content-Type we set here when callers also pass `options.headers`.
    const { headers: customHeaders, ...restOptions } = options;
    const response = await fetch(`${API_URL}${path}`, {
      ...restOptions,
      credentials: "include",
      headers: {
        ...(restOptions.body ? { "Content-Type": "application/json" } : {}),
        ...(customHeaders || {}),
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

export interface TemplateVersion {
  id: string;
  version: number;
  name: string | null;
  type: string | null;
  subject: string | null;
  message: string;
  restored_from: number | null;
  created_by: string | null;
  created_by_name: string | null;
  created_at: string | null;
}

export interface TemplatePerformance {
  template_id: string;
  current_version: number;
  used_in: { campaign_id: string; name: string; status: string; steps: string[]; via: "recorded" | "text_match"; sent: number; accepted: number; messages: number; replies: number }[];
  totals: { campaigns: number; sent: number; accepted: number; messages: number; replies: number };
  scope: "campaign";
  per_send_tracking: false;
  note: string;
}

export const templatesApi = {
  /**
   * GET /api/v1/message-templates
   * List all message templates in the workspace
   */
  list: (workspaceId: string) =>
    request<MessageTemplateApiResponse[]>(
      `/api/v1/message-templates?workspace_id=${encodeURIComponent(workspaceId)}`,
      { method: "GET" }
    ),

  /**
   * GET /api/v1/message-templates/:id
   * Get single template details
   */
  get: (id: string, workspaceId: string) =>
    request<MessageTemplateApiResponse>(
      `/api/v1/message-templates/${encodeURIComponent(id)}?workspace_id=${encodeURIComponent(workspaceId)}`,
      { method: "GET" }
    ),

  /**
   * POST /api/v1/message-templates
   * Create a new message template
   */
  create: (data: CreateTemplateRequest) =>
    request<MessageTemplateApiResponse>("/api/v1/message-templates", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * PUT /api/v1/message-templates/:id
   * Update a message template
   */
  update: (id: string, data: UpdateTemplateRequest) =>
    request<MessageTemplateApiResponse>(`/api/v1/message-templates/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),

  /** GET /api/v1/message-templates/:id/versions, newest first */
  versions: (id: string) => request<TemplateVersion[]>(`/api/v1/message-templates/${encodeURIComponent(id)}/versions`, { method: "GET" }),

  /** POST /api/v1/message-templates/:id/versions/:version/restore: the old text becomes a new version */
  restore: (id: string, version: number) =>
    request<MessageTemplateApiResponse & { restored_version: number; new_version: number }>(`/api/v1/message-templates/${encodeURIComponent(id)}/versions/${version}/restore`, { method: "POST" }),

  /** GET /api/v1/message-templates/:id/performance: where it is used and what those campaigns achieved */
  performance: (id: string) => request<TemplatePerformance>(`/api/v1/message-templates/${encodeURIComponent(id)}/performance`, { method: "GET" }),

  /** POST /api/v1/message-templates/:id/set-default: the only default of its type, in one statement */
  setDefault: (id: string) => request<MessageTemplateApiResponse>(`/api/v1/message-templates/${encodeURIComponent(id)}/set-default`, { method: "POST" }),

  /** POST /api/v1/message-templates/:id/usage: a campaign step was written from this template */
  recordUsage: (id: string, campaignId: string, stepKey: string) =>
    request<void>(`/api/v1/message-templates/${encodeURIComponent(id)}/usage`, { method: "POST", body: JSON.stringify({ campaign_id: campaignId, step_key: stepKey }) }),

  /**
   * DELETE /api/v1/message-templates/:id
   * Delete a message template
   */
  delete: (id: string, workspaceId: string) =>
    request<void>(
      `/api/v1/message-templates/${encodeURIComponent(id)}?workspace_id=${encodeURIComponent(workspaceId)}`,
      { method: "DELETE" }
    ),
};

export type { CreateTemplateRequest, UpdateTemplateRequest };
