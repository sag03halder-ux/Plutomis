/**
 * Shapes the Accounts page works with. The API rows are mapped into these in accounts-model.ts, so the components
 * never read raw API fields.
 */

export type LinkedInStatus = "active" | "reauth_required" | "pending" | "inactive";
export type EmailStatus = "active" | "paused" | "error" | "inactive";
export type AccountProvider = "linkedin" | "email";

export interface LinkedInDelays {
  connection_min_delay: number;
  connection_max_delay: number;
  message_min_delay: number;
  message_max_delay: number;
  inmail_min_delay: number;
  inmail_max_delay: number;
}

export interface LinkedInRow {
  /** Our database id. */
  id: string;
  /** The Unipile account id; most API calls are keyed by it. */
  account_id?: string;
  account_name: string;
  headline?: string;
  profile_picture_url?: string;
  status: LinkedInStatus;
  is_premium?: boolean;
  connections_count: number;
  location?: string;
  last_activity?: string;
  created_at?: string;
  workspace_name?: string;
  weekly_connection_limit?: number;
  weekly_message_limit?: number;
  weekly_inmail_limit?: number;
  /** Stored delays, when the API returned them. */
  delays: Partial<LinkedInDelays>;
}

export interface EmailRow {
  id: string;
  name: string;
  email_address: string;
  provider: string;
  status: EmailStatus;
  warmup_enabled: boolean;
  daily_limit: number;
  sent_today: number;
  last_sync?: string | null;
  created_at?: string | null;
  workspace_name?: string;
  imap_configured: boolean;
  error_message?: string | null;
}

export type Tone = "success" | "info" | "warning" | "danger" | "neutral";

/** What a pill says and what it means. */
export interface StatusInfo {
  label: string;
  tone: Tone;
  /** One short sentence, shown as a tooltip and read by screen readers. */
  hint: string;
}

export type ProblemAction = "reconnect" | "check";

export interface Problem {
  id: string;
  provider: AccountProvider;
  /** The row id the fix button acts on. */
  accountId: string;
  name: string;
  /** What happened, in plain words. */
  title: string;
  detail?: string;
  action: ProblemAction;
  actionLabel: string;
}

/** A thin bar against a limit: only drawn when the API returned the number used. */
export interface Meter {
  key: string;
  label: string;
  used: number;
  limit: number;
  /** Rounded percent of the limit, never above 100. */
  percent: number;
  tone: Tone;
  /** "12 of 50" for screen readers and the text next to the bar. */
  text: string;
}

export interface LimitFact {
  key: string;
  label: string;
  value: number;
  unit: string;
}
