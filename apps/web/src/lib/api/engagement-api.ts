/**
 * Engagement (feed automation) read models: GET /api/v1/feed-automation-status and GET /api/v1/feed-automation-activity.
 * Settings reads and writes stay in feed-api.ts. Comments post automatically; nothing here has an approval state.
 */
import { apiJson } from "./http";

export type FeedState = "running" | "paused" | "outside_hours" | "daily_limit" | "account_limit" | "nothing_to_engage" | "needs_attention";
export type FeedOutcome = "posted" | "skipped" | "failed";

export interface FeedAccountStatus {
  settings_id: string;
  linkedin_account_id: string;
  state: FeedState;
  is_active: boolean;
  comments_today: number;
  daily_limit: number;
  budget_remaining: number | null;
  last_checked_at: string | null;
  last_outcome: string | null;
  last_reason: string | null;
  week: { posted: number; skipped: number; failed: number };
  last_comment_at: string | null;
}

export interface FeedActivityItem {
  id: string;
  settings_id: string;
  linkedin_account_id: string;
  occurred_at: string;
  last_seen_at: string;
  outcome: FeedOutcome;
  reason_code: string | null;
  repeat_count: number;
  post_urn: string | null;
  post_url: string | null;
  post_author: string | null;
  post_excerpt: string | null;
  comment_text: string | null;
  liked: boolean;
  error: string | null;
}

export interface FeedActivityPage {
  items: FeedActivityItem[];
  total: number;
  next_cursor: string | null;
}

export interface FeedActivityParams {
  settingsId?: string;
  outcome?: FeedOutcome | "";
  days?: number | null;
  q?: string;
  cursor?: string | null;
  limit?: number;
}

export const engagementKeys = {
  all: (workspaceId: string | null) => ["engagement", workspaceId] as const,
  status: (workspaceId: string | null) => ["engagement", workspaceId, "status"] as const,
  activity: (workspaceId: string | null, params: object) => ["engagement", workspaceId, "activity", params] as const,
};

export const engagementApi = {
  status: async (signal?: AbortSignal) => (await apiJson<{ data: FeedAccountStatus[] }>("/api/v1/feed-automation-status", { signal })).data,
  activity: async (p: FeedActivityParams, signal?: AbortSignal) => {
    const qs = new URLSearchParams();
    if (p.settingsId) qs.set("settings_id", p.settingsId);
    if (p.outcome) qs.set("outcome", p.outcome);
    if (p.days) qs.set("days", String(p.days));
    if (p.q && p.q.trim()) qs.set("q", p.q.trim());
    if (p.cursor) qs.set("cursor", p.cursor);
    qs.set("limit", String(p.limit ?? 25));
    return (await apiJson<{ data: FeedActivityPage }>(`/api/v1/feed-automation-activity?${qs.toString()}`, { signal })).data;
  },
};
