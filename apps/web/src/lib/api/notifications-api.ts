/**
 * Notifications: GET /api/v1/notifications and POST /api/v1/notifications/read.
 * Shapes mirror api-server/src/routes/notifications (rows come straight from the
 * `notifications` table, so `read` can be a boolean or a 0/1 number).
 */

import { apiJson } from "./http";

export interface NotificationRow {
  id: string;
  type: string | null;
  title: string | null;
  body: string | null;
  data: unknown;
  read: boolean | number | string | null;
  priority: string | null;
  /** Link to the thing the notification is about; a path inside the app. */
  action_url: string | null;
  created_at: string | null;
}

export interface NotificationsResponse {
  success: boolean;
  notifications: NotificationRow[];
  unread_count: number;
  total: number;
  limit: number;
  offset: number;
}

export function isNotificationRead(n: Pick<NotificationRow, "read">): boolean {
  return n.read === true || n.read === 1 || n.read === "1";
}

export function listNotifications(limit = 20, signal?: AbortSignal): Promise<NotificationsResponse> {
  return apiJson<NotificationsResponse>(`/api/v1/notifications?limit=${limit}`, { signal });
}

export function markNotificationsRead(
  input: { notification_ids: string[] } | { mark_all_read: true },
): Promise<{ success: boolean; updated_count: number }> {
  return apiJson("/api/v1/notifications/read", { method: "POST", body: input });
}
