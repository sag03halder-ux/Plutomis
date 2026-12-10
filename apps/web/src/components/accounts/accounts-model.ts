import { clampLimit, LINKEDIN_WEEKLY_LIMIT_KEYS } from "@plutomis/shared-constants";
import type { EmailAccount } from "@/lib/api/accounts-api";
import type {
  AccountProvider,
  EmailRow,
  EmailStatus,
  LinkedInDelays,
  LinkedInRow,
  LinkedInStatus,
  Problem,
  StatusInfo,
} from "./types";

/* ─── API rows to page rows ─────────────────────────────────────────────────────────────────────────────────────── */

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

/**
 * The LinkedIn list answers snake_case rows (formatLinkedInAccountForLegacy); the update call answers the raw database
 * row. Both are read here, and the camelCase shape of the shared type is accepted too.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function mapLinkedInAccount(acc: any): LinkedInRow {
  const status: LinkedInStatus =
    acc.status === "active" ? "active" : acc.status === "reauth_required" ? "reauth_required" : acc.status === "pending" ? "pending" : "inactive";
  const delays: Partial<LinkedInDelays> = {};
  for (const k of ["connection_min_delay", "connection_max_delay", "message_min_delay", "message_max_delay", "inmail_min_delay", "inmail_max_delay"] as const) {
    const v = num(acc[k]);
    if (v !== undefined) delays[k] = v;
  }
  return {
    id: acc.id,
    account_id: acc.account_id ?? acc.unipileAccountId ?? undefined,
    account_name: acc.account_name ?? acc.name ?? "Unknown",
    profile_picture_url: acc.profile_picture_url ?? acc.profilePictureUrl ?? undefined,
    status,
    is_premium: acc.is_premium ?? acc.isPremium ?? false,
    connections_count: acc.connections_count ?? 0,
    location: acc.location ?? undefined,
    headline: acc.headline ?? undefined,
    last_activity: acc.last_activity ?? acc.updatedAt ?? acc.updated_at ?? undefined,
    created_at: acc.created_at ?? acc.createdAt ?? undefined,
    workspace_name: acc.workspace_name ?? undefined,
    weekly_connection_limit: num(acc.weekly_connection_limit),
    weekly_message_limit: num(acc.weekly_message_limit),
    weekly_inmail_limit: num(acc.weekly_inmail_limit),
    delays,
  };
}

/** Email: `name` is the display name, then the from address, then the mailbox itself; never a placeholder like "Email Account". */
export function mapEmailAccount(acc: EmailAccount | undefined | null): EmailRow | null {
  if (!acc) return null;
  const displayName = acc.name || acc.from_email || acc.email_address || "Unnamed account";
  const host = acc.smtp_host ?? "";
  const provider = host.includes("gmail") || host.includes("google") ? "gmail" : host.includes("outlook") || host.includes("microsoft") ? "outlook" : host.includes("smtp.") ? "smtp" : "other";
  const status: EmailStatus = acc.status === "active" ? "active" : acc.status === "error" ? "error" : acc.status === "paused" ? "paused" : "inactive";
  return {
    id: acc.id,
    name: displayName,
    email_address: acc.email_address || "",
    provider: acc.provider || provider,
    status,
    warmup_enabled: Boolean(acc.warmup_enabled),
    daily_limit: acc.daily_limit ?? 50,
    sent_today: acc.sent_today ?? 0,
    last_sync: acc.last_sent_at || acc.last_sync_at || acc.updated_at,
    created_at: acc.created_at,
    workspace_name: acc.workspace_id,
    // Auto-derived IMAP hosts (gmail.com, outlook.com) are written to the row on connect, so presence is the truth.
    imap_configured: Boolean(acc.imap_host && acc.imap_port),
    error_message: acc.error_message ?? null,
  };
}

/** The stored weekly limits as the settings modal starts from them: unset or out of range values are clamped. */
export function startingWeeklyLimits(acc: LinkedInRow) {
  return {
    connection: clampLimit(LINKEDIN_WEEKLY_LIMIT_KEYS.weekly_connection_limit, acc.weekly_connection_limit),
    message: clampLimit(LINKEDIN_WEEKLY_LIMIT_KEYS.weekly_message_limit, acc.weekly_message_limit),
    inmail: clampLimit(LINKEDIN_WEEKLY_LIMIT_KEYS.weekly_inmail_limit, acc.weekly_inmail_limit),
  };
}

/* ─── Status words ──────────────────────────────────────────────────────────────────────────────────────────────── */

export function linkedInStatusInfo(status: LinkedInStatus): StatusInfo {
  switch (status) {
    case "active":
      return { label: "Connected", tone: "success", hint: "Plutomis can send from this account at the pace you set." };
    case "reauth_required":
      return { label: "Needs sign in", tone: "warning", hint: "LinkedIn asked you to sign in again. Campaigns cannot send from this account until you do." };
    case "pending":
      return { label: "Connecting", tone: "info", hint: "Waiting for LinkedIn to finish connecting this account." };
    default:
      return { label: "Disconnected", tone: "danger", hint: "This account is no longer connected to LinkedIn. Reconnect it to send again." };
  }
}

export function emailStatusInfo(status: EmailStatus): StatusInfo {
  switch (status) {
    case "active":
      return { label: "Connected", tone: "success", hint: "Ready to send. It stays inside the daily limit you set." };
    case "paused":
      return { label: "Paused", tone: "neutral", hint: "Skipped when scheduling emails. Turn it back on in Settings." };
    case "error":
      return { label: "Error", tone: "danger", hint: "The last check of this mailbox failed. Check the connection to try again." };
    default:
      return { label: "Not active", tone: "neutral", hint: "This mailbox is not sending right now." };
  }
}

/* ─── What needs a person ───────────────────────────────────────────────────────────────────────────────────────── */

/** Problems come only from the status the API already returns. Nothing is guessed. A paused mailbox is a choice, not a problem. */
export function deriveProblems(linkedin: LinkedInRow[], email: EmailRow[]): Problem[] {
  const out: Problem[] = [];
  for (const a of linkedin) {
    if (a.status === "reauth_required") {
      out.push({
        id: `li-${a.id}`,
        provider: "linkedin",
        accountId: a.id,
        name: a.account_name,
        title: "LinkedIn asked you to sign in again",
        detail: "Campaigns cannot send from this account until you do.",
        action: "reconnect",
        actionLabel: "Sign in again",
      });
    } else if (a.status === "inactive") {
      out.push({
        id: `li-${a.id}`,
        provider: "linkedin",
        accountId: a.id,
        name: a.account_name,
        title: "This account is no longer connected to LinkedIn",
        detail: "Reconnect it so campaigns can send again.",
        action: "reconnect",
        actionLabel: "Reconnect",
      });
    }
  }
  for (const a of email) {
    if (a.status === "error") {
      out.push({
        id: `em-${a.id}`,
        provider: "email",
        accountId: a.id,
        name: a.email_address || a.name,
        title: "The last check of this mailbox failed",
        detail: a.error_message ? `The mail server said: ${a.error_message}` : "Check the connection to see whether it works now.",
        action: "check",
        actionLabel: "Check connection",
      });
    }
  }
  return out;
}

/* ─── The header sentence ───────────────────────────────────────────────────────────────────────────────────────── */

function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}

/** "You have 2 LinkedIn accounts and 1 email account. 1 needs you." */
export function summaryLine(linkedin: LinkedInRow[], email: EmailRow[]): string {
  if (linkedin.length === 0 && email.length === 0) {
    return "Nothing is connected yet. Connect a LinkedIn account or a mailbox so campaigns have somewhere to send from.";
  }
  const parts: string[] = [];
  if (linkedin.length) parts.push(plural(linkedin.length, "LinkedIn account", "LinkedIn accounts"));
  if (email.length) parts.push(plural(email.length, "email account", "email accounts"));
  const base = `You have ${parts.join(" and ")}.`;
  const needs = deriveProblems(linkedin, email).length;
  if (needs > 0) return `${base} ${needs} ${needs === 1 ? "needs" : "need"} you.`;
  const paused = email.filter((a) => a.status === "paused" || a.status === "inactive").length;
  const waiting = linkedin.filter((a) => a.status === "pending").length;
  const total = linkedin.length + email.length;
  if (paused > 0 && paused === total) return `${base} ${total === 1 ? "It is" : "All are"} paused.`;
  if (paused > 0) return `${base} ${paused} ${paused === 1 ? "is" : "are"} paused, the rest are working.`;
  if (waiting > 0) return `${base} ${waiting} ${waiting === 1 ? "is" : "are"} still connecting.`;
  return `${base} Everything is working.`;
}

/** The count that goes next to a tab so a problem on the other side is not missed. */
export function problemCount(problems: Problem[], provider: AccountProvider): number {
  return problems.filter((p) => p.provider === provider).length;
}

/* ─── Time words ────────────────────────────────────────────────────────────────────────────────────────────────── */

/** "Just now", "12 minutes ago", "3 hours ago", "2 days ago", then the date. No value is "Never". */
export function formatRelative(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return "Never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Never";
  const mins = Math.floor((now.getTime() - d.getTime()) / 60000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins} ${mins === 1 ? "minute" : "minutes"} ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} ${days === 1 ? "day" : "days"} ago`;
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "Unknown";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Unknown";
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

/** The compact table appears past this many accounts of one kind. */
export const TABLE_VIEW_THRESHOLD = 6;
