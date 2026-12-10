/**
 * Warm intro client (api-server routes/fundraising-intro): the routes to an investor, and the text drafts for asking for an introduction.
 * The workspace goes in the x-workspace-id header that apiJson adds. The drafts are text only: the server stores and sends nothing.
 */
import { apiJson } from "./http";

export type IntroRouteKind = "direct" | "colleague" | "portfolio_founder" | "mutual";

export interface IntroRoute {
  kind: IntroRouteKind;
  /** the connected lead the founder would message (absent for "mutual": LinkedIn gives a count, not names) */
  lead_id?: string;
  person_id?: string | null;
  name?: string;
  title?: string | null;
  company?: string;
  year?: number;
  profile_url?: string | null;
  why: string;
}

export interface IntroPath {
  investor: true;
  lead: { id: string; person_id: string | null; name: string; profile_url: string | null; connected: boolean; connected_since: string | null };
  fund: { id: string; name: string; slug: string | null };
  investor_person: { id: string; name: string; title: string | null } | null;
  routes: IntroRoute[];
  best: IntroRoute | null;
  shared_connections: { count: number; as_of: string | null; stale: boolean } | null;
  portfolio: { available: boolean; founders_total: number; founders_connected: number; top_sector: string | null };
  portfolio_founders: { name: string; company: string; year: number; linkedin_url: string | null; connected: boolean }[];
  connections: { count: number; latest_added_at: string | null };
  needs_connections: boolean;
}
export type IntroPathAnswer = IntroPath | { investor: false };

export interface IntroDraft {
  message_to_connector: string;
  forwardable_blurb: string;
  connector: { lead_id: string; name: string; why: string };
  /** the business profile says nothing about the company: the draft is generic */
  missing_profile: boolean;
}

export const fundraisingIntroApi = {
  personPath: async (personId: string, signal?: AbortSignal) =>
    (await apiJson<{ data: IntroPathAnswer }>(`/api/v1/fundraising/people/${encodeURIComponent(personId)}/intro-path`, { signal })).data,
  leadPath: async (leadId: string, signal?: AbortSignal) =>
    (await apiJson<{ data: IntroPathAnswer }>(`/api/v1/fundraising/leads/${encodeURIComponent(leadId)}/intro-path`, { signal })).data,
  draft: async (leadId: string, connectorLeadId?: string | null) =>
    (await apiJson<{ data: IntroDraft }>(`/api/v1/fundraising/leads/${encodeURIComponent(leadId)}/intro-draft`, {
      method: "POST",
      body: connectorLeadId ? { connector_lead_id: connectorLeadId } : {},
    })).data,
};
