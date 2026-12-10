/**
 * Realtime helpers: which cached queries an event makes stale, and how long to wait before reconnecting.
 * Events are signals only; nothing in a payload is ever written to the UI directly.
 */

export type QueryKey = readonly unknown[];

export interface RealtimeSignal {
  event: string;
  data: Record<string, unknown>;
}

const str = (v: unknown) => (typeof v === "string" && v ? v : null);

/** Query keys to invalidate for one event. Unknown events invalidate nothing. */
export function keysForEvent(signal: RealtimeSignal, workspaceId: string | null, userId: string | null): QueryKey[] {
  const { event, data } = signal;
  const conversationId = str(data.conversation_id);
  switch (event) {
    case "notification.created":
      return [["notifications", userId]];
    case "message.created":
    case "message.updated":
      return [
        ["comms", workspaceId, "conversations"],
        ["comms", workspaceId, "unread"],
        ...(conversationId
          ? [["comms", workspaceId, "messages", conversationId], ["comms", workspaceId, "replies", conversationId]]
          : []),
      ];
    case "channel.changed":
      return [
        ["comms", workspaceId, "conversations"],
        ["comms", workspaceId, "unread"],
        ...(conversationId ? [["comms", workspaceId, "messages", conversationId]] : []),
      ];
    case "comment.changed": {
      const type = str(data.parent_type);
      const id = str(data.parent_id);
      return [type && id ? ["comms", workspaceId, "record", type, id] : ["comms", workspaceId, "record"]];
    }
    case "inbox.changed":
      // a LinkedIn message or an email arrived, or this person changed state on another device: the unified inbox refetches
      return [["inbox", workspaceId, "list"], ["inbox", workspaceId, "messages"], ["email-inbox", workspaceId]];
    case "task.changed":
      return [["tasks", workspaceId]];
    default:
      return [];
  }
}

/** Exponential backoff with full jitter: 1 s, 2 s, 4 s ... capped at 30 s, never zero (avoids reconnect storms). */
export function backoffDelay(attempt: number, random: () => number = Math.random): number {
  const ceiling = Math.min(30_000, 1_000 * 2 ** Math.max(0, attempt));
  return Math.max(500, Math.round(ceiling * (0.5 + random() * 0.5)));
}
