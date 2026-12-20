/**
 * The three small tools that complete "launch outreach for a segment" as plan steps (migration 71). Each only creates or edits a definition or reads:
 *   add_icp_segment            adds one audience segment to the Business Profile (admins and owners; always a person's yes, either on a Confirm card or as part of an approved plan)
 *   create_campaign_funnel       saves a private funnel scoped to one campaign (the same service and limits as the funnel builder), so the numbers have a home from day one
 *   check_setup_against_sops   runs the Brain check's deterministic checks and reports; it changes no setting
 * None of them sends, starts, steps or schedules anything, and none raises a limit.
 */
import { z } from "zod";
import { CrmError } from "../../crm/common.js";
import { createFunnel, getFunnel, setArchived } from "../../funnel/saved.service.js";
import { definitionSchema, nameSchema } from "../../funnel/definition.js";
import { applyProposedChanges, deleteSegment, loadProfile, ProfileError, realDb } from "../../business-profile/profile.service.js";
import { PROFILE_LIMITS, normalizeList } from "../../../lib/business-profile.js";
import { runBrainCheck } from "../../brain-check/run.service.js";
import { BrainError } from "../../brain-check/common.js";
import { getBrainLlm } from "../../brain-check/sweep.js";
import { askFirstReason, campaignHref, refId, STEP_REF_RE } from "./tools-copilot-shared.js";
import { profileCtx } from "./tools-profile.js";
import { crmCtx } from "./tools-crm.js";
import { clip, dbOf, ToolNotFound, ToolRefused, type PlanPreview, type SuiteCtx, type SuiteTool } from "./kit.js";

const isRef = (v: unknown) => typeof v === "string" && STEP_REF_RE.test(v);
const list = (max: number) => z.array(z.string().trim().min(1).max(PROFILE_LIMITS.list_item_length)).max(max);

// ======================================================================================================================================
// add_icp_segment
// ======================================================================================================================================

export const SEGMENT_FIELDS = z.object({
    name: z.string().trim().min(1).max(PROFILE_LIMITS.segment_name),
    summary: z.string().trim().max(PROFILE_LIMITS.summary).optional(),
    titles: list(PROFILE_LIMITS.list_items).optional(),
    industries: list(PROFILE_LIMITS.list_items).optional(),
    company_sizes: list(PROFILE_LIMITS.list_items).optional(),
    regions: list(PROFILE_LIMITS.list_items).optional(),
    pains: list(PROFILE_LIMITS.list_items).optional(),
    exclusions: list(PROFILE_LIMITS.list_items).optional(),
    angle: z.string().trim().max(PROFILE_LIMITS.angle).optional().describe("What to lead with for this audience"),
}).strict();
const ADD_SEGMENT = SEGMENT_FIELDS.extend({ reason: z.string().max(300).optional() }).strict();

async function segmentPreview(a: z.infer<typeof ADD_SEGMENT>, ctx: SuiteCtx): Promise<PlanPreview> {
    const cur = await loadProfile(realDb, ctx.workspaceId);
    if (cur.segments.some((s) => s.name.trim().toLowerCase() === a.name.trim().toLowerCase())) throw new ToolRefused(`A segment called "${a.name}" already exists. Pick it by its id, or use another name.`, "exists");
    if (cur.segments.length >= PROFILE_LIMITS.segments) throw new ToolRefused(`The profile already has ${PROFILE_LIMITS.segments} segments, the most it holds.`, "limit");
    return {
        risk: "low", creates: `Audience segment "${a.name}" in your Business Profile`, limits: [`A profile holds at most ${PROFILE_LIMITS.segments} segments`],
        willNot: ["Change what any campaign sends or how the bot replies", "Remove or change another segment"],
        details: [
            ...(a.titles?.length ? [{ label: "Job titles", value: a.titles.join(", ") }] : []), ...(a.industries?.length ? [{ label: "Industries", value: a.industries.join(", ") }] : []),
            ...(a.regions?.length ? [{ label: "Regions", value: a.regions.join(", ") }] : []), ...(a.angle ? [{ label: "Angle", value: clip(a.angle, 160) }] : []),
        ],
        target: a.name,
    };
}

export const addIcpSegmentTool: SuiteTool<z.infer<typeof ADD_SEGMENT>> = {
    name: "add_icp_segment", title: "Audience segment added", tier: "T2", effect: "internal_write", minRole: "admin", domain: "setup",
    description: "Add ONE audience segment (name, job titles, industries, company sizes, regions, pains, exclusions, the angle to lead with) to the Business Profile. It never changes another segment. It waits for the person's Confirm card (or the approval of the plan it is a step of). Use propose_profile_changes for anything else in the profile.",
    schema: ADD_SEGMENT,
    pendingTitle: "New audience segment: waiting for you",
    confirmLabel: "Add the segment",
    async confirm() {
        return "Changes to the business profile always wait for a person to confirm them.";
    },
    async preflight(a, ctx) {
        const p = await segmentPreview(a, ctx);
        return { summary: `Add the audience segment "${a.name}" to the Business Profile${a.reason ? `: ${clip(a.reason, 140)}` : ""}`, details: p.details, openUrl: "/settings?tab=business-profile" };
    },
    plan: { describe: segmentPreview },
    async run(a, ctx) {
        await segmentPreview(a, ctx);
        const before = await loadProfile(realDb, ctx.workspaceId);
        const { reason, ...fields } = a;
        const seg: Record<string, unknown> = { name: fields.name };
        for (const [k, v] of Object.entries(fields)) if (k !== "name" && v !== undefined) seg[k] = Array.isArray(v) ? normalizeList(v) : v;
        let out;
        try {
            out = await applyProposedChanges(realDb, profileCtx(ctx), { segments: [seg as any], base_revision: before.revision || undefined, reason: reason ?? "Added by Pluto" } as any);
        } catch (err: any) {
            if (err instanceof ProfileError) {
                if (err.status === 409) throw new ToolRefused("The business profile changed after this was proposed, so nothing was added. Ask again.", "stale");
                throw new ToolRefused(err.message, err.code);
            }
            throw err;
        }
        const after = await loadProfile(realDb, ctx.workspaceId);
        const created = after.segments.find((s) => s.name.trim().toLowerCase() === a.name.trim().toLowerCase());
        return {
            result: { ok: true, segment_id: created?.id ?? null, revision: out.revision },
            action: {
                summary: `Audience segment "${a.name}" added`, entity: created ? { type: "segment", id: created.id, label: a.name } : null, openUrl: "/settings?tab=business-profile", noActivity: true,
                details: out.diff.slice(0, 12).map((d) => ({ label: d.label, value: `${d.from} → ${d.to}` })),
                undo: created ? { type: "segment_remove", segment_id: created.id, expect_revision: out.revision } : null,
            },
        };
    },
};

// ======================================================================================================================================
// create_campaign_funnel
// ======================================================================================================================================

const SAVE_FUNNEL = z.object({
    campaign_id: refId.describe("The campaign the funnel is about (or @step:N for a campaign an earlier plan step creates)"),
    name: z.string().trim().min(2).max(80).describe("Name of the saved funnel, for example Heads of recruiting DE: outreach"),
}).strict();

/** Request sent, accepted, first message, replied: the stages every workspace tracks. Meetings are added by the funnel builder once meeting types exist. */
const FUNNEL_STEPS = [{ stage: "request_sent" }, { stage: "accepted" }, { stage: "first_message" }, { stage: "replied" }] as const;

async function funnelPreview(a: z.infer<typeof SAVE_FUNNEL>, ctx: SuiteCtx): Promise<PlanPreview> {
    nameSchema.parse(a.name);
    let label = "the new campaign";
    if (!isRef(a.campaign_id)) {
        const c: any = await dbOf(ctx).queryOne(`SELECT name FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1`, [a.campaign_id, ctx.workspaceId]);
        if (!c) throw new ToolNotFound("Campaign");
        label = `"${clip(c.name, 60)}"`;
    }
    return {
        risk: "low", creates: `Saved funnel "${a.name}" for ${label}`, limits: ["A workspace keeps at most 50 saved funnels"], willNot: ["Change the campaign", "Start anything"],
        details: [{ label: "Steps", value: "Request sent, accepted, first message, replied" }, { label: "Visible to", value: "Only you until you share it" }], target: a.name,
    };
}

export const saveCampaignFunnelTool: SuiteTool<z.infer<typeof SAVE_FUNNEL>> = {
    name: "create_campaign_funnel", title: "Funnel saved", tier: "T1", effect: "internal_write", minRole: "member", domain: "campaigns",
    description: "Save a private funnel for one campaign (request sent, accepted, first message, replied) so its numbers have a place from the first day. It reads nothing and changes nothing about the campaign.",
    schema: SAVE_FUNNEL,
    confirm: (_a, ctx) => askFirstReason(ctx, "campaigns"),
    pendingTitle: "New saved funnel: waiting for you",
    async preflight(a, ctx) {
        const p = await funnelPreview(a, ctx);
        return { summary: p.creates ?? `Save the funnel "${a.name}"`, details: p.details };
    },
    plan: { describe: funnelPreview },
    async run(a, ctx) {
        await funnelPreview(a, ctx);
        if (isRef(a.campaign_id)) throw new ToolRefused("The campaign this funnel is for was not created, so there is nothing to save it for.", "dependency");
        let saved;
        try {
            const definition = definitionSchema.parse({ steps: FUNNEL_STEPS.map((s) => ({ ...s })), scope: { campaign_id: a.campaign_id } });
            saved = await createFunnel(crmCtx(ctx), { name: a.name, description: "Made by Pluto for one campaign", definition, visibility: "private" }, "Created by Pluto");
        } catch (err: any) {
            if (err instanceof CrmError) throw new ToolRefused(err.message, err.code);
            if (err?.issues) throw new ToolRefused(err.issues.slice(0, 2).map((i: any) => i.message).join("; "), "invalid");
            throw err;
        }
        return {
            result: { ok: true, funnel_id: saved.id, href: `/funnels/${saved.id}` },
            action: { summary: `Funnel "${a.name}" saved`, entity: { type: "funnel", id: saved.id, label: a.name }, openUrl: `/funnels/${saved.id}`, undo: { type: "funnel_archive", funnel_id: saved.id, expect_version: saved.version }, noActivity: true },
        };
    },
};

// ======================================================================================================================================
// check_setup_against_sops
// ======================================================================================================================================

const NONE = z.object({}).strict();
const bctx = (c: SuiteCtx) => ({ workspaceId: c.workspaceId, userId: c.userId, role: String(c.role ?? "viewer"), log: c.log });

export const checkSetupAgainstSopsTool: SuiteTool<z.infer<typeof NONE>> = {
    name: "check_setup_against_sops", title: "Setup checked against your SOPs", tier: "T0", effect: "read", minRole: "member",
    description: "Compare the real setup (messages, campaigns, bot, content, booking, lead sheets) with your SOPs and Business Profile using the Brain check's deterministic checks, and report the findings. It changes no setting and uses no model call. Use it as the last step of a plan so the new campaign is checked.",
    schema: NONE,
    plan: {
        async describe() {
            return { risk: "low", creates: "A Brain check report: no setting changes", changes: null, limits: ["Only the deterministic checks run: no model call"], willNot: ["Change any setting", "Fix anything by itself"], details: [{ label: "Where to see it", value: "Settings, Business profile, Brain check" }], target: "Brain check" };
        },
    },
    async run(_a, ctx) {
        try {
            const out = await runBrainCheck(bctx(ctx), { llm: getBrainLlm() }, { trigger: "agent", include_model: false });
            return { result: { ok: true, score: out.run.score, open_findings: out.run.findings_open, new_findings: out.run.findings_new, reused_previous_result: out.reused, href: "/settings?tab=business-profile&view=brain-check" } };
        } catch (err: any) {
            if (err instanceof BrainError) throw new ToolRefused(err.message, err.code);
            throw err;
        }
    },
};

export const PROACTIVE_UNDO_HANDLERS: Record<string, (ctx: SuiteCtx, plan: Record<string, any>) => Promise<void>> = {
    /** Takes back exactly the segment Pluto added, and only while nobody changed the profile after it. */
    async segment_remove(ctx, p) {
        const now = await loadProfile(realDb, ctx.workspaceId);
        if (!now.segments.some((x) => x.id === p.segment_id)) return;
        if (Number(now.revision) !== Number(p.expect_revision)) throw new ToolRefused("The business profile changed after Pluto added the segment, so it was not removed. Remove it by hand if you want it gone.", "changed_since");
        try {
            await deleteSegment(realDb, profileCtx(ctx), p.segment_id, { revision: Number(p.expect_revision), note: "Undo: segment added by Pluto" });
        } catch (err: any) {
            if (err instanceof ProfileError && err.status === 409) throw new ToolRefused("The business profile changed after Pluto added the segment, so it was not removed.", "changed_since");
            throw err;
        }
    },
    async funnel_archive(ctx, p) {
        const c = crmCtx(ctx);
        const now = await getFunnel(c, p.funnel_id).catch(() => null);
        if (!now) return;
        if (Number(now.version) !== Number(p.expect_version)) throw new ToolRefused("That funnel changed after Pluto saved it, so it was not removed. Archive it by hand if you want it gone.", "changed_since");
        await setArchived(c, p.funnel_id, true);
    },
};

export const PROACTIVE_STEP_TOOLS: SuiteTool<any>[] = [addIcpSegmentTool, saveCampaignFunnelTool, checkSetupAgainstSopsTool];
export { campaignHref };
