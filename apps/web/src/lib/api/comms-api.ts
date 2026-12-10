/**
 * Team communication: channels, direct messages and comments on records.
 * Mirrors api-server/src/routes/comms (responses are { success, data }).
 */

import { apiJson } from "./http";

export type ConversationKind = "channel" | "dm" | "record";

export interface Conversation {
  id: string;
  kind: ConversationKind;
  name: string | null;
  topic: string | null;
  visibility: "public" | "private";
  archived: boolean;
  parent_type: string | null;
  parent_id: string | null;
  created_at: string | null;
  joined?: boolean;
  member_count?: number;
  /** DMs: everyone in it, including you. */
  member_ids?: string[];
  unread_count: number;
  last_message_at?: string | null;
  my_role?: "owner" | "member";
  muted?: boolean;
  notify_level?: "all" | "mentions" | "none";
}

export interface Reaction {
  emoji: string;
  count: number;
  reacted_by_me: boolean;
  user_ids: string[];
}

export interface CommsMessage {
  id: string;
  seq: number;
  conversation_id: string;
  thread_root_id: string | null;
  author_kind: "user" | "agent";
  author_user_id: string | null;
  /** null when deleted */
  body_md: string | null;
  deleted: boolean;
  edited_at: string | null;
  created_at: string | null;
  agent_requested: boolean;
  reply_count: number;
  last_reply_at: string | null;
  reactions: Reaction[];
}

export interface MessagePage {
  messages: CommsMessage[];
  has_more: boolean;
  next_cursor: string | null;
}

export interface RecordCommentsPage extends MessagePage {
  conversation_id: string | null;
  total: number;
}

export interface RepliesPage {
  root: CommsMessage;
  replies: CommsMessage[];
  has_more: boolean;
  next_cursor: string | null;
}

/** Same set as the server (api-server services/comms.service.ts EMOJIS). */
export const REACTION_EMOJIS = ["👍", "❤️", "😂", "🎉", "👀", "🙏", "✅", "🚀"] as const;

const BASE = "/api/v1/comms";
type Res<T> = { success: true; data: T };
const unwrap = async <T>(p: Promise<Res<T>>) => (await p).data;

export const commsApi = {
  listConversations: (scope: "mine" | "browse", signal?: AbortSignal) =>
    unwrap(apiJson<Res<{ conversations: Conversation[]; unread_total: number }>>(`${BASE}/conversations?scope=${scope}`, { signal })),
  unread: (signal?: AbortSignal) => unwrap(apiJson<Res<{ unread_total: number }>>(`${BASE}/unread`, { signal })),
  createChannel: (body: { name: string; topic?: string; visibility: "public" | "private"; member_ids?: string[] }) =>
    unwrap(apiJson<Res<Conversation>>(`${BASE}/conversations`, { method: "POST", body })),
  updateChannel: (id: string, body: { name?: string; topic?: string | null; archived?: boolean }) =>
    unwrap(apiJson<Res<Conversation>>(`${BASE}/conversations/${id}`, { method: "PATCH", body })),
  join: (id: string) => unwrap(apiJson<Res<Conversation>>(`${BASE}/conversations/${id}/join`, { method: "POST" })),
  leave: (id: string) => unwrap(apiJson<Res<{ left: boolean }>>(`${BASE}/conversations/${id}/leave`, { method: "POST" })),
  invite: (id: string, userId: string) =>
    unwrap(apiJson<Res<{ added: boolean }>>(`${BASE}/conversations/${id}/members`, { method: "POST", body: { user_id: userId } })),
  members: (id: string, signal?: AbortSignal) =>
    unwrap(apiJson<Res<{ members: { user_id: string; role: string; joined_at: string | null }[] }>>(`${BASE}/conversations/${id}/members`, { signal })),
  openDm: (userIds: string[]) =>
    unwrap(apiJson<Res<{ conversation: Conversation; created: boolean }>>(`${BASE}/dm`, { method: "POST", body: { user_ids: userIds } })),

  messages: (id: string, before: string | null, signal?: AbortSignal) =>
    unwrap(apiJson<Res<MessagePage>>(`${BASE}/conversations/${id}/messages?limit=50${before ? `&before=${before}` : ""}`, { signal })),
  replies: (id: string, rootId: string, signal?: AbortSignal) =>
    unwrap(apiJson<Res<RepliesPage>>(`${BASE}/conversations/${id}/messages/${rootId}/replies?limit=100`, { signal })),
  post: (id: string, body_md: string, thread_root_id?: string) =>
    unwrap(apiJson<Res<CommsMessage>>(`${BASE}/conversations/${id}/messages`, { method: "POST", body: { body_md, thread_root_id } })),
  edit: (id: string, messageId: string, body_md: string) =>
    unwrap(apiJson<Res<CommsMessage>>(`${BASE}/conversations/${id}/messages/${messageId}`, { method: "PATCH", body: { body_md } })),
  remove: (id: string, messageId: string) =>
    unwrap(apiJson<Res<{ deleted: boolean }>>(`${BASE}/conversations/${id}/messages/${messageId}`, { method: "DELETE" })),
  react: (id: string, messageId: string, emoji: string, on: boolean) =>
    on
      ? unwrap(apiJson<Res<{ reactions: Reaction[] }>>(`${BASE}/conversations/${id}/messages/${messageId}/reactions`, { method: "POST", body: { emoji } }))
      : unwrap(apiJson<Res<{ reactions: Reaction[] }>>(`${BASE}/conversations/${id}/messages/${messageId}/reactions?emoji=${encodeURIComponent(emoji)}`, { method: "DELETE" })),
  markRead: (id: string, uptoSeq?: number) =>
    unwrap(apiJson<Res<{ unread_count: number }>>(`${BASE}/conversations/${id}/read`, { method: "POST", body: uptoSeq !== undefined ? { upto_seq: uptoSeq } : {} })),

  recordComments: (type: string, id: string, before: string | null, signal?: AbortSignal) =>
    unwrap(apiJson<Res<RecordCommentsPage>>(`${BASE}/record/${type}/${encodeURIComponent(id)}?limit=50${before ? `&before=${before}` : ""}`, { signal })),
  postRecordComment: (type: string, id: string, body_md: string) =>
    unwrap(apiJson<Res<{ conversation_id: string; message: CommsMessage }>>(`${BASE}/record/${type}/${encodeURIComponent(id)}`, { method: "POST", body: { body_md } })),
};
