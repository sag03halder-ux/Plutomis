/**
 * API client for the Content Automation suite: one keyword set, ICP, Brand Voice
 * and schedule that the Trend monitor and Feed Automation both follow.
 */

import { API_URL } from "../auth-api";
import { getAuthHeader } from "./api-context";

export interface Icp {
  summary: string;
  titles: string[];
  industries: string[];
}

export interface Schedule {
  /** 1 (Monday) to 7 (Sunday) */
  days: number[];
  from: string;
  to: string;
  timezone: string;
}

export interface BrandVoice {
  voice_prompt: string;
  voice_tone: string;
  voice_audience: string;
  forbidden_words: string;
  post_style: string;
  post_format: string;
}

export interface Engines {
  trends: boolean;
  engagement: boolean;
}

export interface ContentAutomationSettings {
  keywords: string[];
  icp: Icp;
  schedule: Schedule;
  daily_comment_limit: number;
  /** UTC date, YYYY-MM-DD */
  run_until: string | null;
  comments_use_voice: boolean;
  engines: Engines;
}

export interface MonitorTarget {
  id: string;
  name: string;
  enabled: boolean;
  keyword_count: number;
  last_run_at: string | null;
  last_error: string | null;
  /** Saving will make this existing monitor follow the shared keywords. */
  will_adopt: boolean;
}

export interface FeedTarget {
  id: string;
  account_id: string;
  account_name: string | null;
  is_active: boolean;
  keyword_count: number;
}

export interface ContentAutomationState {
  /** false until the first save; the form is then prefilled from existing engines */
  exists: boolean;
  imported: boolean;
  settings: ContentAutomationSettings;
  voice: BrandVoice;
  targets: {
    monitor: MonitorTarget | null;
    feed: FeedTarget[];
    accounts_available: { id: string; name: string }[];
  };
}

export interface SyncReport {
  monitor: { action: "created" | "adopted" | "updated"; id: string; name: string } | null;
  feed: { updated: number; created: number };
  warnings: string[];
}

export type ContentAutomationForm = ContentAutomationSettings & { voice: BrandVoice };

export class ContentAutomationApiError extends Error {
  code: string;
  constructor(message: string, code = "error") {
    super(message);
    this.code = code;
  }
}

async function request<T>(path: string, body: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json", ...getAuthHeader() },
      body: JSON.stringify(body),
    });
  } catch (err) {
    throw new ContentAutomationApiError(err instanceof Error ? err.message : "Network error", "network");
  }
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.success) {
    const e = json?.error;
    const message = (typeof e === "string" ? e : e?.message) || `HTTP ${res.status}`;
    throw new ContentAutomationApiError(message, (typeof e === "object" && e?.code) || `http_${res.status}`);
  }
  return json.data as T;
}

export const getContentAutomation = (workspaceId: string) =>
  request<ContentAutomationState>("/api/v1/content-automation/settings/get", { workspace_id: workspaceId });

export const saveContentAutomation = (workspaceId: string, form: ContentAutomationForm) =>
  request<ContentAutomationState & { report: SyncReport }>("/api/v1/content-automation/settings", {
    workspace_id: workspaceId,
    ...form,
  });

// ---------------------------------------------------------------------------
// THE keyword list of the workspace (one list for Feed engagement, Trends, posts and Pluto)
// ---------------------------------------------------------------------------

export interface SharedKeywordsView {
  keywords: string[];
  max: number;
  max_length: number;
  used_by: {
    trends: { monitors: number; running: number };
    engagement: { accounts: number; running: number };
  };
}

export type KeywordSource = "trends" | "engagement" | "setup";

export const getSharedKeywords = (workspaceId: string) =>
  request<SharedKeywordsView>("/api/v1/content-automation/keywords/get", { workspace_id: workspaceId });

/** Replaces the one list. Whatever page it is called from, Feed engagement, Trends and Pluto use the new list from their next run. */
export const saveSharedKeywords = (workspaceId: string, keywords: string[], source: KeywordSource) =>
  request<SharedKeywordsView>("/api/v1/content-automation/keywords", { workspace_id: workspaceId, keywords, source });
