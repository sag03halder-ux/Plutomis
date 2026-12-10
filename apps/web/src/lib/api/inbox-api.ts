/**
 * The unified inbox (api-server routes/inbox, design doc docs/agentic/design/inbox-redesign.md section 12). The same contract the
 * mobile app uses. Ids are `li:<LinkedIn chat id>` or `em:<email thread id>`; they are URL encoded in a path.
 * The workspace comes from the `x-workspace-id` header that apiJson adds.
 */

import { apiJson } from "./http";

export type InboxView = "needs_reply" | "bot_drafts" | "waiting" | "snoozed" | "done" | "all";
export type InboxChannel = "all" | "linkedin" | "email";
export type IntentLabel = "wants_meeting" | "question" | "interested" | "not_now" | "not_interested" | "out_of_office" | "referral";

export interface InboxCounts {
  needs_reply: number;
  bot_drafts: number;
  waiting: number;
  snoozed: number;
  done: number;
  all: number;
}

export interface InboxItem {
  id: string;
  channel: "linkedin" | "email";
  lead: {
    id: string | null;
    name: string;
    headline: string | null;
    company: string | null;
    avatar_url: string | null;
    stage: string | null;
    hot: boolean;
    score: number | null;
  };
  last_message: { text: string; at: string; from: "them" | "us" | "bot" };
  unread: boolean;
  needs_reply: boolean;
  bot_draft_id: string | null;
  intent: { label: IntentLabel; reason: string } | null;
  snoozed_until: string | null;
  archived: boolean;
  pinned: boolean;
  assigned_to: { id: string; name: string } | null;
  campaign: { id: string; name: string } | null;
  account: { id: string; name: string; kind: string; status?: string } | null;
  /** LinkedIn only: the conversation's account was removed from the workspace. A person chooses the sender, it is never picked for them. */
  account_removed?: boolean;
  meeting: { id: string; starts_at: string } | null;
  also_on: string | null;
  /** additive fields */
  subject: string | null;
  message_count: number | null;
  chat_id: string | null;
  thread_id: string | null;
}

export interface InboxListParams {
  view?: InboxView;
  channel?: InboxChannel;
  campaign_id?: string;
  account_id?: string;
  assigned?: "me";
  hot?: boolean;
  q?: string;
  cursor?: string;
  limit?: number;
}

export interface InboxListResponse {
  success: true;
  items: InboxItem[];
  next_cursor: string | null;
  counts: InboxCounts;
}

export interface StatePatch {
  read?: boolean;
  archived?: boolean;
  snoozed_until?: string | null;
  assigned_to?: string | null;
  pinned?: boolean;
}

export interface AiSummary {
  ai: true;
  eligible: boolean;
  cached: boolean;
  last_message_id: string | null;
  summary: { wants: string; promised: string; open_questions: string[]; /** email threads only */ next_step?: string } | null;
  generated_at: string | null;
}

export interface Suggestion {
  id: string;
  label: string;
  text: string;
}

const qs = (p: Record<string, string | number | boolean | undefined | null>) => {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(p)) if (v !== undefined && v !== null && v !== "" && v !== false) u.set(k, v === true ? "1" : String(v));
  const s = u.toString();
  return s ? `?${s}` : "";
};

const B = "/api/v1/inbox/conversations";
const enc = encodeURIComponent;

export const inboxApi = {
  list: (params: InboxListParams, signal?: AbortSignal) => apiJson<InboxListResponse>(`${B}${qs(params as Record<string, string | number | boolean | undefined>)}`, { signal }),
  patchState: (id: string, patch: StatePatch) => apiJson<{ success: true; id: string }>(`${B}/${enc(id)}/state`, { method: "PATCH", body: patch }),
  bulkState: (ids: string[], patch: StatePatch) => apiJson<{ success: true; updated: string[]; skipped: string[] }>(`${B}/state`, { method: "POST", body: { ids, ...patch } }),
  summary: (id: string, signal?: AbortSignal) => apiJson<{ success: true } & AiSummary>(`${B}/${enc(id)}/summary`, { signal }),
  suggestions: (id: string) => apiJson<{ success: true; ai: true; sent: false; suggestions: Suggestion[] }>(`${B}/${enc(id)}/suggestions`, { method: "POST", body: {} }),
};
