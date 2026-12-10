/**
 * The candidate pipeline of a job: stages, rejection reasons, and how outreach moves a candidate forward by itself. Pure (no database, no clock).
 *
 * Sourced -> Contacted -> Replied -> Screening -> Interview -> Offer -> Hired, and Rejected (with a reason) from anywhere.
 * Contacted and Replied are ALSO read from the candidate's lead (the same definitions as the outreach funnel): a candidate whose lead got a message is at
 * least Contacted, one who answered is at least Replied. A person's own move always wins over that (a candidate moved to Interview stays there), and the
 * outreach never moves anyone out of Rejected or Hired.
 */

export const STAGES = ["sourced", "contacted", "replied", "screening", "interview", "offer", "hired", "rejected"] as const;
export type Stage = (typeof STAGES)[number];

export const STAGE_LABELS: Record<Stage, string> = {
    sourced: "Sourced",
    contacted: "Contacted",
    replied: "Replied",
    screening: "Screening",
    interview: "Interview",
    offer: "Offer",
    hired: "Hired",
    rejected: "Rejected",
};

export const REJECTION_REASONS = ["not_a_fit", "skills", "experience", "location", "salary", "no_reply", "declined", "withdrew", "hired_elsewhere", "other"] as const;
export type RejectionReason = (typeof REJECTION_REASONS)[number];

export const REJECTION_LABELS: Record<RejectionReason, string> = {
    not_a_fit: "Not a fit",
    skills: "Missing skills",
    experience: "Not enough experience",
    location: "Location",
    salary: "Salary expectations",
    no_reply: "No reply",
    declined: "Not interested",
    withdrew: "Withdrew",
    hired_elsewhere: "Took another job",
    other: "Other",
};

const ORDER: Stage[] = ["sourced", "contacted", "replied", "screening", "interview", "offer", "hired"];
export const stageRank = (s: string | null | undefined): number => (s ? ORDER.indexOf(s as Stage) : -1);

export const isStage = (v: unknown): v is Stage => typeof v === "string" && (STAGES as readonly string[]).includes(v);
export const isRejectionReason = (v: unknown): v is RejectionReason => typeof v === "string" && (REJECTION_REASONS as readonly string[]).includes(v);

/**
 * The stage to show: the stored stage, moved forward to Contacted or Replied when the lead shows it. Never moves a Rejected or Hired candidate, never moves
 * anyone backwards, and never past Replied (screening and later are a person's decision).
 */
export function effectiveStage(stored: string, lead: { contacted?: boolean; replied?: boolean } | null | undefined): { stage: Stage; auto: boolean } {
    const s: Stage = isStage(stored) ? stored : "sourced";
    if (!lead || s === "rejected" || s === "hired") return { stage: s, auto: false };
    const derived: Stage | null = lead.replied ? "replied" : lead.contacted ? "contacted" : null;
    if (derived && stageRank(derived) > stageRank(s)) return { stage: derived, auto: true };
    return { stage: s, auto: false };
}

/** What a move needs: a rejection carries a reason (other moves clear it). Returns an error message or null. */
export function checkMove(to: unknown, reason: unknown): string | null {
    if (!isStage(to)) return "Choose a stage";
    if (to === "rejected" && reason !== undefined && reason !== null && !isRejectionReason(reason)) return "Choose a rejection reason from the list";
    return null;
}

/** Tags: trimmed, at most 24 characters each, at most 12, case-insensitive duplicates removed (the first spelling is kept). */
export function cleanTags(input: unknown): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const raw of Array.isArray(input) ? input : []) {
        const t = String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, 24);
        const k = t.toLowerCase();
        if (!t || seen.has(k)) continue;
        seen.add(k);
        out.push(t);
        if (out.length >= 12) break;
    }
    return out;
}
