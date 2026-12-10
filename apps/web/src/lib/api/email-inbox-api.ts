/**
 * Unified email inbox: /api/v1/inbox/email. Shapes follow api-server routes/inbox-email. The workspace comes from the
 * `x-workspace-id` header that apiJson adds.
 */

import type { AttachmentRef } from "../message-attachments";
import { apiJson } from "./http";
import type { PersonRow } from "./crm-api";

export interface MemberRef {
  user_id: string;
  name: string;
  avatar_url: string | null;
}

export interface EmailAddress {
  address: string;
  name: string | null;
}

export type EmailFolder = "inbox" | "sent" | "starred" | "snoozed" | "archived" | "all";

export interface InboxAccount {
  id: string;
  name: string;
  email_address: string;
  provider: string;
  kind: "imap" | "unipile" | string;
  status: string;
  shared: boolean;
  enabled: boolean;
  scope: "all" | "leads_only" | string;
  mine: boolean;
  owner: MemberRef | null;
  can_send: boolean;
  can_manage: boolean;
  imap_configured: boolean;
  last_synced_at: string | null;
  last_error: string | null;
}

export interface EmailThreadRow {
  id: string;
  email_account_id: string;
  account: { id: string; email_address: string; name: string; shared: boolean };
  subject: string;
  snippet: string;
  participants: EmailAddress[];
  message_count: number;
  last_message_at: string;
  last_inbound_at: string | null;
  last_outbound_at: string | null;
  has_attachments: boolean;
  unread: boolean;
  starred: boolean;
  archived: boolean;
  snoozed_until: string | null;
  needs_reply: boolean;
  assignee: MemberRef | null;
  person_id: string | null;
  lead_id: string | null;
  link_source: "email_match" | "manual" | "unlinked" | null;
  linked_name: string | null;
}

export interface EmailAttachment {
  id: string;
  message_id: string;
  name: string;
  mime: string | null;
  size_bytes: number;
  inline: boolean;
  content_id: string | null;
  status: "stored" | "provider" | "blocked";
  blocked_reason: string | null;
  downloadable: boolean;
}

export interface EmailMessage {
  id: string;
  direction: "in" | "out";
  from: EmailAddress;
  to: EmailAddress[];
  cc: EmailAddress[];
  bcc: EmailAddress[];
  subject: string;
  sent_at: string;
  body_text: string;
  /** Sanitised on the server. Remote images are not in `src` (see data-blocked-src). */
  body_html: string | null;
  remote_images: number;
  trackers_removed: number;
  source: string;
  sent_by_user_id: string | null;
  attachments: EmailAttachment[];
}

export interface EmailDraft {
  id: string;
  email_account_id: string;
  thread_id: string | null;
  kind: "compose" | "reply" | "forward";
  to: EmailAddress[];
  cc: EmailAddress[];
  bcc: EmailAddress[];
  subject: string;
  body: string;
  version: number;
  updated_at: string;
}

export interface EmailThreadDetail {
  thread: EmailThreadRow;
  messages: EmailMessage[];
  participants: (EmailAddress & { is_self: boolean })[];
  drafts: EmailDraft[];
  state: { read_at: string | null; force_unread: boolean };
  permissions: { can_reply: boolean; can_manage: boolean };
  attachment_note: string;
}

export interface EmailCounts {
  inbox_unread: number;
  inbox: number;
  starred: number;
  snoozed: number;
  assigned_to_me: number;
  drafts: number;
}

export type OutboxStatus = "queued" | "sending" | "sent" | "canceled" | "failed" | "blocked";

export interface EmailOutbox {
  id: string;
  status: OutboxStatus;
  reason: string | null;
  error: string | null;
  kind: "compose" | "reply" | "forward";
  thread_id: string | null;
  email_account_id: string;
  to: EmailAddress[];
  cc: EmailAddress[];
  bcc: EmailAddress[];
  subject: string;
  body: string;
  draft_id: string | null;
  /** files attached to the queued message (references to workspace Files, or the current pitch deck) */
  attachments?: AttachmentRef[];
  send_at: string;
  sent_at: string | null;
  sent_message_id: string | null;
  can_undo: boolean;
  undo_ms: number;
}

export interface ThreadListParams {
  folder: EmailFolder;
  email_account_id?: string;
  assignee?: string;
  unread?: boolean;
  linked?: boolean;
  /** Only the threads linked to this person or this lead (the API has always accepted both). */
  person_id?: string;
  lead_id?: string;
  q?: string;
  cursor?: string | null;
  limit?: number;
}

export type MarkAction = "read" | "unread" | "archive" | "unarchive" | "star" | "unstar" | "snooze" | "unsnooze";

export interface ComposeInput {
  email_account_id: string;
  to: string;
  cc?: string;
  bcc?: string;
  subject?: string;
  body: string;
  draft_id?: string;
  attachments?: AttachmentRef[];
}

const B = "/api/v1/inbox/email";

function qs(params: Record<string, unknown>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "" || v === false) continue;
    sp.set(k, v === true ? "1" : String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}

/** AI helpers of the email inbox. Always drafts: `sent` is false and nothing is queued. */
export interface EmailAiSuggestion {
  id: string;
  label: string;
  text: string;
}
export interface EmailAiSuggestions {
  ai: true;
  sent: false;
  subject: string;
  suggestions: EmailAiSuggestion[];
  /** how many of the model's drafts were thrown away for breaking a red line or another rule */
  dropped: number;
}
export interface EmailAiReply {
  ai: true;
  sent: false;
  subject: string;
  draft: { text: string };
  instruction: string;
}

export const emailInboxApi = {
  accounts: (signal?: AbortSignal) => apiJson<{ accounts: InboxAccount[] }>(`${B}/accounts`, { signal }).then((r) => r.accounts),
  updateAccount: (id: string, patch: Partial<Pick<InboxAccount, "shared" | "enabled" | "scope">>) =>
    apiJson<{ account: InboxAccount }>(`${B}/accounts/${id}`, { method: "PATCH", body: patch }).then((r) => r.account),
  syncAccount: (id: string, days = 7) => apiJson<{ fetched: number; inserted: number; skipped: number; error?: string }>(`${B}/accounts/${id}/sync`, { method: "POST", body: { days } }),
  counts: (signal?: AbortSignal) => apiJson<{ counts: EmailCounts }>(`${B}/counts`, { signal }).then((r) => r.counts),
  threads: (params: ThreadListParams, signal?: AbortSignal) =>
    apiJson<{ threads: EmailThreadRow[]; next_cursor: string | null }>(`${B}/threads${qs({ ...params, cursor: params.cursor ?? undefined })}`, { signal }),
  thread: (id: string, signal?: AbortSignal) => apiJson<EmailThreadDetail & { success: true }>(`${B}/threads/${id}`, { signal }),
  bulk: (ids: string[], action: MarkAction, until?: string) => apiJson<{ updated: number }>(`${B}/threads/bulk`, { method: "POST", body: { ids, action, until } }),
  assign: (id: string, userId: string | null) => apiJson<{ thread: EmailThreadRow }>(`${B}/threads/${id}/assign`, { method: "POST", body: { user_id: userId } }),
  link: (id: string, input: { person_id?: string; lead_id?: string; unlink?: boolean }) => apiJson<{ thread: EmailThreadRow }>(`${B}/threads/${id}/link`, { method: "POST", body: input }),
  personRow: (id: string, signal?: AbortSignal) => apiJson<{ row: PersonRow | null }>(`${B}/threads/${id}/person-row`, { signal }).then((r) => r.row),
  reply: (id: string, input: { body: string; to?: string; cc?: string; bcc?: string; subject?: string; reply_all?: boolean; draft_id?: string; attachments?: AttachmentRef[] }) =>
    apiJson<{ outbox: EmailOutbox }>(`${B}/threads/${id}/reply`, { method: "POST", body: input }).then((r) => r.outbox),
  forward: (id: string, input: { to: string; cc?: string; body?: string; draft_id?: string; attachments?: AttachmentRef[] }) =>
    apiJson<{ outbox: EmailOutbox }>(`${B}/threads/${id}/forward`, { method: "POST", body: input }).then((r) => r.outbox),
  compose: (input: ComposeInput) => apiJson<{ outbox: EmailOutbox }>(`${B}/compose`, { method: "POST", body: input }).then((r) => r.outbox),
  outbox: (id: string, signal?: AbortSignal) => apiJson<{ outbox: EmailOutbox }>(`${B}/outbox/${id}`, { signal }).then((r) => r.outbox),
  undo: (id: string) => apiJson<{ outbox: EmailOutbox }>(`${B}/outbox/${id}/undo`, { method: "POST" }).then((r) => r.outbox),
  drafts: (signal?: AbortSignal) => apiJson<{ drafts: EmailDraft[] }>(`${B}/drafts`, { signal }).then((r) => r.drafts),
  saveDraft: (id: string, input: { email_account_id: string; thread_id?: string | null; kind: string; to?: string; cc?: string; bcc?: string; subject?: string; body: string }) =>
    apiJson<{ draft: EmailDraft }>(`${B}/drafts/${id}`, { method: "PUT", body: input }).then((r) => r.draft),
  deleteDraft: (id: string) => apiJson<{ success: true }>(`${B}/drafts/${id}`, { method: "DELETE" }),
  aiSuggestions: (id: string) => apiJson<EmailAiSuggestions & { success: true }>(`${B}/threads/${id}/ai/suggestions`, { method: "POST", body: {} }),
  aiReply: (id: string, instruction?: string) => apiJson<EmailAiReply & { success: true }>(`${B}/threads/${id}/ai/reply`, { method: "POST", body: instruction?.trim() ? { instruction: instruction.trim() } : {} }),
  attachmentPath: (id: string) => `${B}/attachments/${id}/download`,
};
