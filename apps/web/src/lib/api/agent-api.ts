/**
 * Client for the Content Automation agent: a streaming chat plus conversations
 * and proposals. Tool results arrive as typed `ui` payloads that the chat
 * renders as components (generative UI): the model never sends markup.
 */

import { API_URL } from "../auth-api";
import { getAuthHeader } from "./api-context";
import { parseSse } from "./sse";
import type { ContentAutomationState, SyncReport } from "./content-automation-api";

// ─── Generative UI payloads (one per tool result type) ──────────────────────

export interface TrendItem {
  id: string;
  name: string;
  summary: string;
  signal: number | null;
  sentiment: string | null;
  sources: number;
  keywords: string[];
  detected: string | null;
}

export interface TrendDetail extends TrendItem {
  why_trending: string | null;
  entities: { companies: string[]; people: string[]; products: string[] };
  source_urls: string[];
  posts_from_this_trend: { id: string; status: string }[];
}

export interface PostItem {
  id: string;
  source: "ai" | "manual";
  status: string;
  preview: string;
  scheduled_for: string | null;
  created: string | null;
}

export interface PostDraft {
  id: string;
  /** null for a post written from the user's own topic */
  trend_id: string | null;
  trend_name: string | null;
  content: string;
  status: string;
  /** The hook formula (post type) the writer used. */
  formula?: { code: string; name: string } | null;
  /** Things the user should know: placeholders to fill, numbers to check, a short draft. */
  notes?: string[];
  /** True when an existing draft was revised in place. */
  revised?: boolean;
}

export interface Change<T> {
  from: T;
  to: T;
}

export interface SetupDiff {
  keywords?: { added: string[]; removed: string[] };
  icp?: Partial<Record<"summary" | "titles" | "industries", Change<string | string[]>>>;
  schedule?: Partial<Record<"days" | "from" | "to" | "timezone", Change<number[] | string>>>;
  daily_comment_limit?: Change<number>;
  run_until?: Change<string | null>;
  comments_use_voice?: Change<boolean>;
  engines?: Partial<Record<"trends" | "engagement", Change<boolean>>>;
  voice?: Record<string, Change<string>>;
}

export interface SetupSummary {
  keywords: string[];
  icp: { summary: string; titles: string[]; industries: string[] };
  schedule: { days: number[]; from: string; to: string; timezone: string };
  daily_comment_limit: number;
  run_until: string | null;
  comments_use_voice: boolean;
  engines: { trends: boolean; engagement: boolean };
  voice: { tone: string; audience: string; description: string; avoid: string; post_style: string };
  saved: boolean;
  monitor: { name: string; on: boolean; keywords: number; last_run: string | null; last_error: string | null } | null;
  feed_accounts: { account: string | null; on: boolean; keywords: number }[];
}

// ─── Workspace tools (migration 59): action cards, confirmations, memory ─────

export interface EntityLink {
  type: string;
  id: string;
  label?: string | null;
}

export interface DetailRow {
  label: string;
  value: string;
}

/** A write the agent did: what changed, where to open it, and Undo when it can still be taken back. */
export interface ActionCardData {
  action_id: string;
  tool: string;
  title: string;
  summary: string;
  status: string;
  entity: EntityLink | null;
  open_url: string | null;
  undoable: boolean;
  details: DetailRow[];
}

/** A step that waits for the person: delete, send a message, book a meeting. Nothing has happened yet. */
export interface ConfirmCardData {
  action_id: string;
  tool: string;
  title: string;
  summary: string;
  details: DetailRow[];
  draft_text: string | null;
  confirm_label: string;
  destructive: boolean;
  reason: string | null;
  /** The goal of an AI-written follow-up: the person can edit it on the card before confirming (null on every other card). */
  editable_goal?: string | null;
  entity: EntityLink | null;
  open_url: string | null;
  expires_at: string | null;
}

/** The Remember chip: a memory the agent proposes. It is stored only when the person confirms. */
export interface MemoryProposalData {
  action_id: string;
  title: string;
  body: string;
  kind: MemoryKind;
  scope: MemoryScope;
  visibility: "private" | "team";
  entity: EntityLink | null;
  can_share: boolean;
  note: string | null;
  expires_at: string | null;
}

export interface MemoryUsedData {
  memories: { id: string; title: string; scope: MemoryScope; kind: MemoryKind }[];
}

/** Typed cards the server builds from a tool result (services/agent/ui-blocks.ts). The browser draws each kind with its own component; nothing here is markup. */
export type UiTone = "neutral" | "good" | "warn" | "bad" | "info";
export type UiSeverity = "high" | "medium" | "low" | "info";
export type UiEntity = "campaign" | "lead_sheet" | "template" | "doc" | "file" | "person" | "company" | "deal" | "task" | "meeting" | "note" | "playbook" | "bot" | "generic";
export interface UiFinding { severity: UiSeverity; title: string; detail?: string; href?: string }
export interface UiListItem { title: string; subtitle?: string; badge?: { label: string; tone: UiTone }; meta?: string[]; href?: string }
export type UiBlock =
  | { kind: "list"; title: string; entity: UiEntity; total?: number; items: UiListItem[]; empty?: string; href?: string }
  | { kind: "record"; title: string; entity: UiEntity; subtitle?: string; status?: { label: string; tone: UiTone }; fields: { label: string; value: string }[]; checks?: { label: string; ok: boolean; hint?: string }[]; href?: string }
  | { kind: "metrics"; title: string; items: { label: string; value: string; hint?: string }[]; note?: string; href?: string }
  | { kind: "funnel"; title: string; period?: string; total?: number; stages: { label: string; count: number | null; step_pct?: number | null; note?: string }[]; findings?: UiFinding[]; href?: string }
  | { kind: "findings"; title: string; score?: number | null; items: UiFinding[]; empty?: string; href?: string }
  | { kind: "checklist"; title: string; score?: number | null; done?: number; total?: number; next?: string; items: { label: string; ok: boolean; hint?: string; href?: string }[]; href?: string }
  | { kind: "briefing"; title: string; summary?: string; items: { title: string; detail?: string; href?: string }[]; href?: string }
  | { kind: "slots"; title: string; timezone?: string; meeting_type_id?: string; slots: { starts_at: string; ends_at: string; label: string }[]; note?: string }
  | { kind: "segments"; title: string; goal?: string; segments: { name: string; summary?: string; titles: string[]; industries: string[]; company_sizes: string[]; evidence?: string[] }[]; note?: string }
  | { kind: "generic"; title: string; fields: { label: string; value: string }[]; href?: string }
  | { kind: "quiet"; text: string; tone?: "neutral" | "bad" }
  | { kind: "question"; id: string; title: string; intro?: string; questions: UiQuestion[] };

/** The question card (ask_choice): the options are built by the server from the person's own records. */
export type QuestionTopic = "campaign" | "lead_sheet" | "sender" | "follow_up_mode";
export interface UiQuestionOption { id: string; label: string; detail?: string; meta?: string[]; recommended?: boolean; kind?: "existing" | "new" }
export interface UiQuestion { topic: QuestionTopic; prompt: string; reason?: string; options: UiQuestionOption[] }
/** The reserved id of the "Something else" option: the answer then carries the person's own words. */
export const OTHER_OPTION_ID = "__other__";
export interface QuestionChoice { topic: QuestionTopic; id: string; other?: string }
export interface QuestionAnswer { topic: QuestionTopic; id: string; label: string }

export type AgentUi =
  | { type: "block"; data: UiBlock }
  | { type: "setup_summary"; data: SetupSummary }
  | { type: "trend_list"; data: { trends: TrendItem[] } }
  | { type: "trend_detail"; data: TrendDetail }
  | { type: "post_list"; data: { posts: PostItem[] } }
  | { type: "post_draft"; data: PostDraft }
  | { type: "proposal"; data: { proposal_id: string; diff: SetupDiff; reason: string | null } }
  | { type: "action_card"; data: ActionCardData }
  | { type: "confirm_card"; data: ConfirmCardData }
  | { type: "memory_proposal"; data: MemoryProposalData }
  | { type: "memory_used"; data: MemoryUsedData }
  | { type: "plan_card"; data: { plan_id: string; plan: import("./copilot-api").Plan } }
  | { type: "open_screen"; data: { href: string; label: string; screen: string; entity_id: string | null; highlight: string[] } };

/** Current state of an action card (the card in the stored message is only the state when it was drawn). */
export interface ActionState {
  status: string;
  undoable: boolean;
  summary?: string;
  open_url?: string | null;
  entity?: EntityLink | null;
}

/** Where the person is and which record is open: structured fields only, never page text. The server checks the record belongs to the workspace. */
export interface PageContext {
  page: string;
  entity_type?: string | null;
  entity_id?: string | null;
}

export type StreamEvent =
  | { event: "conversation"; data: { id: string } }
  | { event: "text"; data: { delta: string } }
  | { event: "tool_start"; data: { id: string; name: string } }
  | { event: "tool_result"; data: { id: string; name: string; ui: AgentUi | null; ok: boolean; error?: string; repeated?: boolean } }
  | { event: "budget"; data: { exhausted: boolean; credits?: boolean } }
  | { event: "done"; data: Record<string, never> }
  | { event: "error"; data: { message: string } };

export interface StoredPart {
  type: "text" | "tool" | "choice";
  text?: string;
  name?: string;
  ui?: AgentUi;
  /** type "choice": the answer to a question card */
  question_id?: string | null;
  answers?: QuestionAnswer[];
}
export interface StoredMessage {
  role: "user" | "assistant" | "tool";
  parts: StoredPart[];
}
export interface ConversationSummary {
  id: string;
  title: string;
  updated_at: string;
}
export interface ConversationDetail {
  id: string;
  title: string;
  messages: StoredMessage[];
  /** current status of each proposal card: pending | applied | dismissed | stale ... */
  proposals: Record<string, string>;
  /** current state of each action card, by action id */
  actions?: Record<string, ActionState>;
}

export class AgentApiError extends Error {
  code: string;
  status: number;
  constructor(message: string, code = "error", status = 0) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

async function readError(res: Response): Promise<AgentApiError> {
  const json = await res.json().catch(() => null);
  const e = json?.error;
  const message = (typeof e === "string" ? e : e?.message) || `HTTP ${res.status}`;
  return new AgentApiError(message, (typeof e === "object" && e?.code) || `http_${res.status}`, res.status);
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
    throw new AgentApiError(err instanceof Error ? err.message : "Network error", "network");
  }
  if (!res.ok) throw await readError(res);
  const json = await res.json().catch(() => null);
  if (!json?.success) throw new AgentApiError("Unexpected response", "bad_response", res.status);
  return json.data as T;
}

/** Streams one agent turn. Resolves when the stream ends; rejects on HTTP errors before streaming starts. */
export async function streamChat(
  workspaceId: string,
  input: { conversationId?: string | null; message: string; pageContext?: PageContext | null; choices?: QuestionChoice[]; questionId?: string },
  onEvent: (e: StreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(`${API_URL}/api/v1/agent/chat`, {
    method: "POST",
    credentials: "include",
    signal,
    headers: { "Content-Type": "application/json", Accept: "text/event-stream", ...getAuthHeader() },
    body: JSON.stringify({ workspace_id: workspaceId, conversation_id: input.conversationId ?? undefined, message: input.message, ...(input.pageContext ? { page_context: input.pageContext } : {}), ...(input.choices ? { choices: input.choices, question_id: input.questionId } : {}) }),
  });
  if (!res.ok || !res.body) throw await readError(res);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const { messages, rest } = parseSse(buffer);
    buffer = rest;
    for (const m of messages) onEvent({ event: m.event, data: m.data } as StreamEvent);
  }
}

export const listConversations = (workspaceId: string) =>
  request<ConversationSummary[]>("/api/v1/agent/conversations/list", { workspace_id: workspaceId });

export const getConversation = (workspaceId: string, conversationId: string) =>
  request<ConversationDetail>("/api/v1/agent/conversations/get", { workspace_id: workspaceId, conversation_id: conversationId });

export const deleteConversation = (workspaceId: string, conversationId: string) =>
  request<unknown>("/api/v1/agent/conversations/delete", { workspace_id: workspaceId, conversation_id: conversationId });

export const applyProposal = (workspaceId: string, proposalId: string) =>
  request<ContentAutomationState & { report: SyncReport }>("/api/v1/agent/proposals/apply", { workspace_id: workspaceId, proposal_id: proposalId });

export const dismissProposal = (workspaceId: string, proposalId: string) =>
  request<unknown>("/api/v1/agent/proposals/dismiss", { workspace_id: workspaceId, proposal_id: proposalId });

// ─── Action cards: the person presses a button ──────────────────────────────

export interface ActionResult {
  status: "done" | "declined" | "undone";
  summary: string;
  undoable?: boolean;
  open_url?: string | null;
  entity?: EntityLink | null;
  memory?: Memory;
}

export const confirmAction = (workspaceId: string, actionId: string, edits?: { title?: string; body?: string; scope?: MemoryScope; goal?: string }) =>
  request<ActionResult>("/api/v1/agent/actions/confirm", { workspace_id: workspaceId, action_id: actionId, ...(edits ? { edits } : {}) });

export const declineAction = (workspaceId: string, actionId: string) =>
  request<ActionResult>("/api/v1/agent/actions/decline", { workspace_id: workspaceId, action_id: actionId });

export const undoAction = (workspaceId: string, actionId: string) =>
  request<ActionResult>("/api/v1/agent/actions/undo", { workspace_id: workspaceId, action_id: actionId });

// ─── Team memory ────────────────────────────────────────────────────────────

export type MemoryKind = "fact" | "preference" | "playbook" | "person_note";
export type MemoryScope = "workspace" | "user";

export interface Memory {
  id: string;
  scope: MemoryScope;
  kind: MemoryKind;
  title: string;
  body: string;
  source: "agent" | "user" | "import";
  visibility: "private" | "team";
  pinned: boolean;
  entity: { type: string; id: string } | null;
  owner_user_id: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  last_used_at: string | null;
  use_count: number;
  version: number;
  archived: boolean;
  archived_at: string | null;
  can_edit: boolean;
  can_pin: boolean;
}

export interface MemoryList {
  items: Memory[];
  total: number;
  settings: { members_can_add_shared: boolean };
  can_add_shared: boolean;
  role: string | null;
}

export interface MemoryListInput {
  q?: string;
  kind?: MemoryKind;
  scope?: "workspace" | "user" | "team";
  include_archived?: boolean;
  pinned?: boolean;
  limit?: number;
  offset?: number;
}

export interface MemoryInput {
  scope: MemoryScope;
  kind?: MemoryKind;
  title: string;
  body: string;
  visibility?: "private" | "team";
  pinned?: boolean;
}

export const memoryApi = {
  list: (workspaceId: string, input: MemoryListInput = {}) => request<MemoryList>("/api/v1/agent/memory/list", { workspace_id: workspaceId, ...input }),
  create: (workspaceId: string, input: MemoryInput) => request<{ memory: Memory }>("/api/v1/agent/memory/create", { workspace_id: workspaceId, ...input }),
  update: (workspaceId: string, id: string, version: number, patch: Partial<Pick<Memory, "title" | "body" | "kind" | "visibility">>) =>
    request<{ memory: Memory }>("/api/v1/agent/memory/update", { workspace_id: workspaceId, id, version, ...patch }),
  archive: (workspaceId: string, id: string, archived: boolean) => request<{ memory: Memory }>("/api/v1/agent/memory/archive", { workspace_id: workspaceId, id, archived }),
  pin: (workspaceId: string, id: string, pinned: boolean) => request<{ memory: Memory }>("/api/v1/agent/memory/pin", { workspace_id: workspaceId, id, pinned }),
  setSharedAllowed: (workspaceId: string, allowed: boolean) =>
    request<{ settings: { members_can_add_shared: boolean } }>("/api/v1/agent/memory/settings", { workspace_id: workspaceId, members_can_add_shared: allowed }),
  export: (workspaceId: string, mode: "mine" | "workspace") =>
    request<{ exported_at: string; count: number; memories: unknown[] }>("/api/v1/agent/memory/export", { workspace_id: workspaceId, mode }),
  erase: (workspaceId: string, mode: "mine" | "workspace", confirm?: string) =>
    request<{ removed: number; proposals_removed: number }>("/api/v1/agent/memory/erase", { workspace_id: workspaceId, mode, ...(confirm ? { confirm } : {}) }),
};
