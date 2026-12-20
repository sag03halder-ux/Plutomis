/**
 * Company Brain P1a: the closed vocabularies for how a doc is used by AI (migration 66). Pure, no database.
 * The sitev2 mirror is sitev2/src/lib/docs-ai.ts; a test keeps the two lists equal.
 */
import { z } from "zod";

export const DOC_ROLES = ["sop", "ai_instructions", "playbook", "script", "policy", "faq", "pricing", "icp", "brand_voice", "reference"] as const;
export type DocRole = (typeof DOC_ROLES)[number];

/** The AI jobs that can read a doc. A doc is read by a job only when it is tagged with it. */
export const AI_JOBS = [
    "outreach_replies", "booking", "content_creation", "comment_engagement", "lead_finding", "follow_ups", "after_meeting", "meeting_notes", "campaign_builder", "copilot",
] as const;
export type AiJob = (typeof AI_JOBS)[number];

export const KNOWLEDGE_VISIBILITIES = ["internal", "shareable"] as const;
export type KnowledgeVisibility = (typeof KNOWLEDGE_VISIBILITIES)[number];

export const AUDIENCE_SCOPES = ["segment", "campaign", "lead_sheet"] as const;
export type AudienceScope = (typeof AUDIENCE_SCOPES)[number];

/** Jobs whose answers can reach a lead: only these may ever read a doc as "shareable", and the bot is the one reader that quotes. */
export const LEAD_FACING_JOBS: readonly AiJob[] = ["outreach_replies", "booking"];
/** Jobs the bot knowledge layer reads from tags. */
export const BOT_JOBS: readonly AiJob[] = ["outreach_replies", "booking"];
/** Jobs the content automation reader uses for post structure rules. */
export const CONTENT_JOBS: readonly AiJob[] = ["content_creation", "comment_engagement"];

export const MAX_AUDIENCE_TAGS = 20;
export const MAX_DOC_JOBS = AI_JOBS.length;

export const isAiJob = (v: unknown): v is AiJob => typeof v === "string" && (AI_JOBS as readonly string[]).includes(v);
export const isDocRole = (v: unknown): v is DocRole => typeof v === "string" && (DOC_ROLES as readonly string[]).includes(v);

export const JOB_INFO: Record<AiJob, { label: string; hint: string }> = {
    outreach_replies: { label: "Outreach replies", hint: "The reply bot reads it when answering leads. Mark it shareable only if the bot may say it." },
    booking: { label: "Booking", hint: "The booking bot reads it when it offers and confirms meetings." },
    content_creation: { label: "Content creation", hint: "Post drafting uses it as extra structure and style rules." },
    comment_engagement: { label: "Comment engagement", hint: "Feed comments use it for tone and what to avoid." },
    lead_finding: { label: "Lead finding", hint: "Daily lead and lead sheet suggestions use it to judge who is a fit." },
    follow_ups: { label: "Follow-ups", hint: "Follow-up messages use it for timing and wording rules." },
    after_meeting: { label: "After a meeting", hint: "Next steps after a call follow it (recap, quote, stage move)." },
    meeting_notes: { label: "Meeting notes", hint: "Note taking uses it to know what to listen for on a sales call." },
    campaign_builder: { label: "Campaign builder", hint: "New campaign drafts use it for the offer, tone and sequence." },
    copilot: { label: "Pluto", hint: "The assistant may read it to answer you and set things up. Never sent to leads." },
};

const tagText = z.string().trim().min(1).max(100);
export const audienceTagSchema = z.object({
    scope: z.enum(AUDIENCE_SCOPES).default("segment"),
    tag_text: tagText,
    entity_id: z.string().min(1).max(64).nullable().optional(),
}).strict();

export const aiUseBody = z.object({
    doc_role: z.enum(DOC_ROLES).nullable().optional(),
    ai_jobs: z.array(z.enum(AI_JOBS)).max(MAX_DOC_JOBS).optional(),
    knowledge_visibility: z.enum(KNOWLEDGE_VISIBILITIES).optional(),
    audience_tags: z.array(audienceTagSchema).max(MAX_AUDIENCE_TAGS).optional(),
}).strict();
export type AiUseInput = z.infer<typeof aiUseBody>;

/** Defaults for a SOP that arrives through import: a role, and Pluto only (nothing customer-facing). */
export const IMPORT_DEFAULT_ROLE: DocRole = "sop";
export const IMPORT_DEFAULT_JOBS: AiJob[] = ["copilot"];

/** Keeps order and drops repeats and unknown values. */
export function normalizeJobs(jobs: unknown): AiJob[] {
    if (!Array.isArray(jobs)) return [];
    const out: AiJob[] = [];
    for (const j of jobs) if (isAiJob(j) && !out.includes(j)) out.push(j);
    return out;
}

/**
 * The rule that keeps lead-facing text safe: a doc can only be 'shareable' while a lead-facing job reads it. Without one, the value is
 * stored but has no effect; with `internal` the text is never quoted to a lead whatever the jobs are.
 */
export function quotableToLeads(visibility: KnowledgeVisibility, jobs: readonly AiJob[]): boolean {
    return visibility === "shareable" && jobs.some((j) => LEAD_FACING_JOBS.includes(j));
}
