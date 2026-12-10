/**
 * API client for conversations (LinkedIn chats & email replies)
 *
 * All requests send cookies (for browser session) and accept JSON responses.
 * Returns { data, error } shape.
 */

import { API_URL } from "../auth-api";
import { getAuthHeader } from "./api-context";
import type { AttachmentRef } from "../message-attachments";
import { readApiError, type ConversationError } from "./account-removed";

interface ChatItem {
  id: string;
  attendee_provider_id?: string;
  [key: string]: unknown;
}

interface ChatListResponse {
  items: ChatItem[];
  cursor: string | null;
  has_more: boolean;
}

interface MessageItem {
  id: string;
  [key: string]: unknown;
}

interface MessagesResponse {
  items: MessageItem[];
  total_count: number;
  cursor?: string;
  chat_id_refreshed?: boolean;
  new_chat_id?: string;
  /** set when the account the app named was removed and the server read the conversation through the lead's current account instead */
  account_resolved?: boolean;
  resolved_account_id?: string;
}

interface SendMessageResponse {
  success: boolean;
  sent: boolean;
  chat_id: string;
  account_id: string;
  message_id?: string;
}

async function request<T>(
  path: string,
  options: RequestInit = {},
): Promise<{ data: T | null; error: ConversationError | null }> {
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

    const body = await response.json();

    if (!response.ok || !body.success) {
      return { data: null, error: readApiError(body) };
    }

    return { data: body.data ?? body ?? null, error: null };
  } catch (err: any) {
    return {
      data: null,
      error: { message: err?.message || "Network error" },
    };
  }
}

/**
 * Custom response handler for GET /api/v1/chats/:id/messages
 * The backend returns { success, messages, ... } — NOT wrapped under `data`.
 * We normalize it so callers get { items, total_count, ... } consistently.
 */
async function requestChatMessages<T>(
  path: string,
  options: RequestInit = {},
): Promise<{ data: T | null; error: ConversationError | null }> {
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

    const body = await response.json();

    if (!response.ok || !body.success) {
      return { data: null, error: readApiError(body) };
    }

    // Backend returns { success, messages, total_count, ... } — normalize to { items, ... }
    const normalized: Partial<MessagesResponse> = {
      items: Array.isArray(body.messages) ? body.messages : [],
      total_count: body.total_count ?? 0,
      cursor: body.cursor ?? undefined,
      chat_id_refreshed: body.chat_id_refreshed,
      new_chat_id: body.new_chat_id,
      account_resolved: body.account_resolved,
      resolved_account_id: body.resolved_account_id,
    };

    return { data: normalized as T, error: null };
  } catch (err: any) {
    return {
      data: null,
      error: { message: err?.message || "Network error" },
    };
  }
}

export const conversationsApi = {
  // ============ LINKEDIN CHATS ============

  /**
   * POST /api/v1/chats/list
   * List conversations (inbox) for a LinkedIn account
   */
  listChats: (data: {
    account_id: string;
    cursor?: string;
    limit?: number;
  }) =>
    request<ChatListResponse>("/api/v1/chats/list", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/chats/messages
   * Get messages in a conversation
   * Backend returns { success, messages, total_count, ... } — normalized here.
   */
  getMessages: (data: {
    chat_id: string;
    account_id: string;
    cursor?: string;
    limit?: number;
    lead_id?: string;
  }) =>
    requestChatMessages<MessagesResponse>("/api/v1/chats/messages", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/chats/message
   * Send a message in a conversation
   */
  sendMessage: (data: {
    chat_id: string;
    account_id: string;
    text: string;
    lead_id?: string;
    /** files for this message: references to workspace Files, or the current pitch deck (read from storage when it is sent) */
    attachments?: AttachmentRef[];
  }) =>
    request<SendMessageResponse>("/api/v1/chats/message", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/chats/details
   * Get chat conversation details
   */
  getChatDetails: (data: {
    chat_id: string;
    account_id: string;
  }) =>
    request<Record<string, unknown>>("/api/v1/chats/details", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/chats/lead-chats
   * Get chats for a specific lead
   */
  getLeadChats: (data: {
    lead_id?: string;
    account_id?: string;
    workspace_id?: string;
  }) =>
    request<{
      data: Array<{ chat_id: string; lead_id?: string; profile_id?: string; name?: string }>;
      total_chats: number;
      matched_chats: number;
    }>("/api/v1/chats/lead-chats", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/chats/refresh-ids
   * Refresh chat IDs for all leads in a workspace
   */
  refreshChatIds: (data: { account_id: string }) =>
    request<{
      success: boolean;
      message: string;
      refreshed: number;
      total_leads_checked: number;
      chats_found: number;
    }>("/api/v1/chats/refresh-ids", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/chats/simulate-message
   * Simulate receiving a message (for testing)
   */
  simulateMessage: (data: {
    chat_id: string;
    text: string;
    is_from_me?: boolean;
  }) =>
    request<{
      success: boolean;
      simulated: boolean;
      chat_id: string;
      text: string;
    }>("/api/v1/chats/simulate-message", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  // ============ EMAIL REPLIES ============

  /**
   * POST /api/v1/email-replies/process
   * Process an email reply (mark as handled)
   */
  processEmailReply: (data: { reply_id: string }) =>
    request<{
      success: boolean;
      message: string;
      reply_id: string;
    }>("/api/v1/email-replies/process", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/email-replies/handle
   * Handle email reply (alias for process)
   */
  handleEmailReply: (data: { reply_id?: string; email_reply_id?: string }) =>
    request<{
      success: boolean;
      message: string;
      reply_id: string;
    }>("/api/v1/email-replies/handle", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  /**
   * POST /api/v1/email-replies/track
   * Track email events (delivered, opened, clicked, bounced)
   */
  trackEmailEvent: (data: {
    event_type: "delivered" | "opened" | "clicked" | "bounced" | "failed" | "unsubscribed";
    workspace_id?: string;
    email_account_id?: string;
    lead_id?: string;
    enrollment_id?: string;
    message_id?: string;
    metadata?: Record<string, unknown>;
  }) =>
    request<{
      success: boolean;
      tracked: boolean;
      event_id: string;
      event_type: string;
      timestamp: string;
    }>("/api/v1/email-replies/track", {
      method: "POST",
      body: JSON.stringify(data),
    }),
};

export type {
  ChatItem,
  ChatListResponse,
  MessageItem,
  MessagesResponse,
  SendMessageResponse,
};
