/**
 * Agency mode's pipeline (migration 121). Pure: no database, no clock.
 *
 * In-house (Recruit as in #233, unchanged): Sourced, Contacted, Replied, Screening, Interview, Offer, Hired, and Rejected.
 * Agency: Sourced, Contacted, Replied, Screening (the agency's own), then the client's part: Submitted to client, Client interview, Offer, Placed, and two
 * ways out: Rejected (by the agency, with the in-house reasons) and Client rejected (with a client reason).
 *
 * Stored stages are never rewritten when a workspace changes mode. Each mode reads the other mode's stages as its nearest own stage:
 *   agency reads    interview -> client_interview, hired -> placed
 *   in-house reads  submitted -> screening, client_interview -> interview, placed -> hired, client_rejected -> rejected
 * so a workspace can switch either way and every candidate still sits in a column. With only in-house stages stored (every workspace before agency mode),
 * the in-house reading is the identity, so Recruit's behaviour is exactly as before.
 */
import { REJECTION_REASONS, STAGES, STAGE_LABELS, effectiveStage, isRejectionReason, type Stage } from "./stages.js";

export type Mode = "in_house" | "agency";

export const AGENCY_ONLY_STAGES = ["submitted", "client_interview", "placed", "client_rejected"] as const;
export const AGENCY_STAGES = ["sourced", "contacted", "replied", "screening", "submitted", "client_interview", "offer", "placed", "rejected", "client_rejected"] as const;
export type AgencyStage = (typeof AGENCY_STAGES)[number];
/** Every stage either mode can store (route validation accepts these; the service then checks the workspace's own set). */
export const ALL_STAGES = [...STAGES, ...AGENCY_ONLY_STAGES] as const;
export type AnyStage = Stage | AgencyStage;

export const AGENCY_STAGE_LABELS: Record<AgencyStage, string> = {
    sourced: "Sourced",
    contacted: "Contacted",
    replied: "Replied",
    screening: "Screening",
    submitted: "Submitted to client",
    client_interview: "Client interview",
    offer: "Offer",
    placed: "Placed",
    rejected: "Rejected",
    client_rejected: "Client rejected",
};

/** Why a client said no. Shares the codes it has in common with the in-house reasons. */
export const CLIENT_REJECTION_REASONS = ["not_a_fit", "skills", "experience", "salary", "culture", "location", "notice_period", "position_filled", "other"] as const;
export type ClientRejectionReason = (typeof CLIENT_REJECTION_REASONS)[number];
export const CLIENT_REJECTION_LABELS: Record<ClientRejectionReason, string> = {
    not_a_fit: "Not a fit",
    skills: "Missing skills",
    experience: "Not enough experience",
    salary: "Salary expectations",
    culture: "Team or culture fit",
    location: "Location",
    notice_period: "Notice period too long",
    position_filled: "Role filled another way",
    other: "Other",
};
export const ALL_REJECTION_REASONS = [...new Set<string>([...REJECTION_REASONS, ...CLIENT_REJECTION_REASONS])] as [string, ...string[]];
export const isClientRejectionReason = (v: unknown): v is ClientRejectionReason => typeof v === "string" && (CLIENT_REJECTION_REASONS as readonly string[]).includes(v);

const AGENCY_ORDER: AgencyStage[] = ["sourced", "contacted", "replied", "screening", "submitted", "client_interview", "offer", "placed"];
const READ_AS_AGENCY: Record<string, AgencyStage> = { interview: "client_interview", hired: "placed" };
const READ_AS_IN_HOUSE: Record<string, Stage> = { submitted: "screening", client_interview: "interview", placed: "hired", client_rejected: "rejected" };

export const stagesFor = (mode: Mode): readonly AnyStage[] => (mode === "agency" ? AGENCY_STAGES : STAGES);
export const isStageIn = (mode: Mode, v: unknown): v is AnyStage => typeof v === "string" && (stagesFor(mode) as readonly string[]).includes(v);
export const agencyRank = (s: string | null | undefined): number => (s ? AGENCY_ORDER.indexOf(s as AgencyStage) : -1);

/** The stored stage read in a mode (unknown values read as Sourced, as before). */
export function viewStage(stored: string | null | undefined, mode: Mode): AnyStage {
    const s = String(stored ?? "");
    if (mode === "agency") {
        if ((AGENCY_STAGES as readonly string[]).includes(s)) return s as AgencyStage;
        return READ_AS_AGENCY[s] ?? "sourced";
    }
    if ((STAGES as readonly string[]).includes(s)) return s as Stage;
    return READ_AS_IN_HOUSE[s] ?? "sourced";
}

/** The rejection reason to show in a mode: a reason the mode's rejected stage does not know is not shown. */
export function viewReason(stored: string | null | undefined, stage: AnyStage): string | null {
    if (stage === "rejected") return isRejectionReason(stored) ? stored : null;
    if (stage === "client_rejected") return isClientRejectionReason(stored) ? stored : null;
    return null;
}

/**
 * The stage to show, moved forward to Contacted or Replied when the candidate's lead shows it (the outreach funnel's definitions), in the workspace's mode.
 * In-house: exactly effectiveStage (stages.ts). Agency: the same rule on the agency order; Placed, Rejected and Client rejected never move, and nothing is
 * moved past Replied (the agency's screening and everything with the client are a person's decision).
 */
export function effectiveStageIn(stored: string, lead: { contacted?: boolean; replied?: boolean } | null | undefined, mode: Mode): { stage: AnyStage; auto: boolean } {
    if (mode === "in_house") return effectiveStage(viewStage(stored, "in_house"), lead);
    const s = viewStage(stored, "agency") as AgencyStage;
    if (!lead || s === "rejected" || s === "client_rejected" || s === "placed") return { stage: s, auto: false };
    const derived: AgencyStage | null = lead.replied ? "replied" : lead.contacted ? "contacted" : null;
    if (derived && agencyRank(derived) > agencyRank(s)) return { stage: derived, auto: true };
    return { stage: s, auto: false };
}

/** What a move needs in a mode: a stage of the mode, and on a rejection a reason from the right list (or none). Returns an error message or null. */
export function checkMoveIn(mode: Mode, to: unknown, reason: unknown): string | null {
    if (!isStageIn(mode, to)) return "Choose a stage";
    if (reason === undefined || reason === null) return null;
    if (to === "rejected" && !isRejectionReason(reason)) return "Choose a rejection reason from the list";
    if (to === "client_rejected" && !isClientRejectionReason(reason)) return "Choose the client's reason from the list";
    return null;
}

/** True for the stages that come before Submitted in agency mode (sharing a shortlist moves these to Submitted). */
export const beforeSubmitted = (s: AnyStage) => agencyRank(s) >= 0 && agencyRank(s) < agencyRank("submitted");

/** The label of any stored or shown stage, whichever mode it belongs to. */
export const stageLabel = (s: string): string => (STAGE_LABELS as Record<string, string>)[s] ?? (AGENCY_STAGE_LABELS as Record<string, string>)[s] ?? s;
