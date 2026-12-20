/**
 * "Pluto follow-ups" follow-ups: the docs the AI will read, leads to preview with, the preview itself, and the "Follow-ups to review" queue.
 * GET /api/v1/follow-ups/sop-docs, GET /sample-leads, POST /ai-preview, GET /reviews, GET /reviews/count, POST /reviews/:id/{approve,fallback,skip}.
 * The workspace goes in the x-workspace-id header.
 */
import { apiJson } from "./http";

export type FollowUpChannel = "linkedin" | "email";

export interface SopDoc {
  id: string;
  title: string;
  version: number;
  updated_at: string | null;
}
export interface SampleLead {
  id: string;
  name: string;
  headline: string;
  company: string;
  status: string;
}
export interface UsedFact {
  source: "lead" | "sender" | "business" | "sop";
  quote: string;
}
export interface FollowUpPreview {
  source: "ai" | "fallback";
  text: string;
  /** Email only: the subject that would be sent. */
  subject: string | null;
  /** Why the template was used instead (a short code), null when the AI wrote it. */
  reason: string | null;
  /** One readable sentence about that reason. */
  detail: string | null;
  facts: UsedFact[];
  docs: { id: string; title: string; version: number }[];
  model: string | null;
  fallback_text: string;
  fallback_subject: string | null;
  lead: { id: string; name: string };
  sender_name: string | null;
  /** About and recent posts: ok, cached, none (nothing public), or why they were left out (rate_limited, budget, throttled, error, no_account). */
  extras: string | null;
  /** A temporary failure: a real send would try again later instead of using the fallback. */
  would_retry: boolean;
}

export interface ReviewItem {
  id: string;
  campaign_id: string;
  channel: FollowUpChannel;
  step_index: number;
  step_number: number;
  lead: { id: string; name: string; headline: string; company: string };
  subject: string | null;
  text: string;
  mode: "ai" | "fallback";
  fallback_subject: string | null;
  fallback_text: string | null;
  original_text: string | null;
  facts: UsedFact[];
  docs: { id: string; title: string; version: number }[];
  extras_status: string | null;
  status: "pending_review" | "skipped" | "ready";
  /** approved, edited, fallback, skipped or expired */
  review_action: string | null;
  created_at: string | null;
  /** When an unreviewed text is skipped. */
  expires_at: string | null;
  reviewed_at: string | null;
  sent_at: string | null;
}

export const followUpsApi = {
  sopDocs: async (signal?: AbortSignal) => (await apiJson<{ data: { docs: SopDoc[] } }>("/api/v1/follow-ups/sop-docs", { signal })).data.docs,
  sampleLeads: async (campaignId: string, q: string, signal?: AbortSignal) =>
    (await apiJson<{ data: { leads: SampleLead[] } }>(`/api/v1/follow-ups/sample-leads?campaign_id=${encodeURIComponent(campaignId)}${q ? `&q=${encodeURIComponent(q)}` : ""}`, { signal })).data.leads,
  preview: async (body: {
    campaign_id: string;
    lead_id: string;
    step_index: number;
    channel?: FollowUpChannel;
    step: { message: string; subject?: string; ai_goal?: string; sop_doc_ids?: string[] };
  }) => (await apiJson<{ data: FollowUpPreview }>("/api/v1/follow-ups/ai-preview", { method: "POST", body })).data,
  reviews: async (campaignId: string, signal?: AbortSignal) =>
    (await apiJson<{ data: { pending: ReviewItem[]; resolved: ReviewItem[]; count: number } }>(`/api/v1/follow-ups/reviews?campaign_id=${encodeURIComponent(campaignId)}`, { signal })).data,
  reviewCount: async (campaignId: string, signal?: AbortSignal) =>
    (await apiJson<{ data: { count: number } }>(`/api/v1/follow-ups/reviews/count?campaign_id=${encodeURIComponent(campaignId)}`, { signal })).data.count,
  approve: async (id: string, edit?: { text?: string; subject?: string }) =>
    (await apiJson<{ data: ReviewItem }>(`/api/v1/follow-ups/reviews/${encodeURIComponent(id)}/approve`, { method: "POST", body: edit ?? {} })).data,
  useFallback: async (id: string) => (await apiJson<{ data: ReviewItem }>(`/api/v1/follow-ups/reviews/${encodeURIComponent(id)}/fallback`, { method: "POST", body: {} })).data,
  skip: async (id: string) => (await apiJson<{ data: ReviewItem }>(`/api/v1/follow-ups/reviews/${encodeURIComponent(id)}/skip`, { method: "POST", body: {} })).data,
};
