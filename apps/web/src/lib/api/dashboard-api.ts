/**
 * API client for dashboard analytics
 *
 * Calls POST /api/v1/analytics/dashboard to get live stats for the
 * SectionCards and ChartAreaInteractive components.
 */

import { API_URL } from "../auth-api";
import { apiJson } from "./http";

export type AnalyticsTimeRange = "24h" | "7d" | "30d" | "all";

export interface DashboardStats {
  profileViews: number;
  invitesSent: number;
  accepted: number;
  messagesSent: number;
  inMails: number;
  replies: number;
  leadsGained: number;
  totalInteractions: number;
}

export interface ChartSeriesPoint {
  /** ISO date in YYYY-MM-DD form (UTC-normalized). The client formats this for display. */
  name: string;
  value: number;
}

export interface DashboardChartData {
  profileViews: ChartSeriesPoint[];
  invitesSent: ChartSeriesPoint[];
  accepted: ChartSeriesPoint[];
  messagesSent: ChartSeriesPoint[];
  inMails: ChartSeriesPoint[];
  replies: ChartSeriesPoint[];
}

export interface DashboardAnalyticsResponse {
  success: boolean;
  timeRange: AnalyticsTimeRange;
  stats: DashboardStats;
  chartData: DashboardChartData;
  totalCampaignLeads: number;
  /** All-time lead counts by status for the campaign (or workspace): independent of the time range. */
  leadStatusCounts?: Record<string, number>;
  /** Connected leads: warm = accepted or replied within windowDays, cooled = quiet for longer. */
  warmLeads?: { warm: number; cooled: number; windowDays: number };
  activeCampaigns: number;
}

// ─── At-Risk Leads (Churn Alerts) ────────────────────────────────────────────

export interface ChurnAlert {
  lead_id: string;
  campaign_id: string | null;
  name?: string | null;
  company?: string | null;
  profile_picture_url?: string | null;
  risk_level: "high" | "medium" | "low";
  days_since_contact: number;
  recommended_action: string;
  churn_score: number;
}

export interface ChurnAlertsResponse {
  alerts: ChurnAlert[];
  total_at_risk: number;
}

// ─── Grade Distribution ───────────────────────────────────────────────────────

export interface GradeDistribution {
  grade: string;
  count: number;
}

export interface GradeDistributionResponse {
  distribution: GradeDistribution[];
  total: number;
}

// ─── Top Scored Leads (Recently Added) ───────────────────────────────────────

export interface TopScoredLead {
  lead_id: string;
  name: string;
  headline: string;
  profile_picture_url: string;
  total_score: number;
  grade: string;
  profile_score: number;
  engagement_score: number;
  last_scored_at: string | null;
  campaign_id: string | null;
}

// ─── Optimal Send Times ───────────────────────────────────────────────────────

export interface OptimalTimeSlot {
  day: string;
  hour: number;
  timezone: string;
  expected_rate: number;
}

export interface SendTimesResponse {
  optimal_days: string[];
  optimal_hours: number[];
  timezone: string;
  optimal_times: OptimalTimeSlot[];
  reasoning: string;
}

interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: { code: string; message: string };
}

// ─── GET helper (for endpoints that use x-workspace-id header) ─────────────────
async function getRequest<T>(
  path: string,
  workspaceId: string,
  timeoutMs = 10000,
): Promise<{ data: T | null; error: { message: string } | null }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${API_URL}${path}`, {
      method: "GET",
      credentials: "include",
      signal: controller.signal,
      headers: {
        "x-workspace-id": workspaceId,
        "Content-Type": "application/json",
      },
    });
    clearTimeout(timer);
    const json: ApiResponse<T> = await response.json();
    if (!response.ok || !json.success) {
      return { data: null, error: { message: json.error?.message || "Request failed" } };
    }
    return { data: json.data ?? null, error: null };
  } catch (err: any) {
    clearTimeout(timer);
    if (err?.name === "AbortError") {
      return { data: null, error: { message: "Request timed out" } };
    }
    return { data: null, error: { message: err?.message || "Network error" } };
  }
}

async function request<T>(
  path: string,
  body?: object,
  timeoutMs = 10000,
  workspaceId?: string,
): Promise<{ data: T | null; error: { message: string } | null }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${API_URL}${path}`, {
      method: "POST",
      credentials: "include",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        ...(workspaceId ? { "x-workspace-id": workspaceId } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    clearTimeout(timer);

    const json: ApiResponse<T> = await response.json();

    if (!response.ok || !json.success) {
      return { data: null, error: { message: json.error?.message || "Request failed" } };
    }

    return { data: json.data ?? null, error: null };
  } catch (err: any) {
    clearTimeout(timer);
    if (err?.name === "AbortError") {
      return { data: null, error: { message: "Request timed out" } };
    }
    return { data: null, error: { message: err?.message || "Network error" } };
  }
}

export const dashboardApi = {
  /**
   * POST /api/v1/analytics/dashboard
   * Get live analytics stats + chart data for the workspace.
   */
  getAnalytics: (workspaceId: string, options?: { timeRange?: AnalyticsTimeRange; campaignId?: string }) =>
    request<DashboardAnalyticsResponse>(
      "/api/v1/analytics/dashboard",
      {
        workspace_id: workspaceId,
        ...(options?.timeRange ? { timeRange: options.timeRange } : {}),
        ...(options?.campaignId ? { campaign_id: options.campaignId } : {}),
      },
      10000,
      workspaceId,
    ),

  /**
   * GET /api/v1/analytics/churn
   * Get at-risk leads (churn alerts) for the workspace.
   */
  getChurnAlerts: (workspaceId: string) =>
    getRequest<ChurnAlertsResponse>("/api/v1/analytics/churn", workspaceId),

  /**
   * GET /api/v1/analytics/lead-grades
   * Get grade distribution from lead_scores table.
   */
  getGradeDistribution: (workspaceId: string) =>
    getRequest<GradeDistributionResponse>("/api/v1/analytics/lead-grades", workspaceId),

  /**
   * GET /api/v1/leads/top-scored?limit=5
   * Get most recently scored leads for "Recently Added" section.
   */
  getTopScoredLeads: (workspaceId: string, limit = 5) =>
    getRequest<TopScoredLead[]>(
      `/api/v1/leads/top-scored?limit=${limit}`,
      workspaceId,
    ),

  /**
   * GET /api/v1/analytics/send-times
   * Get optimal send times for AI Insights timing heatmap.
   */
  getSendTimes: (workspaceId: string) =>
    getRequest<SendTimesResponse>("/api/v1/analytics/send-times", workspaceId),
};


// ─── Needs you (GET /api/v1/dashboard/attention) ──────────────────────────────

export type AttentionSeverity = "danger" | "warning" | "info";

export interface AttentionItem {
  id: string;
  kind:
    | "connection_problem"
    | "campaign_cannot_send"
    | "handoffs_open"
    | "replies_waiting"
    | "drafts_pending"
    | "bookings_attention"
    | "bookings_outcome"
    | "campaign_stalled"
    | "brain_check_high"
    | "copilot_alert"
    | "playbook_actions_waiting"
    | "learning_proposals";
  severity: AttentionSeverity;
  title: string;
  detail: string;
  count: number;
  at: string | null;
  action: { label: string; href: string };
}

export interface AttentionResponse {
  generated_at: string;
  items: AttentionItem[];
  total: number;
  /** Sources that could not be read this time. */
  failed: AttentionItem["kind"][];
  /** False for a viewer: nothing for them to act on. */
  actionable: boolean;
}

// ─── Capacity (GET /api/v1/dashboard/capacity) ────────────────────────────────

export interface CapacityChannel {
  key: "invites" | "messages" | "inmails";
  label: string;
  sent: number;
  limit: number;
}

export interface CapacityAccount {
  id: string;
  name: string;
  status: string;
  picture_url: string | null;
  sending: boolean;
  channels: CapacityChannel[];
}

export interface CapacityResponse {
  generated_at: string;
  day: string;
  resets_at: string;
  accounts: CapacityAccount[];
}

export async function fetchAttention(signal?: AbortSignal): Promise<AttentionResponse> {
  const res = await apiJson<{ data: AttentionResponse }>("/api/v1/dashboard/attention", { signal });
  return res.data;
}

export async function fetchCapacity(signal?: AbortSignal): Promise<CapacityResponse> {
  const res = await apiJson<{ data: CapacityResponse }>("/api/v1/dashboard/capacity", { signal });
  return res.data;
}
