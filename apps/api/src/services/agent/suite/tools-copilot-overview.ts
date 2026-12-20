/**
 * Pluto's overview, diagnosis and "show me" tools (read only, migration 69).
 *   get_workspace_overview   setup completeness (what exists, what is missing) and the key numbers
 *   diagnose_funnel          the funnel service plus campaign, template and bot numbers, as findings with their evidence
 *   explain_campaign         one campaign in plain words: audience, senders, steps, schedule, status, numbers, what is missing
 *   open_screen              a deep link (and the draft id) so the app can open the right screen with the draft prefilled and what changed highlighted
 * They read and explain; the agents (campaigns, reply bot, booking bot) do the running.
 */
import { z } from "zod";
import { runFunnel } from "../../funnel/funnel.service.js";
import { CrmError, type CrmContext } from "../../crm/common.js";
import { followUpStepProblem } from "../../../lib/campaign-validation.js";
import { checkTemplate, templateErrors } from "../../../lib/template-checks.js";
import { waitingCounts } from "../../bot/drafts.service.js";
import { getSetupScore, type SetupView } from "../../proactive/setup.service.js";
import type { Db } from "../../proactive/common.js";
import { clip, dbOf, ToolNotFound, untrusted, type SuiteCtx, type SuiteTool } from "./kit.js";
import { plainId, campaignHref, sheetHref } from "./tools-copilot-shared.js";

const cctx = (c: SuiteCtx): CrmContext => ({ workspaceId: c.workspaceId, userId: c.userId, role: String(c.role ?? "viewer") });
const n = (v: any) => Number(v?.n ?? 0);
const pct = (num: number, den: number) => (den > 0 ? Math.round((num / den) * 1000) / 10 : null);
const parse = (v: unknown, fallback: any = null) => {
    if (v == null || v === "") return fallback;
    if (typeof v !== "string") return v;
    try {
        return JSON.parse(v);
    } catch {
        return fallback;
    }
};
const optional = async <T>(fn: () => Promise<T>, fallback: T): Promise<T> => {
    try {
        return await fn();
    } catch (err: any) {
        if (err?.code === "ER_NO_SUCH_TABLE" || err?.code === "ER_BAD_FIELD_ERROR") return fallback;
        throw err;
    }
};

const NONE = z.object({}).strict();

/** The overview's checklist rows, taken straight from the setup score (a row is ok only when its item is fully done). */
export function setupItemsForOverview(setup: SetupView) {
    return setup.items.map((i) => ({ key: i.key, label: i.label, ok: i.state === "done", state: i.state, hint: i.detail, href: i.action.href }));
}

export const getWorkspaceOverviewTool: SuiteTool<z.infer<typeof NONE>> = {
    name: "get_workspace_overview", title: "Workspace overview", tier: "T0", effect: "read", minRole: "member",
    description: "A snapshot of the whole workspace: what is set up and what is missing (LinkedIn accounts, Business Profile, lead sheets, campaigns and their follow-ups, templates, reply bot, booking and calendar, SOP docs, content automation), a completeness score and the key numbers (leads, replies, meetings, what waits for the person). Use it first when someone asks what to do next or how things stand.",
    schema: NONE,
    async run(_a, ctx) {
        const d = dbOf(ctx);
        const ws = ctx.workspaceId;
        const q = async (sql: string, params: any[] = [ws]) => n(await optional(() => d.queryOne(sql, params), { n: 0 }));
        const [ownAccounts, sheets, leads, replied, templates] = await Promise.all([
            q(`SELECT COUNT(*) AS n FROM linkedin_accounts WHERE removed_at IS NULL AND (workspace_id = ? AND user_id = ? AND (status IS NULL OR status = 'active'))`, [ws, ctx.userId]),
            q(`SELECT COUNT(*) AS n FROM lead_sheets WHERE workspace_id = ?`),
            q(`SELECT COUNT(*) AS n FROM leads WHERE workspace_id = ?`),
            q(`SELECT COUNT(*) AS n FROM leads WHERE workspace_id = ? AND (first_response_date IS NOT NULL OR COALESCE(reply_count, 0) > 0)`),
            q(`SELECT COUNT(*) AS n FROM message_templates WHERE workspace_id = ?`),
        ]);
        const camps = (await d.query(`SELECT id, name, status, follow_up_messages, flow_settings, working_hours, lead_sheet_id, linkedin_account_ids FROM campaigns WHERE workspace_id = ? LIMIT 200`, [ws])) as any[];
        const byStatus: Record<string, number> = {};
        for (const c of camps) byStatus[c.status ?? "draft"] = (byStatus[c.status ?? "draft"] ?? 0) + 1;
        const noFollowUp = camps.filter((c) => !!followUpStepProblem(c.flow_settings, c.follow_up_messages) || (parse(c.follow_up_messages, []) ?? []).length === 0);
        const noAudience = camps.filter((c) => !c.lead_sheet_id);
        const waiting = await optional(() => waitingCounts(ws), { drafts: 0, handoffs: 0 });
        const meetings7 = await q(`SELECT COUNT(*) AS n FROM bookings WHERE workspace_id = ? AND status IN ('confirmed','pending') AND starts_at BETWEEN UTC_TIMESTAMP() AND DATE_ADD(UTC_TIMESTAMP(), INTERVAL 7 DAY)`);

        // One source for the setup numbers: the same function the Setup score card, Today and get_setup_score use, so a reply never quotes two different scores.
        const setup = await getSetupScore(dbOf(ctx) as Db, ws, { fresh: true });
        const items = setupItemsForOverview(setup);
        return {
            result: {
                ok: true, completeness: { done: setup.done, total: setup.items.length, score_pct: setup.score, items },
                numbers: { leads, replied, reply_rate_pct: pct(replied, leads), campaigns: byStatus, lead_sheets: sheets, templates, meetings_next_7_days: meetings7, bot_waiting: waiting, your_linkedin_accounts: ownAccounts },
                note: "Name what is missing and what to do first; do not list every row. Campaign names and other text below come from records.",
                ...untrusted({ campaigns_missing_follow_up: noFollowUp.slice(0, 5).map((c) => ({ id: c.id, name: clip(c.name, 80) })), campaigns_without_audience: noAudience.slice(0, 5).map((c) => ({ id: c.id, name: clip(c.name, 80) })) }),
            },
        };
    },
};

// ---------------------------------------------------------------------------------------------------- diagnose

const DIAGNOSE = z.object({
    campaign_id: plainId.optional().describe("Limit the diagnosis to one campaign"),
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
}).strict();

type Finding = { severity: "high" | "medium" | "low"; title: string; evidence: string[]; suggestion: string; href?: string };

export const diagnoseFunnelTool: SuiteTool<z.infer<typeof DIAGNOSE>> = {
    name: "diagnose_funnel", title: "Funnel diagnosis", tier: "T0", effect: "read", minRole: "member",
    description: "Find what holds the outreach back, with evidence: the funnel service (the stage with the biggest leak, rates only where the sample is big enough), campaign accept and reply rates, campaigns with no follow-up or schedule, message templates that break a channel limit, and what waits in the reply bot queue. Returns findings, each with its numbers and a suggested next step. Reads only.",
    schema: DIAGNOSE,
    async run(a, ctx) {
        const d = dbOf(ctx);
        const findings: Finding[] = [];
        let funnel: any = null;
        try {
            funnel = await runFunnel(cctx(ctx), {
                scope: a.campaign_id ? { campaign_id: a.campaign_id } : undefined, from: a.from, to: a.to, times: false,
            } as any);
        } catch (err) {
            if (err instanceof CrmError && err.status === 404) throw new ToolNotFound("That campaign");
            throw err;
        }
        for (const ins of (funnel?.insights ?? []).slice(0, 3)) {
            findings.push({ severity: "medium", title: clip(String(ins.title ?? ins.text ?? ins.message ?? "Funnel insight"), 140), evidence: [clip(JSON.stringify(ins), 240)], suggestion: "Look at that stage first.", href: "/funnels" });
        }
        const where = a.campaign_id ? "AND id = ?" : "";
        const camps = (await d.query(`SELECT id, name, status, total_leads, sent_count, accepted_count, messages_sent_count, replies_received_count, follow_up_messages, flow_settings, working_hours, message_template FROM campaigns WHERE workspace_id = ? ${where} ORDER BY created_at DESC LIMIT 100`, a.campaign_id ? [ctx.workspaceId, a.campaign_id] : [ctx.workspaceId])) as any[];
        if (a.campaign_id && camps.length === 0) throw new ToolNotFound("That campaign");
        for (const c of camps) {
            const sent = Number(c.sent_count ?? 0), acc = Number(c.accepted_count ?? 0), rep = Number(c.replies_received_count ?? 0);
            const href = campaignHref(c.id);
            if (sent >= 30 && pct(acc, sent)! < 20) findings.push({ severity: "high", title: `Low accept rate in "${clip(c.name, 50)}"`, evidence: [`${acc} of ${sent} connection requests accepted (${pct(acc, sent)}%)`], suggestion: "Review the connection note and the audience fit; a shorter note without links often helps.", href });
            if (acc >= 20 && pct(rep, acc)! < 10) findings.push({ severity: "medium", title: `Few replies in "${clip(c.name, 50)}"`, evidence: [`${rep} replies after ${acc} accepted (${pct(rep, acc)}%)`], suggestion: "Rework the first follow-up message and the delay before it.", href });
            if (["active", "paused", "draft"].includes(c.status) && ((parse(c.follow_up_messages, []) ?? []).length === 0 || followUpStepProblem(c.flow_settings, c.follow_up_messages))) findings.push({ severity: c.status === "active" ? "high" : "medium", title: `No follow-up in "${clip(c.name, 50)}"`, evidence: ["Nobody gets a message after accepting."], suggestion: "Add a follow-up step with a message.", href });
            if (c.status === "active" && !c.working_hours) findings.push({ severity: "medium", title: `No working hours in "${clip(c.name, 50)}"`, evidence: ["With no schedule the campaign may send around the clock, weekends included."], suggestion: "Set working hours on the Schedule tab.", href });
        }
        const templates = (await d.query(`SELECT id, name, type, subject, message FROM message_templates WHERE workspace_id = ? ORDER BY updated_at DESC LIMIT 100`, [ctx.workspaceId])) as any[];
        for (const t of templates) {
            const errs = templateErrors(checkTemplate({ message: String(t.message ?? ""), subject: t.subject, type: t.type ?? "connection_request" }));
            if (errs.length) findings.push({ severity: "medium", title: `Template "${clip(t.name, 50)}" breaks a check`, evidence: errs.slice(0, 2).map((e) => e.message), suggestion: "Fix it in the Message Library.", href: `/templates?template=${t.id}` });
        }
        const waiting = await optional(() => waitingCounts(ctx.workspaceId, a.campaign_id ?? null), { drafts: 0, handoffs: 0 });
        if (waiting.handoffs > 0) findings.push({ severity: "high", title: `${waiting.handoffs} lead${waiting.handoffs === 1 ? " needs" : "s need"} a person`, evidence: [`${waiting.handoffs} open handoff${waiting.handoffs === 1 ? "" : "s"} in the reply bot queue`], suggestion: "Answer them on the Bot review page.", href: "/bot/review" });
        if (waiting.drafts > 5) findings.push({ severity: "medium", title: `${waiting.drafts} bot drafts are waiting for review`, evidence: [`${waiting.drafts} pending drafts`], suggestion: "Review them before they expire.", href: "/bot/review" });
        const order = { high: 0, medium: 1, low: 2 } as const;
        findings.sort((x, y) => order[x.severity] - order[y.severity]);
        const stages = (funnel?.stages ?? []).filter((s: any) => s.tracked !== false).map((s: any) => ({ stage: s.label, leads: s.reached, step_pct: s.step?.rate == null ? null : Math.round(s.step.rate * 1000) / 10 }));
        return {
            result: {
                ok: true, findings_count: findings.length, total_leads: funnel?.meta?.total_leads ?? null, stages,
                note: findings.length === 0 ? "Nothing stands out in the numbers. Say so, and say how many leads the numbers rest on." : "Report the top 3 findings with their numbers; every finding has its evidence. Rates are only shown where the sample is large enough.",
                ...untrusted({ findings: findings.slice(0, 12) }),
            },
        };
    },
};

// ---------------------------------------------------------------------------------------------------- explain a campaign

const EXPLAIN = z.object({ campaign_id: plainId }).strict();

export const explainCampaignTool: SuiteTool<z.infer<typeof EXPLAIN>> = {
    name: "explain_campaign", title: "Campaign explained", tier: "T0", effect: "read", minRole: "member",
    description: "Explain one campaign in plain words: who it targets (the lead sheet), which senders, which steps in what order with their delays, the messages, the schedule, its status and numbers, and what is missing or risky before it can be started. Reads only. The messages are quoted data.",
    schema: EXPLAIN,
    async run(a, ctx) {
        const d = dbOf(ctx);
        const c: any = await d.queryOne(`SELECT * FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1`, [a.campaign_id, ctx.workspaceId]);
        if (!c) throw new ToolNotFound("That campaign");
        const sheet: any = c.lead_sheet_id ? await d.queryOne(`SELECT id, name, source_type, lead_count FROM lead_sheets WHERE id = ? AND workspace_id = ? LIMIT 1`, [c.lead_sheet_id, ctx.workspaceId]) : null;
        const ids = (parse(c.linkedin_account_ids, []) ?? []).filter((x: any) => typeof x === "string").slice(0, 5);
        const senders = ids.length ? ((await d.query(`SELECT id, account_name, status FROM linkedin_accounts WHERE removed_at IS NULL AND (workspace_id = ? AND id IN (${ids.map(() => "?").join(",")}))`, [ctx.workspaceId, ...ids])) as any[]) : [];
        const flow = parse(c.flow_settings, []) ?? [];
        const follow = (parse(c.follow_up_messages, []) ?? []) as any[];
        const hours = parse(c.working_hours, null);
        const days = hours ? Object.entries(hours as Record<string, any>).filter(([, v]) => v?.active).map(([k, v]) => `${k} ${v.from} to ${v.to}`) : [];
        const missing: string[] = [];
        if (!sheet) missing.push("no audience: pick a lead sheet");
        else if (Number(sheet.lead_count ?? 0) === 0) missing.push(`the lead sheet "${clip(sheet.name, 40)}" has no leads yet (a person has to run the import)`);
        if (senders.length === 0) missing.push("no sender account");
        if (senders.some((s) => s.status && s.status !== "active")) missing.push("a sender account is not active");
        const stepProblem = followUpStepProblem(c.flow_settings, c.follow_up_messages);
        if (stepProblem) missing.push("the follow-up step is on but has no message");
        if (!hours) missing.push("no working hours (it may send around the clock)");
        const sent = Number(c.sent_count ?? 0), acc = Number(c.accepted_count ?? 0), rep = Number(c.replies_received_count ?? 0);
        const steps = (Array.isArray(flow) ? flow : []).filter((s: any) => s?.isActive).map((s: any) => String(s.id));
        return {
            result: {
                ok: true,
                status: c.status, href: campaignHref(c.id),
                can_start: missing.length === 0 && c.status !== "active",
                note: "Starting is a person's decision: say what is missing and point to the campaign page. Do not say you started or will start anything.",
                numbers: { leads: Number(c.total_leads ?? 0), requests_sent: sent, accepted: acc, accept_rate_pct: pct(acc, sent), replies: rep, reply_rate_pct: pct(rep, acc) },
                missing_before_start: missing,
                schedule: { timezone: c.schedule_timezone ?? "UTC", windows: days },
                daily_limit: c.daily_limit == null ? null : Number(c.daily_limit),
                ...untrusted({
                    name: clip(c.name, 100),
                    audience: sheet ? { id: sheet.id, name: clip(sheet.name, 80), source: sheet.source_type, leads: Number(sheet.lead_count ?? 0), href: sheetHref(sheet.id) } : null,
                    senders: senders.map((s) => ({ name: clip(s.account_name, 60), status: s.status })),
                    steps,
                    connection_note: c.message_template ? clip(c.message_template, 400) : null,
                    follow_ups: follow.slice(0, 10).map((f, i) => ({ step: i + 1, after_days: Number(f.delay ?? 0), after_hours: Number(f.delay_hours ?? 0), message: clip(f.message ?? f.text ?? "", 400) })),
                }),
            },
        };
    },
};

// ---------------------------------------------------------------------------------------------------- show me

export const SCREENS = ["campaign", "lead_sheet", "template", "doc", "profile", "bot", "bot_campaign", "calendar", "approvals", "funnel", "campaigns", "lead_sheets", "templates", "settings_copilot"] as const;
const OPEN = z.object({
    screen: z.enum(SCREENS),
    entity_id: plainId.optional().describe("The id of the campaign, lead sheet, template or doc to open"),
    highlight: z.array(z.string().max(40)).max(8).optional().describe("Names of the fields that changed, for example connection_note"),
}).strict();

const NEEDS_ID = new Set(["campaign", "lead_sheet", "template", "doc", "bot_campaign"]);

export const openScreenTool: SuiteTool<z.infer<typeof OPEN>> = {
    name: "open_screen", title: "Open a screen", tier: "T0", effect: "read", minRole: "member",
    description: "Show the person a screen: returns a deep link and the id of the draft, so the app can open the right page with the draft loaded and the fields you changed highlighted. Use it after you created or changed something, so they can look at it. It only offers a link: the person presses Open.",
    schema: OPEN,
    async run(a, ctx) {
        const d = dbOf(ctx);
        if (NEEDS_ID.has(a.screen) && !a.entity_id) return { result: { ok: false, error: `${a.screen} needs an entity_id.` } };
        const table: Record<string, string> = { campaign: "campaigns", bot_campaign: "campaigns", lead_sheet: "lead_sheets", template: "message_templates", doc: "docs" };
        let label: string | null = null;
        if (a.entity_id && table[a.screen]) {
            const col = table[a.screen] === "docs" ? "title" : "name";
            const r: any = await d.queryOne(`SELECT ${col} AS label FROM ${table[a.screen]} WHERE id = ? AND workspace_id = ? LIMIT 1`, [a.entity_id, ctx.workspaceId]);
            if (!r) throw new ToolNotFound(a.screen === "bot_campaign" ? "Campaign" : a.screen.replace(/_/g, " ").replace(/^./, (m) => m.toUpperCase()));
            label = r.label;
        }
        const id = a.entity_id ?? "";
        const base: Record<string, string> = {
            campaign: campaignHref(id), bot_campaign: `${campaignHref(id)}/bot`, lead_sheet: sheetHref(id), template: `/templates?template=${id}`, doc: `/docs/${id}`, profile: "/settings?tab=business-profile", bot: "/bot",
            calendar: "/calendar", approvals: "/copilot?tab=approvals", funnel: "/funnels", campaigns: "/campaigns", lead_sheets: "/lists", templates: "/templates", settings_copilot: "/settings?tab=copilot",
        };
        const hl = (a.highlight ?? []).filter((h) => /^[a-z0-9_]{1,40}$/i.test(h));
        const href = base[a.screen] + (hl.length ? `${base[a.screen].includes("?") ? "&" : "?"}changed=${hl.join(",")}` : "");
        return {
            result: { ok: true, href, draft_id: a.entity_id ?? null, highlight: hl, note: "A button to open it is shown to the person. Do not say you opened it." },
            ui: { type: "open_screen", data: { href, label: label ? clip(label, 80) : a.screen.replace(/_/g, " "), screen: a.screen, entity_id: a.entity_id ?? null, highlight: hl } },
        };
    },
};

export const COPILOT_OVERVIEW_TOOLS: SuiteTool<any>[] = [getWorkspaceOverviewTool, diagnoseFunnelTool, explainCampaignTool, openScreenTool];
