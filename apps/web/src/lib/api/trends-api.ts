/**
 * API client for Trend-Based Post Generation endpoints.
 *
 * All requests send cookies (for browser session) and accept JSON responses.
 * Returns { data, error } shape.
 */

import { API_URL } from "../auth-api";
import { getAuthHeader } from "./api-context";

export interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: { code: string; message: string };
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type TopicStatus = "active" | "used" | "expired" | "dismissed";
export type GeneratedPostStatus = "draft" | "review" | "scheduled" | "published" | "rejected";
export type PostTemplateType = "default" | "opinion" | "news" | "howto" | "listicle" | "question" | "custom";
export type Tone = "professional" | "casual" | "authoritative" | "friendly" | "humorous";

// ---------------------------------------------------------------------------
// Trending Topics
// ---------------------------------------------------------------------------

export interface TrendingTopic {
  id: string;
  workspace_id: string;
  /** Phase 9.5: monitor that produced this trend (NULL for legacy source-based rows) */
  monitor_id: string | null;
  source_id: string;
  topic_title: string;
  /** Phase 9.5: AI's human-readable trend label */
  ai_trend_name: string | null;
  topic_summary: string | null;
  /** Phase 9.5: AI-written 2-3 sentence summary */
  ai_summary: string | null;
  /** Phase 9.5: AI's reasoning on WHY this is trending */
  ai_why_trending: string | null;
  /** Phase 9.5: positive | negative | neutral */
  ai_sentiment: string | null;
  /** Phase 9.5: -1.000 to +1.000 */
  ai_sentiment_score: string | null;
  /** Phase 9.5: 0-100 — how strong is this trend */
  ai_signal_score: number | null;
  /** Phase 9.5: JSON-serialized { companies: string[], people: string[], products: string[] } */
  ai_entities: string | null;
  /** Phase 9.5: when the AI analyzer ran */
  ai_analyzed_at: string | null;
  source_url: string | null;
  source_external_id: string | null;
  category: string | null;
  keywords: string | null;
  /** Phase 9.5: which of the monitor's keywords hit (JSON array) */
  matched_keywords: string | null;
  /** Phase 9.5: how many distinct sources matched (1 = single source, 2+ = cross-source) */
  cross_source_count: number;
  /** Phase 9.5: JSON array of { source_type, external_id, url } that were clustered into this trend */
  cluster_external_ids: string | null;
  trending_score: number;
  search_volume: number | null;
  velocity: number | null;
  first_seen_at: string;
  peak_at: string | null;
  expires_at: string | null;
  status: TopicStatus;
  created_at: string;
}

export interface GeneratedPost {
  id: string;
  workspace_id: string;
  user_id: string;
  trend_id: string | null;
  template_id: string | null;
  linkedin_account_id: string | null;
  content: string;
  content_html: string | null;
  prompt_used: string | null;
  post_type: string | null;
  primary_topic: string | null;
  secondary_topics: string | null; // JSON array
  model_used: string | null;
  generation_time_ms: number | null;
  status: GeneratedPostStatus;
  scheduled_post_id: string | null;
  scheduled_for: string | null;
  published_at: string | null;
  rejection_reason: string | null;
  impressions: number;
  reactions: number;
  comments: number;
  shares: number;
  created_at: string;
  updated_at: string;
}

// ---------------------------------------------------------------------------
// Internal request helper
// ---------------------------------------------------------------------------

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
    const json: ApiResponse<T> = await response.json();
    if (!response.ok || !json.success) {
      // The trends routes answer { error: "text" } or { reason: "quota_exceeded" } as well as { error: { message } }.
      const raw = json as unknown as { error?: unknown; reason?: unknown };
      const text =
        (typeof raw.error === "string" && raw.error) ||
        (raw.error as { message?: string } | undefined)?.message ||
        (typeof raw.reason === "string" && raw.reason.replace(/_/g, " ")) ||
        `HTTP ${response.status}`;
      return { data: null, error: { message: text } };
    }
    return { data: json.data ?? null, error: null };
  } catch (err) {
    return { data: null, error: { message: String(err) } };
  }
}

// ---------------------------------------------------------------------------
// Trending Topics API
// ---------------------------------------------------------------------------

export async function listTrendingTopics(
  workspaceId: string,
  options: { status?: TopicStatus; min_score?: number; limit?: number } = {},
): Promise<TrendingTopic[]> {
  const { data, error } = await request<TrendingTopic[]>("/api/v1/trends/topics/list", {
    method: "POST",
    body: JSON.stringify({
      workspace_id: workspaceId,
      status: options.status ?? "active",
      min_score: options.min_score,
      limit: options.limit ?? 50,
    }),
  });
  if (error) throw new Error(error.message);
  return data ?? [];
}

export async function dismissTopic(id: string, workspaceId: string): Promise<void> {
  const { error } = await request(`/api/v1/trends/topics/${id}/dismiss`, {
    method: "POST",
    body: JSON.stringify({ workspace_id: workspaceId }),
  });
  if (error) throw new Error(error.message);
}

export interface TopicDetail {
  topic: TrendingTopic;
  monitor_name: string | null;
  source_name: string | null;
  source_type: string | null;
  generated_posts: Array<{
    id: string;
    content: string;
    status: GeneratedPostStatus;
    created_at: string;
    model_used: string | null;
    generation_time_ms: number | null;
  }>;
}

export async function getTopicDetail(
  id: string,
  workspaceId: string,
): Promise<TopicDetail> {
  const { data, error } = await request<TopicDetail>(`/api/v1/trends/topics/${id}/get`, {
    method: "POST",
    body: JSON.stringify({ workspace_id: workspaceId }),
  });
  if (error) throw new Error(error.message);
  return data!;
}

export async function generatePostFromTopic(
  topicId: string,
  workspaceId: string,
  templateId?: string,
): Promise<GeneratedPost> {
  const { data, error } = await request<GeneratedPost>(`/api/v1/trends/topics/${topicId}/generate`, {
    method: "POST",
    body: JSON.stringify({
      workspace_id: workspaceId,
      template_id: templateId,
    }),
  });
  if (error) {
    const msg = error.message.toLowerCase();
    // The server says how many drafts the workspace has a day; the fallback is for an answer without that text.
    if (msg === "quota exceeded") throw new Error("This workspace has used its AI post drafts for today. The limit resets at midnight UTC.");
    if (msg.includes("expired")) throw new Error("This topic has expired and can no longer be used to generate posts.");
    throw new Error(error.message);
  }
  return data!;
}

// ---------------------------------------------------------------------------
// Generated Posts API
// ---------------------------------------------------------------------------

export async function listGeneratedPosts(
  workspaceId: string,
  options: { status?: GeneratedPostStatus; limit?: number } = {},
): Promise<GeneratedPost[]> {
  const { data, error } = await request<GeneratedPost[]>("/api/v1/trends/generated/list", {
    method: "POST",
    body: JSON.stringify({
      workspace_id: workspaceId,
      status: options.status,
      limit: options.limit ?? 50,
    }),
  });
  if (error) throw new Error(error.message);
  return data ?? [];
}

export async function updateGeneratedPost(
  id: string,
  workspaceId: string,
  updates: { content?: string; template_id?: string },
): Promise<void> {
  const { error } = await request("/api/v1/trends/generated/update", {
    method: "POST",
    body: JSON.stringify({ id, workspace_id: workspaceId, ...updates }),
  });
  if (error) throw new Error(error.message);
}

/** Applies an instruction to a draft ("shorter", "make the hook a number") and returns the revised text. Nothing is saved until the person applies it. */
export async function reviseGeneratedPost(id: string, workspaceId: string, instruction: string, content?: string): Promise<string> {
  const { data, error } = await request<{ content: string }>(`/api/v1/trends/generated/${id}/revise`, {
    method: "POST",
    body: JSON.stringify({ workspace_id: workspaceId, instruction, ...(content ? { content } : {}) }),
  });
  if (error) throw new Error(error.message);
  return data?.content ?? "";
}

export interface ApproveGeneratedPostInput {
  generated_post_id: string;
  linkedin_account_id: string;
  scheduled_for: string; // ISO datetime string
  timezone?: string;
  external_link?: string;
}

export async function approveGeneratedPost(
  workspaceId: string,
  input: ApproveGeneratedPostInput,
): Promise<string> {
  const { data, error } = await request<{ scheduled_post_id: string }>("/api/v1/trends/generated/" + input.generated_post_id + "/approve", {
    method: "POST",
    body: JSON.stringify({ workspace_id: workspaceId, ...input }),
  });
  if (error) throw new Error(error.message);
  return data!.scheduled_post_id;
}

export async function rejectGeneratedPost(
  id: string,
  workspaceId: string,
  reason?: string,
): Promise<void> {
  const { error } = await request(`/api/v1/trends/generated/${id}/reject`, {
    method: "POST",
    body: JSON.stringify({ workspace_id: workspaceId, reason }),
  });
  if (error) throw new Error(error.message);
}

export interface RescheduleGeneratedPostInput {
  content?: string;
  scheduled_for?: string;
  timezone?: string;
  linkedin_account_id?: string;
  /** null removes the link */
  external_link?: string | null;
}

/** Edit an approved AI post before it goes out (refused once it is publishing or due within a minute). */
export async function rescheduleGeneratedPost(
  id: string,
  workspaceId: string,
  input: RescheduleGeneratedPostInput,
): Promise<void> {
  const { error } = await request(`/api/v1/trends/generated/${id}/reschedule`, {
    method: "POST",
    body: JSON.stringify({ workspace_id: workspaceId, ...input }),
  });
  if (error) throw new Error(error.message);
}

/** Cancel an approved AI post: it goes back to the drafts and will not publish (refused once it is publishing). */
export async function unscheduleGeneratedPost(id: string, workspaceId: string): Promise<void> {
  const { error } = await request(`/api/v1/trends/generated/${id}/unschedule`, {
    method: "POST",
    body: JSON.stringify({ workspace_id: workspaceId }),
  });
  if (error) throw new Error(error.message);
}

// ---------------------------------------------------------------------------
// Calendar API
// ---------------------------------------------------------------------------

export async function getTrendCalendar(
  workspaceId: string,
  from: string,
  to: string,
): Promise<Array<{
  id: string;
  content: string;
  scheduled_for: string;
  linkedin_account_id: string;
  status: GeneratedPostStatus;
}>> {
  const { data, error } = await request<Array<{
    id: string;
    content: string;
    scheduled_for: string;
    linkedin_account_id: string;
    status: GeneratedPostStatus;
  }>>("/api/v1/trends/calendar", {
    method: "POST",
    body: JSON.stringify({ workspace_id: workspaceId, from, to }),
  });
  if (error) throw new Error(error.message);
  return data ?? [];
}

// ---------------------------------------------------------------------------
// Trend Monitors (Phase 9.5 — AI-aggregated monitoring)
// ---------------------------------------------------------------------------

export interface TrendMonitor {
  id: string;
  workspace_id: string;
  user_id: string;
  name: string;
  /** JSON-serialized string[]: the workspace's shared keyword list (every monitor follows it) */
  keywords: string;
  /** JSON-serialized string[] of source types */
  sources: string;
  /** Phase 9.5.2: JSON array of {url, name} for custom RSS feeds */
  custom_rss_feeds: string | null;
  fetch_interval_hours: number;
  last_run_at: string | null;
  last_run_items_analyzed: number | null;
  last_run_trends_persisted: number | null;
  last_error: string | null;
  min_signal_score: number;
  min_item_count: number;
  max_items_per_run: number;
  trend_age_limit_hours: number;
  enabled: number;
  created_at: string;
  updated_at: string;
}

export interface CreateTrendMonitorInput {
  workspace_id: string;
  name: string;
  /** Optional: keywords are ONE list for the workspace. Sending some replaces that list (the same as editing it anywhere else). */
  keywords?: string[];
  /** Mix of built-in source types (hacker_news) and feed catalog keys (feed:techcrunch) */
  sources: string[];
  fetch_interval_hours?: number;
  min_signal_score?: number;
  min_item_count?: number;
  max_items_per_run?: number;
  trend_age_limit_hours?: number;
  enabled?: boolean;
}

export interface UpdateTrendMonitorInput {
  id: string;
  workspace_id: string;
  name?: string;
  /** Replaces the workspace's one keyword list (a monitor has none of its own). Normally left out: use the shared Keywords box. */
  keywords?: string[];
  sources?: string[];
  fetch_interval_hours?: number;
  min_signal_score?: number;
  min_item_count?: number;
  max_items_per_run?: number;
  trend_age_limit_hours?: number;
  enabled?: boolean;
}

export async function listTrendMonitors(workspaceId: string): Promise<TrendMonitor[]> {
  const { data, error } = await request<TrendMonitor[]>("/api/v1/trends/monitors/list", {
    method: "POST",
    body: JSON.stringify({ workspace_id: workspaceId }),
  });
  if (error) throw new Error(error.message);
  return data ?? [];
}

export async function getTrendMonitor(id: string, workspaceId: string): Promise<TrendMonitor> {
  const { data, error } = await request<TrendMonitor>("/api/v1/trends/monitors/get", {
    method: "POST",
    body: JSON.stringify({ id, workspace_id: workspaceId }),
  });
  if (error) throw new Error(error.message);
  return data!;
}

export async function createTrendMonitor(input: CreateTrendMonitorInput): Promise<string> {
  const { data, error } = await request<{ id: string }>("/api/v1/trends/monitors", {
    method: "POST",
    body: JSON.stringify(input),
  });
  if (error) throw new Error(error.message);
  return data!.id;
}

export async function updateTrendMonitor(input: UpdateTrendMonitorInput): Promise<void> {
  const { error } = await request("/api/v1/trends/monitors/update", {
    method: "POST",
    body: JSON.stringify(input),
  });
  if (error) throw new Error(error.message);
}

export async function deleteTrendMonitor(id: string, workspaceId: string): Promise<void> {
  const { error } = await request("/api/v1/trends/monitors/delete", {
    method: "POST",
    body: JSON.stringify({ id, workspace_id: workspaceId }),
  });
  if (error) throw new Error(error.message);
}

export async function runTrendMonitorNow(id: string, workspaceId: string): Promise<void> {
  const { error } = await request("/api/v1/trends/monitors/run", {
    method: "POST",
    body: JSON.stringify({ id, workspace_id: workspaceId }),
  });
  if (error) throw new Error(error.message);
}

export async function listMonitorTopics(
  workspaceId: string,
  options: { monitor_id?: string; min_signal_score?: number; limit?: number } = {},
): Promise<TrendingTopic[]> {
  const { data, error } = await request<TrendingTopic[]>("/api/v1/trends/monitors/topics", {
    method: "POST",
    body: JSON.stringify({
      workspace_id: workspaceId,
      monitor_id: options.monitor_id,
      min_signal_score: options.min_signal_score,
      limit: options.limit ?? 50,
    }),
  });
  if (error) throw new Error(error.message);
  return data ?? [];
}
