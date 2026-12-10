/**
 * /api/v1/funding/raise: the Raise workspace of the Funding suite (migration 112). Contract: docs/funding-suite/raise-backend-plan.md.
 *
 *   GET    /status                 { enabled }                                    (never gated by the flag)
 *   GET    /profile                the raise profile + the read-only business prefill
 *   PUT    /profile                merge into the raise profile                   member and up
 *   GET    /matches?tier&stretch&type&limit&cursor  investors ranked for this raise, from saved scores, 50 at a time (status scoring | ready)
 *   POST   /targets { fund_id, source? }        add a fund with a saved score snapshot       member and up
 *   GET    /targets?stage&limit&cursor           50 a page at most (a bigger limit is clamped), fixed order: stage, score, newest
 *   GET    /targets/:id                          one target (a deep link to an investor beyond the loaded pages)
 *   PATCH  /targets/:id { stage, pass_reason, notes, warm_intro_asked }                  member and up
 *   POST   /targets/:id/undo-stage              undo the latest mark                        member and up
 *   DELETE /targets/:id                                                                     member and up
 *   GET    /funnel-cuts            counts by tier, fund type, cold vs warm, pass reason
 *   GET    /board?limit                 every stage of the board in one answer: { columns: [{ stage, items (50 at most), total, next_cursor }], total }; a column's
 *                                       next page is GET /targets?stage=<stage>&cursor=<next_cursor>
 *   GET    /summary                     the cockpit: { profile (as GET /profile), cuts (as GET /funnel-cuts), deck (as GET /deck), matches: { state, counts, progress }, templates_added }
 *
 * Runs behind authenticate + verifyWorkspaceAccess + the FUNDING_SUITE flag (off: 404 as if the route did not exist). The workspace comes from the
 * verified request, never from the body or query; a target of another workspace answers the same 404 as a missing one. Nothing here sends anything.
 */
import { z } from "zod";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { hideForeignReferencesOnRoutes } from "../../lib/tenant-references.js";
import { zodViolations, violationBody } from "../../lib/limits-zod.js";
import { CrmError, type CrmContext } from "../../services/crm/common.js";
import { fundingSuiteEnabled } from "../../services/funding-raise/flag.js";
import { ensureFreshGrants, suiteWriteRefusal } from "../../services/suite-plans/grants.js";
import { profileBody, profileView, saveProfile } from "../../services/funding-raise/profile.js";
import { listMatches } from "../../services/funding-raise/matches.service.js";
import { FUND_TYPES } from "../../services/fundraising/funds.service.js";
import { PASS_REASONS, TARGET_STAGES, addTarget, boardTargets, deleteTarget, funnelCuts, getTarget, listTargets, patchTarget, undoTargetStage } from "../../services/funding-raise/targets.service.js";
import { raiseSummary } from "../../services/funding-raise/summary.service.js";

const id = z.string().min(1).max(64);
const flag = z.preprocess((v) => (v === "1" || v === "true" || v === true ? true : v === "0" || v === "false" || v === false ? false : v), z.boolean().optional());
const cursor = z.string().min(1).max(400).optional(); // a keyset cursor is the base64 of a sort key of up to 120 characters (about 170), see decodeKeyCursor

/** One or several investor types: `type=vc`, `type=vc,angel_investor` or a repeated `type`. Checked against the fund_type vocabulary; an empty value means no filter. */
const fundTypes = z.preprocess(
    (v) => (typeof v === "string" ? (v.trim() === "" ? undefined : v.split(",").map((s) => s.trim())) : v),
    z.array(z.enum(FUND_TYPES)).min(1).max(FUND_TYPES.length).transform((a) => FUND_TYPES.filter((t) => a.includes(t))).optional(),
);

export const matchesQuery = z.object({ tier: z.enum(["strong", "good", "stretch"]).optional(), stretch: flag, type: fundTypes, limit: z.coerce.number().int().min(1).max(100).optional(), cursor }).strict();
export const targetsQuery = z.object({ stage: z.enum(TARGET_STAGES).optional(), limit: z.coerce.number().int().min(1).transform((n) => Math.min(n, 50)).optional(), cursor }).strict();
export const boardQuery = z.object({ limit: z.coerce.number().int().min(1).transform((n) => Math.min(n, 50)).optional() }).strict();
export const addBody = z.object({ fund_id: id, source: z.enum(["match", "manual"]).optional() }).strict();
export const patchBody = z
    .object({
        stage: z.enum(TARGET_STAGES).optional(),
        pass_reason: z.enum(PASS_REASONS).nullable().optional(),
        notes: z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().max(2000).nullable().optional()),
        warm_intro_asked: z.boolean().optional(),
    })
    .strict()
    .refine((b) => Object.values(b).some((v) => v !== undefined), { message: "Send at least one field to change", path: ["stage"] });

export default async function fundingRaiseRoutes(fastify: any) {
    hideForeignReferencesOnRoutes(fastify);
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);
    const B = "/api/v1/funding/raise";
    fastify.addHook("preHandler", async (request: any, reply: any) => {
        if (reply.sent) return;
        const path = String(request.url).split("?")[0].replace(/\/+$/, "");
        if (path === `${B}/status`) return;
        if (!fundingSuiteEnabled(request.workspace?.id)) return reply.code(404).send({ success: false, error: { code: "not_found", message: "Not found" } });
        const refusal = suiteWriteRefusal("funding", request.workspace?.id, request.method);
        if (refusal) return reply.code(402).send(refusal);
    });

    const ctxOf = (request: any): CrmContext => ({ workspaceId: request.workspace.id, userId: request.auth.userId, role: request.workspace.role });
    const run = (fn: (ctx: CrmContext, request: any) => Promise<unknown>) => async (request: any, reply: any) => {
        try {
            return reply.send({ success: true, data: await fn(ctxOf(request), request) });
        } catch (err: any) {
            if (err instanceof CrmError) return reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message, ...(err.extra ?? {}) } });
            throw err;
        }
    };
    const validated = <T>(schema: z.ZodType<T, z.ZodTypeDef, any>, source: "body" | "query", fn: (ctx: CrmContext, input: T, request: any) => Promise<unknown>) => async (request: any, reply: any) => {
        const parsed = schema.safeParse(source === "body" ? (request.body ?? {}) : (request.query ?? {}));
        if (!parsed.success) return reply.code(400).send(violationBody(zodViolations(parsed.error)));
        return run((ctx, req) => fn(ctx, parsed.data, req))(request, reply);
    };

    fastify.get(`${B}/status`, run(async (ctx) => { await ensureFreshGrants(); return { enabled: fundingSuiteEnabled(ctx.workspaceId) }; }));
    fastify.get(`${B}/profile`, run(async (ctx) => profileView(ctx.workspaceId)));
    fastify.put(`${B}/profile`, validated(profileBody, "body", async (ctx, body) => saveProfile(ctx, body)));
    fastify.get(`${B}/matches`, validated(matchesQuery, "query", async (ctx, q) => listMatches(ctx, q)));
    fastify.post(`${B}/targets`, validated(addBody, "body", async (ctx, b) => addTarget(ctx, b.fund_id, b.source ?? "match")));
    fastify.get(`${B}/targets`, validated(targetsQuery, "query", async (ctx, q) => listTargets(ctx, q)));
    fastify.get(`${B}/targets/:id`, run(async (ctx, request) => getTarget(ctx, String(request.params.id).slice(0, 64))));
    fastify.patch(`${B}/targets/:id`, validated(patchBody, "body", async (ctx, b, request) => patchTarget(ctx, String(request.params.id).slice(0, 64), b)));
    fastify.post(`${B}/targets/:id/undo-stage`, run(async (ctx, request) => undoTargetStage(ctx, String(request.params.id).slice(0, 64))));
    fastify.delete(`${B}/targets/:id`, run(async (ctx, request) => deleteTarget(ctx, String(request.params.id).slice(0, 64))));
    fastify.get(`${B}/funnel-cuts`, run(async (ctx) => funnelCuts(ctx)));
    fastify.get(`${B}/board`, validated(boardQuery, "query", async (ctx, q) => boardTargets(ctx, q)));
    fastify.get(`${B}/summary`, run(async (ctx) => raiseSummary(ctx)));
}
