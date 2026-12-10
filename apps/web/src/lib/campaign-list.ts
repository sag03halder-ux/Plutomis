/**
 * Pure helpers of the Campaigns list: status tabs and their counts, filtering, sorting, the "x of y" phrases, relative times, the
 * wording of reason chips and which bulk action applies to which campaign. No React, no network.
 */
import type { CampaignOverviewRow, ReasonCode } from "@/lib/api/campaign-overview-api";

export type StatusTab = "all" | "active" | "paused" | "draft" | "completed";
export const STATUS_TABS: Array<{ value: StatusTab; label: string }> = [
  { value: "all", label: "All" },
  { value: "active", label: "Active" },
  { value: "paused", label: "Paused" },
  { value: "draft", label: "Draft" },
  { value: "completed", label: "Completed" },
];

export type SortKey = "recent" | "name" | "last_send" | "accepted_rate";
export const SORTS: Array<{ value: SortKey; label: string }> = [
  { value: "recent", label: "Active first" },
  { value: "name", label: "Name" },
  { value: "last_send", label: "Last send" },
  { value: "accepted_rate", label: "Accepted rate" },
];

/** What the list needs from a campaign row (the API row has many more fields). */
export interface ListCampaign {
  id: string;
  name?: string | null;
  status?: string | null;
  total_leads?: number | null;
  sent_count?: number | null;
  accepted_count?: number | null;
  messages_sent_count?: number | null;
  replies_received_count?: number | null;
  updated_at?: string | null;
  created_at?: string | null;
  source_type?: string | null;
  lead_sheet_type?: string | null;
  /** The API sends a list, the shared type says a JSON string: both are read. */
  linkedin_account_ids?: string[] | string | null;
  linkedin_account_id?: string | null;
}

export const campaignStatus = (c: Pick<ListCampaign, "status">): string => String(c.status || "draft").toLowerCase();

export function countByStatus(campaigns: ListCampaign[]): Record<StatusTab, number> {
  const out: Record<StatusTab, number> = { all: campaigns.length, active: 0, paused: 0, draft: 0, completed: 0 };
  for (const c of campaigns) {
    const s = campaignStatus(c);
    if (s === "active" || s === "paused" || s === "draft" || s === "completed") out[s] += 1;
  }
  return out;
}

export function campaignSenderIds(c: ListCampaign): string[] {
  let ids: string[] = [];
  const raw = c.linkedin_account_ids;
  if (Array.isArray(raw)) ids = raw;
  else if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) ids = parsed;
    } catch {
      ids = [];
    }
  }
  return ids.length > 0 ? ids : c.linkedin_account_id ? [c.linkedin_account_id] : [];
}

export interface ListFilters {
  status: StatusTab;
  q: string;
  /** A LinkedIn account id, or "" for any. */
  account: string;
}

export function filterCampaigns(campaigns: ListCampaign[], f: ListFilters): ListCampaign[] {
  const q = f.q.trim().toLowerCase();
  return campaigns.filter((c) => {
    if (f.status !== "all" && campaignStatus(c) !== f.status) return false;
    if (q && !(c.name || "").toLowerCase().includes(q)) return false;
    if (f.account && !campaignSenderIds(c).includes(f.account)) return false;
    return true;
  });
}

/** Accepted of invites sent, 0 to 1, or null when nothing was sent (no rate from zero). */
export const acceptedRate = (c: ListCampaign): number | null => ((c.sent_count ?? 0) > 0 ? (c.accepted_count ?? 0) / (c.sent_count ?? 1) : null);

const RANK: Record<string, number> = { active: 0, paused: 1, draft: 2, completed: 3 };
const time = (v?: string | null) => (v ? new Date(v).getTime() || 0 : 0);

export function sortCampaigns(campaigns: ListCampaign[], sort: SortKey, overview: Map<string, CampaignOverviewRow>): ListCampaign[] {
  const list = [...campaigns];
  const name = (c: ListCampaign) => (c.name || "").toLowerCase();
  switch (sort) {
    case "name":
      return list.sort((a, b) => name(a).localeCompare(name(b)));
    case "last_send":
      return list.sort((a, b) => time(overview.get(b.id)?.last_send_at) - time(overview.get(a.id)?.last_send_at) || name(a).localeCompare(name(b)));
    case "accepted_rate":
      // campaigns with no invites sent go last
      return list.sort((a, b) => (acceptedRate(b) ?? -1) - (acceptedRate(a) ?? -1) || name(a).localeCompare(name(b)));
    default:
      return list.sort(
        (a, b) =>
          (RANK[campaignStatus(a)] ?? 9) - (RANK[campaignStatus(b)] ?? 9) ||
          time(b.updated_at ?? b.created_at) - time(a.updated_at ?? a.created_at) ||
          name(a).localeCompare(name(b)),
      );
  }
}

/** "18 of 24", the way every rate on these pages is shown: the count first. */
export const ofPhrase = (part: number, whole: number) => `${part.toLocaleString()} of ${whole.toLocaleString()}`;

export const percent = (part: number, whole: number): string | null => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : null);

/** Fewer than 20 in the denominator: the percentage is only a hint. */
export const isDirectional = (whole: number) => whole < 20;

export function relativeTime(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return "Never";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "Never";
  const mins = Math.floor((now.getTime() - t) / 60_000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  if (days < 60) return `${days} ${days === 1 ? "day" : "days"} ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

const SOURCES: Record<string, string> = {
  linkedin_search: "LinkedIn search",
  sales_navigator: "Sales Navigator",
  icp_daily: "Daily ICP leads",
  url_search: "Search URL",
  post_engagers: "Post engagers",
  csv: "CSV",
  csv_import: "CSV",
  existing_connections: "Existing connections",
  sent_connection_requests: "Sent requests",
  incoming_invitations: "Incoming invites",
  group_members: "Group members",
  feed_automation: "Engagement",
};
export function sourceLabel(type: string | null | undefined): string {
  if (!type) return "No audience yet";
  return SOURCES[type] ?? type.replace(/_/g, " ").replace(/^\w/, (m) => m.toUpperCase());
}

export const REASON_LABELS: Record<ReasonCode, string> = {
  no_sender: "No sender account",
  account_disconnected: "Account disconnected",
  no_follow_up: "No follow-up message",
  no_leads: "No leads",
  outside_hours: "Outside working hours",
  daily_limit: "Daily limit reached",
  stalled: "No recent sends",
};

export type BulkAction = "pause" | "resume";
/** Pause applies to active campaigns, resume to paused ones; everything else is skipped (and counted in the message). */
export function bulkTargets<T extends ListCampaign>(selected: T[], action: BulkAction): { apply: T[]; skipped: number } {
  const wanted = action === "pause" ? "active" : "paused";
  const apply = selected.filter((c) => campaignStatus(c) === wanted);
  return { apply, skipped: selected.length - apply.length };
}
