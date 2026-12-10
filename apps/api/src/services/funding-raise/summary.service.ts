/**
 * The Raise cockpit in one answer (GET /api/v1/funding/raise/summary): the profile, the funnel cuts, the deck with its links, where the match scoring
 * stands, and whether the investor messages are in the Message library. The home page used to make four calls for this (one of them the whole
 * Message library); the parts here are the same answers as GET /profile, GET /funnel-cuts and GET /deck, read in parallel, so the web app can seed
 * those caches from it and the next page opens without waiting.
 * Read only, except that a stale match ranking starts its background scoring run (the same single-flight run a visit to Matches starts).
 */
import { query } from "@plutomis/db";
import type { CrmContext } from "../crm/common.js";
import { profileView, profileReady } from "./profile.js";
import { funnelCuts } from "./targets.service.js";
import { deckLimits, getDeck, listLinks } from "./deck.service.js";
import { currentScores } from "./scores.service.js";

/**
 * The names of the investor messages the web app adds to the Message library (sitev2 lib/funding-raise.ts INVESTOR_TEMPLATES; a sitev2 test checks the
 * two lists agree). Compared like the web app compares them: trimmed, case ignored (the column's collation ignores case and trailing spaces).
 */
export const INVESTOR_TEMPLATE_NAMES = [
    "Investor: connection note",
    "Investor: first message after connecting",
    "Investor: follow-up after no reply",
    "Investor: email introduction",
    "Investor: after the call, thank you and next step",
] as const;

export async function investorTemplatesAdded(workspaceId: string): Promise<boolean> {
    const rows = await query<any>(
        `SELECT DISTINCT LOWER(TRIM(name)) AS n FROM message_templates WHERE workspace_id = ? AND TRIM(name) IN (${INVESTOR_TEMPLATE_NAMES.map(() => "?").join(",")})`,
        [workspaceId, ...INVESTOR_TEMPLATE_NAMES],
    );
    const have = new Set(rows.map((r: any) => String(r.n)));
    return INVESTOR_TEMPLATE_NAMES.every((n) => have.has(n.toLowerCase()));
}

export type MatchState = "needs_profile" | "scoring" | "ready";
export interface MatchSummary { state: MatchState; counts: { strong: number; good: number; stretch: number } | null; progress: { done: number; total: number } }

/** Where the ranking for the current profile stands. Counts are given once they are exact (the stage pass is done), as GET /matches gives them. */
export async function matchSummary(workspaceId: string, profile: Awaited<ReturnType<typeof profileView>>["profile"], now = new Date()): Promise<MatchSummary> {
    if (!profileReady(profile)) return { state: "needs_profile", counts: null, progress: { done: 0, total: 0 } };
    const { marker, status } = await currentScores(workspaceId, profile, now);
    const current = status.scored_for === marker.id;
    return {
        state: current && status.state === "ready" ? "ready" : "scoring",
        counts: current && status.stage_pass_done ? status.counts : null,
        progress: { done: current ? status.done : 0, total: current ? status.total : 0 },
    };
}

export async function raiseSummary(ctx: CrmContext, now = new Date()) {
    const [profile, cuts, deck, links, templatesAdded] = await Promise.all([
        profileView(ctx.workspaceId), funnelCuts(ctx), getDeck(ctx), listLinks(ctx), investorTemplatesAdded(ctx.workspaceId),
    ]);
    // a failure to read the scoring state never hides the rest of the cockpit
    const matches = await matchSummary(ctx.workspaceId, profile.profile, now).catch((): MatchSummary => ({ state: "scoring", counts: null, progress: { done: 0, total: 0 } }));
    return { profile, cuts, deck: { deck, links, limits: deckLimits() }, matches, templates_added: templatesAdded };
}
