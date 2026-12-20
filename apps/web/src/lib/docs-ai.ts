/**
 * How a doc is used by AI: the closed lists of roles and jobs (mirror of api-server/src/lib/doc-ai.ts, a test keeps them equal),
 * their labels and one line explanations, and small helpers for the Docs list and the AI use panel.
 */

export const DOC_ROLES = ["sop", "ai_instructions", "playbook", "script", "policy", "faq", "pricing", "icp", "brand_voice", "reference"] as const;
export type DocRole = (typeof DOC_ROLES)[number];

export const AI_JOBS = [
  "outreach_replies", "booking", "content_creation", "comment_engagement", "lead_finding", "follow_ups", "after_meeting", "meeting_notes", "campaign_builder", "copilot",
] as const;
export type AiJob = (typeof AI_JOBS)[number];

export type KnowledgeVisibility = "internal" | "shareable";
export type AudienceScope = "segment" | "campaign" | "lead_sheet";

/** Jobs whose answers can reach a lead: tagging a doc for one of these (or making it shareable) needs an admin or owner. */
export const LEAD_FACING_JOBS: readonly AiJob[] = ["outreach_replies", "booking"];

export const ROLE_LABEL: Record<DocRole, string> = {
  sop: "SOP", ai_instructions: "AI instructions", playbook: "Playbook", script: "Script", policy: "Policy", faq: "FAQ",
  pricing: "Pricing", icp: "ICP", brand_voice: "Brand voice", reference: "Reference",
};

export const ROLE_HINT: Record<DocRole, string> = {
  sop: "A step by step way of working.",
  ai_instructions: "Rules written for the AI itself.",
  playbook: "What to do when X happens.",
  script: "Words to say on a call or in a message.",
  policy: "What is allowed and what is not.",
  faq: "Questions leads ask and the answers.",
  pricing: "Plans, prices and discounts.",
  icp: "Who you sell to.",
  brand_voice: "How you sound.",
  reference: "Background material.",
};

export const JOB_LABEL: Record<AiJob, string> = {
  outreach_replies: "Outreach replies", booking: "Booking", content_creation: "Content creation", comment_engagement: "Comment engagement",
  lead_finding: "Lead finding", follow_ups: "Follow-ups", after_meeting: "After a meeting", meeting_notes: "Meeting notes", campaign_builder: "Campaign builder", copilot: "Pluto",
};

export const JOB_HINT: Record<AiJob, string> = {
  outreach_replies: "The reply bot reads it when answering leads. Mark it shareable only if the bot may say it.",
  booking: "The booking bot reads it when it offers and confirms meetings.",
  content_creation: "Post drafting uses it as extra structure and style rules.",
  comment_engagement: "Feed comments use it for tone and what to avoid.",
  lead_finding: "Daily lead and lead sheet suggestions use it to judge who is a fit.",
  follow_ups: "Follow-up messages use it for timing and wording rules.",
  after_meeting: "Next steps after a call follow it (recap, quote, stage move).",
  meeting_notes: "Note taking uses it to know what to listen for on a sales call.",
  campaign_builder: "New campaign drafts use it for the offer, tone and sequence.",
  copilot: "The assistant may read it to answer you and set things up. Never sent to leads.",
};

export const isLeadFacing = (job: AiJob) => LEAD_FACING_JOBS.includes(job);

/** The role and job filter state of the Docs list: a doc matches when it has the role (if set) and every selected job. */
export type DocAiFilter = { role: DocRole | null; jobs: AiJob[]; untagged: boolean };
export const emptyAiFilter = (): DocAiFilter => ({ role: null, jobs: [], untagged: false });
export const aiFilterActive = (f: DocAiFilter) => !!f.role || f.jobs.length > 0 || f.untagged;

export function matchesAiFilter(doc: { doc_role?: DocRole | null; ai_jobs?: AiJob[] }, f: DocAiFilter): boolean {
  const jobs = doc.ai_jobs ?? [];
  if (f.untagged && (jobs.length > 0 || doc.doc_role)) return false;
  if (f.role && doc.doc_role !== f.role) return false;
  return f.jobs.every((j) => jobs.includes(j));
}
