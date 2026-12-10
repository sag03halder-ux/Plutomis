/**
 * Model routing of the bot (phase B2). Pure: which model answers which role.
 *
 *   classifier   a cheap model: intent, sentiment, language, flags (never escalates)
 *   writer       the standard writer
 *   strong       the writer's escalation tier, used only when a strong model is configured AND the turn is hard: a price or competitor
 *                objection, a long thread, a doubtful classification, or the first draft failed the audit
 *
 * `BOT_MODEL` keeps working as before: when set it answers every role unless a role has its own override
 * (`BOT_CLASSIFIER_MODEL`, `BOT_WRITER_MODEL`, `BOT_WRITER_STRONG_MODEL`).
 */
export const DEFAULT_WRITER_MODEL = "openai/gpt-oss-120b";
export const DEFAULT_CLASSIFIER_MODEL = "openai/gpt-oss-20b";

export type ModelRole = "classifier" | "writer";
export type ModelTier = "standard" | "strong";

export type RouteInput = { role: ModelRole; tier?: ModelTier };
export type Route = { model: string; role: ModelRole; tier: ModelTier; reasoning: "low" | "medium" };

const pick = (...vals: (string | undefined)[]) => vals.map((v) => (v ?? "").trim()).find(Boolean) ?? "";

export function routeModel(input: RouteInput, env: NodeJS.ProcessEnv = process.env): Route {
    if (input.role === "classifier") {
        return { model: pick(env.BOT_CLASSIFIER_MODEL, env.BOT_MODEL, DEFAULT_CLASSIFIER_MODEL), role: "classifier", tier: "standard", reasoning: "low" };
    }
    const strong = pick(env.BOT_WRITER_STRONG_MODEL);
    if (input.tier === "strong" && strong) return { model: strong, role: "writer", tier: "strong", reasoning: "medium" };
    return { model: pick(env.BOT_WRITER_MODEL, env.BOT_MODEL, DEFAULT_WRITER_MODEL), role: "writer", tier: "standard", reasoning: "low" };
}

/** Does this turn deserve the strong writer? Only matters when BOT_WRITER_STRONG_MODEL is set. */
export function wantsStrongWriter(a: { intent: string; threadLength: number; confidence: number | null; attempt: number; priceOrCompetitorObjection?: boolean }): boolean {
    if (a.attempt > 0) return true; // the first draft failed the audit
    if (a.intent === "objection" && a.priceOrCompetitorObjection) return true;
    if (a.threadLength > 10) return true;
    if (a.confidence !== null && a.confidence < 0.7) return true;
    return false;
}
