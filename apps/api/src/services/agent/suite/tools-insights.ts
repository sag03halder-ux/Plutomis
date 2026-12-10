/**
 * Read-only agent tools for campaigns, the funnel and the Bot queue.
 *
 * The Bot tools only READ the queue (waiting drafts and handoffs). There is deliberately no tool that approves,
 * edits, sends or rejects a draft, or resolves a handoff: those stay on the Bot review page, done by a person.
 * Everything in a draft or handoff (the lead's messages, the suggested reply) is quoted data.
 */
import { z } from "zod";
import { CrmError, type CrmContext } from "../../crm/common.js";
import { runFunnel } from "../../funnel/funnel.service.js";
import { getDraft, listDrafts, waitingCounts } from "../../bot/drafts.service.js";
import { listHandoffs } from "../../bot/handoffs.service.js";
import { BotError } from "../../bot/errors.js";
import { clip, dbOf, errorResult, ToolNotFound, untrusted, type SuiteCtx, type SuiteTool } from "./kit.js";

const id = z.string().min(1).max(64);
const cctx = (c: SuiteCtx): CrmContext => ({ workspaceId: c.workspaceId, userId: c.userId, role: String(c.role ?? "viewer") });

const LIST_CAMPAIGNS = z.object({ status: z.string().trim().max(30).optional().describe("For example active, paused, draft, completed"), q: z.string().trim().max(100).optional(), limit: z.number().int().min(1).max(30).default(15) }).strict();
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => "\\" + c);
const rate = (num: number, den: number) => (den > 0 ? Math.round((num / den) * 1000) / 10 : null);

const campaignRow = (r: any) => ({
    id: r.id, name: clip(r.name, 120), status: r.status, leads: Number(r.total_leads ?? 0), requests_sent: Number(r.sent_count ?? 0), accepted: Number(r.accepted_count ?? 0),
    messages_sent: Number(r.messages_sent_count ?? 0), replies: Number(r.replies_received_count ?? 0),
    accept_rate_pct: rate(Number(r.accepted_count ?? 0), Number(r.sent_count ?? 0)), reply_rate_pct: rate(Number(r.replies_received_count ?? 0), Number(r.sent_count ?? 0)),
    href: `/campaigndetails?id=${r.id}`,
});
const CAMPAIGN_COLS = "id, name, status, total_leads, sent_count, accepted_count, messages_sent_count, replies_received_count, created_at";

export const listCampaignsTool: SuiteTool<z.infer<typeof LIST_CAMPAIGNS>> = {
    name: "list_campaigns", title: "Campaigns", tier: "T0", effect: "read", minRole: "viewer",
    description: "List campaigns with their headline numbers (leads, requests sent, accepted, messages, replies, accept and reply rates), newest first.",
    schema: LIST_CAMPAIGNS,
    async run(a, ctx) {
        const where = ["workspace_id = ?"];
        const params: (string | number)[] = [ctx.workspaceId];
        if (a.status) where.push("status = ?"), params.push(a.status);
        if (a.q) where.push("name LIKE ?"), params.push(`%${likeEscape(a.q)}%`);
        const rows = (await dbOf(ctx).query(`SELECT ${CAMPAIGN_COLS} FROM campaigns WHERE ${where.join(" AND ")} ORDER BY created_at DESC LIMIT ${a.limit}`, params)) as any[];
        return { result: { ok: true, count: rows.length, ...untrusted({ campaigns: rows.map(campaignRow) }) } };
    },
};

const CAMPAIGN = z.object({ campaign_id: id }).strict();
export const getCampaignStatsTool: SuiteTool<z.infer<typeof CAMPAIGN>> = {
    name: "get_campaign_stats", title: "Campaign stats", tier: "T0", effect: "read", minRole: "viewer",
    description: "Headline numbers of one campaign (leads, requests, accepted, messages, replies, rates). For the stage-by-stage funnel use get_funnel with the campaign id.",
    schema: CAMPAIGN,
    async run(a, ctx) {
        const row = await dbOf(ctx).queryOne(`SELECT ${CAMPAIGN_COLS} FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1`, [a.campaign_id, ctx.workspaceId]);
        if (!row) throw new ToolNotFound("That campaign");
        return { result: { ok: true, ...untrusted({ campaign: campaignRow(row) }) } };
    },
};

const FUNNEL = z.object({
    campaign_id: id.optional(), lead_sheet_id: id.optional(),
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("First day, YYYY-MM-DD, with to"), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    tz: z.string().max(64).optional().describe("IANA time zone, default UTC"),
    anchor: z.enum(["contacted_in_period", "added_in_period"]).optional(),
    compare: z.enum(["none", "previous_period"]).optional(),
}).strict();

export const getFunnelTool: SuiteTool<z.infer<typeof FUNNEL>> = {
    name: "get_funnel", title: "Funnel", tier: "T0", effect: "read", minRole: "viewer",
    description: "The outreach funnel numbers from the funnel service: leads that reached each stage (requests, accepted, messaged, replied, booked ...), step conversion, biggest leak. Whole workspace, or one campaign or lead sheet, optionally for a period.",
    schema: FUNNEL,
    async run(a, ctx) {
        let out: any;
        try {
            out = await runFunnel(cctx(ctx), {
                scope: a.campaign_id || a.lead_sheet_id ? { campaign_id: a.campaign_id, lead_sheet_id: a.lead_sheet_id } : undefined,
                from: a.from, to: a.to, tz: a.tz, anchor: a.anchor, compare: a.compare, times: false,
            });
        } catch (err) {
            if (err instanceof CrmError && err.status === 404) throw new ToolNotFound("That campaign or lead sheet");
            throw err;
        }
        const stages = out.stages.map((s: any) => s.tracked === false
            ? { stage: s.label, tracked: false, reason: s.reason }
            : { stage: s.label, leads: s.reached, step_pct: s.step?.rate == null ? null : Math.round(s.step.rate * 1000) / 10, waiting: s.waiting, ended: s.ended, ...(s.previous ? { previous_leads: s.previous.reached, delta_points: s.previous.delta_points } : {}) });
        return {
            result: {
                ok: true,
                summary: { total_leads: out.meta.total_leads, period: out.meta.from ? `${out.meta.from} to ${out.meta.to}` : "all time", tz: out.meta.tz, anchor: out.meta.anchor },
                stages, insights: (out.insights ?? []).slice(0, 3), note: "Rates are null when a stage has too few leads to show a percentage.",
            },
        };
    },
};

const WAITING = z.object({ kind: z.enum(["drafts", "handoffs", "both"]).default("both"), campaign_id: id.optional(), limit: z.number().int().min(1).max(20).default(10) }).strict();
const lead = (l: any) => ({ id: l.id, name: clip(l.name, 80), company: clip(l.company, 80) || null });

export const listBotWaitingTool: SuiteTool<z.infer<typeof WAITING>> = {
    name: "list_bot_waiting", title: "Bot queue", tier: "T0", effect: "read", minRole: "viewer",
    description: "Read what the Bot is waiting on: drafted replies waiting for review and open handoffs (a lead needs a person). Use it to summarize the queue. You cannot approve, edit, send or reject a draft or resolve a handoff: point the person to the Bot review page (/bot/review).",
    schema: WAITING,
    async run(a, ctx) {
        const out: Record<string, unknown> = {};
        const counts = await waitingCounts(ctx.workspaceId, a.campaign_id ?? null);
        if (a.kind !== "handoffs") {
            const d = await listDrafts(ctx.workspaceId, { status: "pending", campaignId: a.campaign_id ?? null, limit: a.limit });
            out.drafts = d.items.map((x) => ({ id: x.id, lead: lead(x.lead), campaign: x.campaign?.name ?? null, intent: x.intent, draft_text: clip(x.draft_text, 500), clean: x.clean, last_inbound_at: x.last_inbound_at, expires_at: x.expires_at }));
        }
        if (a.kind !== "drafts") {
            const h = await listHandoffs(ctx.workspaceId, { status: "open", campaignId: a.campaign_id ?? null, limit: a.limit });
            out.handoffs = h.items.map((x) => ({ id: x.id, lead: lead(x.lead), campaign: x.campaign?.name ?? null, reason: x.reason_label, priority: x.priority, summary: clip(x.summary, 400), created_at: x.created_at }));
        }
        return { result: { ok: true, waiting: counts, review_page: "/bot/review", ...untrusted(out) } };
    },
};

const DRAFT = z.object({ draft_id: id }).strict();
export const getBotDraftTool: SuiteTool<z.infer<typeof DRAFT>> = {
    name: "get_bot_draft", title: "Bot draft", tier: "T0", effect: "read", minRole: "viewer",
    description: "Read one Bot draft with the conversation it answers and the sources it used, so you can summarize or critique it. Read only: approving is done by a person on the Bot review page.",
    schema: DRAFT,
    async run(a, ctx) {
        try {
            const d = await getDraft(ctx.workspaceId, a.draft_id);
            return {
                result: {
                    ok: true,
                    ...untrusted({
                        draft: {
                            id: d.id, status: d.status, lead: lead(d.lead), campaign: d.campaign?.name ?? null, intent: d.intent, draft_text: clip(d.draft_text, 1500), clean: d.clean,
                            conversation: d.context.slice(-8).map((m) => ({ from: m.from, text: clip(m.text, 500), at: m.at })), sources: d.sources.slice(0, 5), review_page: "/bot/review",
                        },
                    }),
                },
            };
        } catch (err) {
            if (err instanceof BotError && err.status === 404) throw new ToolNotFound("That draft");
            throw err;
        }
    },
};

export const INSIGHT_TOOLS: SuiteTool<any>[] = [listCampaignsTool, getCampaignStatsTool, getFunnelTool, listBotWaitingTool, getBotDraftTool];
export { errorResult };
