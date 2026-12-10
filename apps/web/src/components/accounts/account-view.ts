import type { AccountProvider, EmailRow, LimitFact, LinkedInRow, Meter, StatusInfo, Tone } from "./types";
import { emailStatusInfo, linkedInStatusInfo } from "./accounts-model";
import { emailMeters, linkedInLimitFacts } from "./usage-model";

export interface Chip {
  key: string;
  label: string;
  tone: Tone;
  title?: string;
}

/** One account, the same shape for both providers, so a card and a table row read the same fields. */
export interface AccountView {
  provider: AccountProvider;
  /** Our database id. */
  id: string;
  /** The id the refresh and delete calls are given: the Unipile id for LinkedIn when there is one. */
  apiKey: string;
  name: string;
  subtitle: string;
  avatarUrl?: string;
  status: StatusInfo;
  /** True when the pill is a problem the person can fix. */
  needsFix: boolean;
  meters: Meter[];
  facts: LimitFact[];
  chips: Chip[];
  lastActivity?: string | null;
  /** A short second line under the pill for problem states. */
  problemLine?: string;
  canReconnect: boolean;
  location?: string;
  connections?: number;
  premium?: boolean;
}

export const EMAIL_PROVIDER_LABEL: Record<string, string> = {
  gmail: "Gmail",
  outlook: "Outlook",
  smtp: "Custom SMTP",
  other: "Email",
};

export function emailProviderLabel(provider: string): string {
  return EMAIL_PROVIDER_LABEL[provider] ?? provider.charAt(0).toUpperCase() + provider.slice(1);
}

export function linkedInView(a: LinkedInRow): AccountView {
  const status = linkedInStatusInfo(a.status);
  const needsFix = a.status === "reauth_required" || a.status === "inactive";
  const chips: Chip[] = [];
  return {
    provider: "linkedin",
    id: a.id,
    apiKey: a.account_id || a.id,
    name: a.account_name,
    subtitle: a.headline || "LinkedIn account",
    avatarUrl: a.profile_picture_url,
    status,
    needsFix,
    meters: [],
    facts: linkedInLimitFacts(a),
    chips,
    lastActivity: a.last_activity,
    // A problem is spelled out once, in the Needs you strip above the cards; the card only keeps the pill.
    problemLine: a.status === "pending" ? status.hint : undefined,
    canReconnect: a.status === "active" || a.status === "reauth_required" || a.status === "inactive",
    location: a.location,
    connections: a.connections_count,
    premium: Boolean(a.is_premium),
  };
}

export function emailView(a: EmailRow): AccountView {
  const status = emailStatusInfo(a.status);
  const chips: Chip[] = [{ key: "provider", label: emailProviderLabel(a.provider), tone: "neutral" }];
  if (a.warmup_enabled) chips.push({ key: "warmup", label: "Warmup on", tone: "info", title: "The daily limit ramps up over 14 days." });
  if (!a.imap_configured) chips.push({ key: "imap", label: "Replies not tracked", tone: "warning", title: "No IMAP server is set, so replies and Sent copies cannot be read." });
  if (a.status === "active" && a.daily_limit > 0 && a.sent_today >= a.daily_limit) chips.push({ key: "limit", label: "Daily limit reached", tone: "info" });
  const needsFix = a.status === "error";
  return {
    provider: "email",
    id: a.id,
    apiKey: a.id,
    name: a.name,
    subtitle: a.email_address,
    status,
    needsFix,
    meters: emailMeters(a),
    facts: [],
    chips,
    lastActivity: a.last_sync,
    problemLine: undefined,
    canReconnect: false,
  };
}
