/**
 * The saved funnel definition (phase F4): what is stored in funnels.definition_json and funnel_versions.definition_json,
 * what the builder sends, and what is exported and imported as JSON.
 *
 *   steps    2 to MAX_STEPS ordered steps. A step is a built-in stage (the same stage the built-in funnel counts, with the same
 *            "reached or any later step" reading), a set of safe rules (rules.ts), or a stage narrowed by rules.
 *   scope    the default selection: one campaign or one lead sheet, or neither (every lead)
 *   period   the default period: all time or the last N days
 *   anchor   which leads are in a period: contacted_in_period or added_in_period (the built-in funnel's anchors)
 *
 * A lead counts at step k when it passes steps 1 to k (all of them). That is the same nesting the built-in funnel has, so step
 * and overall conversion mean the same thing. The definition is data, never SQL: strict zod schemas reject unknown keys and
 * anything outside the whitelists.
 */
import { z } from "zod";
import { MAX_RULES_PER_STEP, ruleSchema } from "./rules.js";
import { EXT_STAGES, FUNNEL_ANCHORS, STAGE_KEYS, TRACKED_STAGES, type AnyStageKey } from "./stages.js";

export const DEFINITION_SCHEMA = 1;
export const MIN_STEPS = 2;
export const MAX_STEPS = 10;
export const MAX_SAVED_FUNNELS = 50;
export const MAX_DEFINITION_CHARS = 30_000;
export const PERIOD_DAYS = [7, 30, 90, 180, 365] as const;

export const ALL_STAGE_KEYS = [...STAGE_KEYS, ...EXT_STAGES.map((e) => e.key)] as [AnyStageKey, ...AnyStageKey[]];
const STAGE_LABEL = new Map<string, string>([...TRACKED_STAGES, ...EXT_STAGES].map((s) => [s.key, s.label]));

const id = z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/, "Not a valid id");

export const stepSchema = z
    .object({
        stage: z.enum(ALL_STAGE_KEYS as [string, ...string[]]).optional(),
        label: z.string().trim().min(1).max(60).optional(),
        match: z.enum(["all", "any"]).default("all"),
        rules: z.array(ruleSchema).max(MAX_RULES_PER_STEP).default([]),
    })
    .strict();
export type Step = z.infer<typeof stepSchema>;

export const periodSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("all") }).strict(),
    z.object({ kind: z.literal("last_days"), days: z.number().int().min(1).max(731) }).strict(),
]);
export type DefaultPeriod = z.infer<typeof periodSchema>;

export const definitionSchema = z
    .object({
        schema: z.literal(DEFINITION_SCHEMA).default(DEFINITION_SCHEMA),
        steps: z.array(stepSchema).min(MIN_STEPS, `A funnel needs at least ${MIN_STEPS} steps`).max(MAX_STEPS, `A funnel has at most ${MAX_STEPS} steps`),
        scope: z.object({ campaign_id: id.optional(), lead_sheet_id: id.optional() }).strict().default({}),
        period: periodSchema.default({ kind: "all" }),
        anchor: z.enum(FUNNEL_ANCHORS).default("contacted_in_period"),
    })
    .strict()
    .superRefine((def, ctx) => {
        if (def.scope.campaign_id && def.scope.lead_sheet_id) ctx.addIssue({ code: "custom", path: ["scope"], message: "Pick a campaign or a lead sheet, not both" });
        def.steps.forEach((step, i) => {
            if (!step.stage && step.rules.length === 0) ctx.addIssue({ code: "custom", path: ["steps", i], message: "A step needs a stage or at least one rule" });
            if (!step.stage && !step.label) ctx.addIssue({ code: "custom", path: ["steps", i, "label"], message: "Name this step" });
            const timed = step.rules.filter((r) => r.type === "within_days_of_previous");
            if (timed.length > 1) ctx.addIssue({ code: "custom", path: ["steps", i, "rules"], message: "Use the timing rule once per step" });
            if (timed.length > 0 && (i === 0 || !step.stage || !def.steps[i - 1]!.stage)) {
                ctx.addIssue({ code: "custom", path: ["steps", i, "rules"], message: "The timing rule needs a stage on this step and on the step before it" });
            }
        });
    });
export type Definition = z.infer<typeof definitionSchema>;

/** Name and description limits, shared by the routes. */
export const nameSchema = z.string().trim().min(2, "Give the funnel a name of at least 2 characters").max(80);
export const descriptionSchema = z.string().trim().max(500);

/** The label a step shows: its own, else its stage's, else "Step N". */
export function stepLabel(step: Step, index: number): string {
    return step.label ?? (step.stage ? STAGE_LABEL.get(step.stage) : undefined) ?? `Step ${index + 1}`;
}

/** The definition as stored: parsed (defaults filled in), key order fixed. */
export function normalizeDefinition(def: Definition): Definition {
    return definitionSchema.parse(def);
}

/** The export file of a funnel. Ids inside it (campaigns, lead sheets, tags, deal stages) only resolve in the workspace they came from. */
export const EXPORT_FORMAT = "plutomis-funnel";
export const exportSchema = z
    .object({
        format: z.literal(EXPORT_FORMAT),
        version: z.literal(1),
        name: nameSchema,
        description: descriptionSchema.nullish(),
        definition: definitionSchema,
    })
    .strict();
export type FunnelExport = z.infer<typeof exportSchema>;
