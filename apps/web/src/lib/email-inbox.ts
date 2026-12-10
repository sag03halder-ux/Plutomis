/** Pure helpers of the email inbox screens (no React), so they can be unit tested. */

import type { EmailAddress, EmailFolder, EmailThreadRow, OutboxStatus } from "@/lib/api/email-inbox-api";

export const UNDO_WINDOW_MS = 10_000;

export const FOLDERS: { id: EmailFolder; label: string }[] = [
  { id: "inbox", label: "Inbox" },
  { id: "starred", label: "Starred" },
  { id: "snoozed", label: "Snoozed" },
  { id: "sent", label: "Sent" },
  { id: "archived", label: "Archived" },
  { id: "all", label: "All mail" },
];

/** "now", "5m", "3h", "Yesterday", "Mon", "Oct 28". */
export function formatThreadTime(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const diff = now.getTime() - d.getTime();
  if (diff < 60_000) return "now";
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)}m`;
  if (d.toDateString() === now.toDateString()) return `${Math.floor(diff / 3600_000)}h`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  if (diff < 6 * 86400_000) return d.toLocaleDateString("en-US", { weekday: "short" });
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) });
}

export function formatFullTime(iso: string): string {
  return new Date(iso).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** Who a thread row shows: the other people, never the mailbox itself; falls back to the mailbox address. */
export function participantsLabel(participants: EmailAddress[], ownAddress: string): string {
  const others = participants.filter((p) => p.address.toLowerCase() !== ownAddress.toLowerCase());
  const list = others.length > 0 ? others : participants;
  if (list.length === 0) return ownAddress;
  const first = list[0]!.name || list[0]!.address;
  return list.length > 1 ? `${first} +${list.length - 1}` : first;
}

export function nameOf(a: EmailAddress): string {
  return a.name || a.address;
}

export function initialsOf(text: string): string {
  const parts = text.replace(/@.*$/, "").split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "?") + (parts.length > 1 ? parts[parts.length - 1]![0]! : "")).toUpperCase();
}

/** The next or previous id in a list; stays on the first item with no current and on the ends. */
export function stepSelection(ids: string[], current: string | null, dir: 1 | -1): string | null {
  if (ids.length === 0) return null;
  const i = current ? ids.indexOf(current) : -1;
  if (i < 0) return ids[0]!;
  return ids[Math.min(Math.max(i + dir, 0), ids.length - 1)]!;
}

/** The thread to open after the current one leaves the list (archive): the one that takes its place, else the one before. */
export function selectionAfterRemoval(ids: string[], removed: string): string | null {
  const i = ids.indexOf(removed);
  if (i < 0) return null;
  return ids[i + 1] ?? ids[i - 1] ?? null;
}

export interface SnoozePreset {
  id: string;
  label: string;
  at: Date;
}

/** Later today (3 hours, only before 5 pm), tomorrow 8 am, this weekend (Saturday 9 am), next week (Monday 8 am). */
export function snoozePresets(now = new Date()): SnoozePreset[] {
  const at = (d: Date, h: number) => {
    const x = new Date(d);
    x.setHours(h, 0, 0, 0);
    return x;
  };
  const out: SnoozePreset[] = [];
  if (now.getHours() < 17) out.push({ id: "later", label: "Later today", at: new Date(now.getTime() + 3 * 3600_000) });
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  out.push({ id: "tomorrow", label: "Tomorrow morning", at: at(tomorrow, 8) });
  const sat = new Date(now);
  sat.setDate(now.getDate() + ((6 - now.getDay() + 7) % 7 || 7));
  if (now.getDay() !== 5 && now.getDay() !== 6) out.push({ id: "weekend", label: "This weekend", at: at(sat, 9) });
  const mon = new Date(now);
  mon.setDate(now.getDate() + ((1 - now.getDay() + 7) % 7 || 7));
  out.push({ id: "next-week", label: "Next week", at: at(mon, 8) });
  return out;
}

/** Turns the address fields the person typed ("Ada <ada@x.com>, bob@y.com") into a list, dropping what is not an address. */
export function parseRecipients(text: string): string[] {
  const out: string[] = [];
  for (const part of text.split(/[,;\n]/)) {
    const m = /<([^>]+)>/.exec(part);
    const addr = (m ? m[1]! : part).trim().toLowerCase();
    if (/^[^\s@,;<>()"]+@[^\s@,;<>()"]+\.[^\s@,;<>()"]+$/.test(addr) && !out.includes(addr)) out.push(addr);
  }
  return out;
}

export const addressesToText = (list: EmailAddress[]) => list.map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)).join(", ");

/** The sanitised HTML with its blocked remote images switched on, for a person who chose "Load images" on one message. */
export function enableImages(html: string): string {
  return html.replace(/\sdata-blocked-src=/g, " src=");
}

/**
 * The document shown in the sandboxed iframe: no scripts can run (the iframe has no allow-scripts), a CSP forbids everything but inline
 * styles and, only when asked, images over https; links open in a new tab.
 */
export function messageFrameDoc(html: string, loadImages: boolean): string {
  const body = loadImages ? enableImages(html) : html;
  const csp = `default-src 'none'; style-src 'unsafe-inline'; img-src data:${loadImages ? " https: http:" : ""}`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank"><style>
html{color-scheme:light}body{margin:0;padding:0;font:14px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;color:#1f2937;background:#fff;word-wrap:break-word;overflow-wrap:anywhere}
img{max-width:100%;height:auto}table{max-width:100%}a{color:#2563eb}blockquote{margin:8px 0;padding-left:12px;border-left:3px solid #e5e7eb;color:#4b5563}pre{white-space:pre-wrap}
img[data-blocked-src]{display:inline-block;min-width:24px;min-height:24px;background:#f3f4f6;border:1px dashed #d1d5db}
</style></head><body>${body}</body></html>`;
}

export function humanSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const BLOCKED: Record<string, string> = {
  too_large: "too large to store",
  type_not_allowed: "file type not allowed",
  content_mismatch: "does not match its type",
  empty: "empty file",
  tiny_image: "signature image",
  storage_unavailable: "not stored",
  import_failed: "could not be stored",
};
export const blockedReasonLabel = (reason: string | null) => (reason ? BLOCKED[reason] ?? "not stored" : "not stored");

/** Plain copy for what the server says when a send is refused or fails. */
export function sendFailureMessage(status: OutboxStatus, reason: string | null, error: string | null): string {
  if (reason === "suppressed") return "Not sent: this person asked not to be contacted.";
  if (reason === "blacklisted") return "Not sent: this address is on the email blacklist.";
  if (reason === "daily_limit") return "Not sent: the account reached its daily sending limit.";
  if (reason === "account_not_active") return "Not sent: the email account is not active.";
  if (reason === "unknown_outcome") return "The send did not finish. Check the Sent folder before sending again.";
  return `Not sent${error ? `: ${error}` : status === "failed" ? "." : ""}`;
}

export function threadHasLink(t: Pick<EmailThreadRow, "person_id" | "lead_id">) {
  return !!(t.person_id || t.lead_id);
}

/** Does the thread leave the current folder when this mark is applied? (so the list can drop it at once) */
export function leavesFolder(folder: EmailFolder, action: string): boolean {
  if (folder === "inbox") return action === "archive" || action === "snooze";
  if (folder === "starred") return action === "unstar";
  if (folder === "snoozed") return action === "unsnooze" || action === "archive";
  if (folder === "archived") return action === "unarchive";
  return false;
}
