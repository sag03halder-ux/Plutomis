/** Pure helpers for the notification bell. */

export interface AppNotification {
  id: string;
  title: string;
  body: string;
  read: number | boolean;
  created_at: string;
  action_url?: string | null;
  action_label?: string | null;
}

export const isUnread = (n: Pick<AppNotification, "read">): boolean => !(n.read === true || n.read === 1);

/** "just now", "5 min ago", "3 h ago", "2 d ago", or the date after a month. */
export function timeAgo(value: string, now: number = Date.now()): string {
  const t = new Date(value).getTime();
  if (!Number.isFinite(t)) return "";
  const s = Math.round((now - t) / 1000);
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.round(s / 86400)} d ago`;
  return new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

/** Only links inside the app: a notification must not be able to send someone to another site. */
export function safeActionPath(url: string | null | undefined): string | null {
  return url && /^\/(?!\/)/.test(url) ? url : null;
}
