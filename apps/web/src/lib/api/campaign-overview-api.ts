/**
 * Read models for the Campaigns list and the campaign page: GET /api/v1/campaigns/overview and GET /api/v1/campaigns/:id/stuck.
 * The server counts and decides the reason chips; this module only types the answer. The workspace goes in the x-workspace-id header.
 */
import { apiJson } from "./http";

export type ReasonSeverity = "danger" | "warning" | "info";
export type ReasonCode = "no_sender" | "account_disconnected" | "no_follow_up" | "no_leads" | "outside_hours" | "daily_limit" | "stalled";

export interface CampaignReason {
  code: ReasonCode;
  severity: ReasonSeverity;
  detail: string;
}

export interface CampaignOverviewRow {
  id: string;
  lead_counts: { total: number; by_status: Record<string, number> };
  sent_today: { invites: number; messages: number; inmails: number };
  invite_capacity_today: number | null;
  last_send_at: string | null;
  reasons: CampaignReason[];
  senders: Array<{ id: string; name: string; status: string | null; picture: string | null }>;
}

export interface StuckGroup {
  code: string;
  label: string;
  /** The lead status the Audience tab filters by to show these leads. */
  status: string;
  count: number;
  samples: Array<{ id: string; name: string; headline: string | null; since: string | null }>;
}

export const campaignOverviewKeys = {
  all: (workspaceId: string | null) => ["campaign-overview", workspaceId] as const,
  stuck: (workspaceId: string | null, campaignId: string) => ["campaign-overview", workspaceId, "stuck", campaignId] as const,
};

export const campaignOverviewApi = {
  list: async (signal?: AbortSignal) => (await apiJson<{ data: CampaignOverviewRow[] }>("/api/v1/campaigns/overview", { signal })).data,
  stuck: async (campaignId: string, signal?: AbortSignal) =>
    (await apiJson<{ data: { total: number; groups: StuckGroup[] } }>(`/api/v1/campaigns/${encodeURIComponent(campaignId)}/stuck`, { signal })).data,
};
