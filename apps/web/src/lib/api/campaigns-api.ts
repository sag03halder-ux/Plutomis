/**
 * API client for campaigns
 *
 * All requests send cookies (for browser session) and accept JSON responses.
 * Returns { data, error } shape.
 */

import { API_URL } from "../auth-api";
import { getAuthHeader } from "./api-context";
import type {
  Campaign,
  CreateCampaignRequest,
  UpdateCampaignRequest,
  CampaignDailyMetric,
} from "@plutomis/shared-types";

interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: { code: string; message: string };
}

interface CampaignMetricsResponse {
  total_leads: number;
  sent_count: number;
  accepted_count: number;
  messages_sent_count: number;
  profile_views_count: number;
  replies_received_count: number;
  daily_metrics?: CampaignDailyMetric[];
}

interface ToggleResponse {
  id: string;
  isActive: boolean;
  message: string;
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

export const campaignsApi = {
  /**
   * GET /api/v1/campaigns
   * List all campaigns in the workspace
   */
  list: (workspaceId: string) =>
    request<Campaign[]>(`/api/v1/campaigns?workspace_id=${encodeURIComponent(workspaceId)}`, {
      method: "GET",
    }),

  /**
   * GET /api/v1/campaigns/:id
   * Get single campaign with all details
   */
  get: (id: string, workspaceId: string) =>
    request<Campaign>(`/api/v1/campaigns/${encodeURIComponent(id)}?workspace_id=${encodeURIComponent(workspaceId)}`, {
      method: "GET",
    }),

  /**
   * POST /api/v1/campaigns
   * Create a new campaign
   */
  create: (data: CreateCampaignRequest & { workspace_id?: string }) =>
    request<Campaign>("/api/v1/campaigns", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * PUT /api/v1/campaigns/:id
   * Update campaign details
   */
  update: (id: string, data: UpdateCampaignRequest & { workspace_id?: string }) =>
    request<Campaign>(`/api/v1/campaigns/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),

  /**
   * DELETE /api/v1/campaigns/:id
   * Delete a campaign (simple delete, no cascade)
   */
  delete: (id: string, workspaceId: string) =>
    request<void>(`/api/v1/campaigns/${encodeURIComponent(id)}?workspace_id=${encodeURIComponent(workspaceId)}`, {
      method: "DELETE",
    }),

  /**
   * DELETE /api/v1/campaigns/:id/cascade
   * Delete campaign with all associated leads and metrics
   */
  deleteCascade: (id: string, workspaceId: string) =>
    request<{ campaign_name: string; leads_to_delete: number; has_metrics: boolean; message: string }>(
      `/api/v1/campaigns/${encodeURIComponent(id)}/cascade?workspace_id=${encodeURIComponent(workspaceId)}`,
      { method: "DELETE" }
    ),

  /**
   * GET /api/v1/campaigns/:id/metrics
   * Get campaign metrics
   */
  getMetrics: async (id: string, workspaceId: string): Promise<{ data: CampaignMetricsResponse | null; error: { message: string } | null }> => {
    const campaign = await request<Campaign>(`/api/v1/campaigns/${encodeURIComponent(id)}?workspace_id=${encodeURIComponent(workspaceId)}`, {
      method: "GET",
    });

    if (campaign.error || !campaign.data) {
      return { data: null, error: campaign.error };
    }

    // Map daily_metrics from API (snake_case) to CampaignDailyMetric (camelCase)
    const rawDaily = (campaign.data as any).daily_metrics;
    const dailyMetrics = Array.isArray(rawDaily)
      ? rawDaily.map((d: any) => ({
          id: d.id ?? "",
          campaignId: id,
          date: d.date ?? "",
          viewsCount: d.views_count ?? 0,
          connectionsSent: d.connections_sent ?? 0,
          connectionsAccepted: d.connections_accepted ?? 0,
          messagesSent: d.messages_sent ?? 0,
          repliesReceived: d.replies_received ?? 0,
          createdAt: d.created_at ?? "",
        }))
      : undefined;

    // API returns snake_case — read those keys directly
    const metrics: CampaignMetricsResponse = {
      total_leads: campaign.data.total_leads ?? 0,
      sent_count: campaign.data.sent_count ?? 0,
      accepted_count: campaign.data.accepted_count ?? 0,
      messages_sent_count: campaign.data.messages_sent_count ?? 0,
      profile_views_count: campaign.data.profile_views_count ?? 0,
      replies_received_count: campaign.data.replies_received_count ?? 0,
      daily_metrics: dailyMetrics,
    };

    return { data: metrics, error: null };
  },

  /**
   * POST /api/v1/campaigns/:id/toggle
   * Toggle campaign active/paused status
   */
  toggle: (id: string, workspaceId: string) =>
    request<ToggleResponse>(`/api/v1/campaigns/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify({
        workspace_id: workspaceId,
        status: "active", // Backend will toggle based on current state
      }),
    }),

  /**
   * POST /api/v1/campaigns/:id/import-leads
   * Import leads from search results into a campaign
   */
  importLeads: (id: string, leads: Array<{
    profile_id: string;
    name?: string;
    title?: string;
    company?: string;
    location?: string;
    linkedin_url?: string;
    profile_url?: string;
  }>, workspaceId: string) =>
    request<{ success: boolean; imported: number }>(
      `/api/v1/campaigns/${encodeURIComponent(id)}/import-leads`,
      {
        method: "POST",
        body: JSON.stringify({ leads, workspace_id: workspaceId }),
      }
    ),

  /**
   * POST /api/v1/campaigns/update-lead-counts
   * Update total_leads count for all campaigns in the workspace
   */
  updateLeadCounts: (workspaceId: string) =>
    request<{ message: string; campaigns_updated: number }>(
      "/api/v1/campaigns/update-lead-counts",
      {
        method: "POST",
        body: JSON.stringify({ workspace_id: workspaceId }),
      }
    ),
};

export type { CampaignMetricsResponse, ToggleResponse };
