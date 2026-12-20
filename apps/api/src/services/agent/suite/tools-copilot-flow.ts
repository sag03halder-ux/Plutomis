/**
 * Pluto's campaign flow tools (feature flag XUPY_SETUP_FLOW): look at what exists before building, ask one question card, and edit ONE part of an
 * existing campaign at a time, including the "Pluto follow-ups" follow-up mode with a goal per step.
 *
 * Same rules as the other creation and edit tools (see tools-copilot-build.ts):
 *   - every write goes through the same service and validator the screens use (CampaignService + assertCampaignPayload, the template checks),
 *     so every range and role rule applies unchanged; no tool here starts, sends, pauses, deletes or changes a limit;
 *   - a change to how a follow-up is WRITTEN (AI mode, its goal, back to a fixed text) always waits for the person's Confirm card;
 *   - ids come from the workspace (a foreign and a missing id are the same "not found"), text from records comes back inside an untrusted_data block;
 *   - what changed can be taken back from its ledger card (undo type campaign_fields_restore, refused when someone changed it since).
 */
import { z } from "zod";
import { LIMITS } from "@plutomis/shared-constants";
import { randomUUID } from "node:crypto";
import { assertCampaignPayload, CAMPAIGN_NAME_MAX, FOLLOW_UP_MAX_DELAY_DAYS, FOLLOW_UP_MAX_MESSAGES } from "../../../lib/campaign-config.js";
import { AI_GOAL_MAX, SOP_DOC_IDS_MAX } from "../../../lib/sop-follow-up.js";
import { clip, dbOf, ToolNotFound, ToolRefused, untrusted, type SuiteCtx, type SuiteRun, type SuiteTool } from "./kit.js";
import { askFirstReason, campaignHref, ownedAccounts, plainId, sheetHref } from "./tools-copilot-shared.js";
import { SCHEDULE, audienceAndSenders, campaigns, flowSteps, fullHours, loadCampaign, parse, same, templateGate } from "./tools-copilot-build.js";
import { aiStepLines, describeDelay, indexOfPosition, StepProblem, viewStep, withAiMode, withFixedText, withGoal, type FollowUpChannel, type StoredStep } from "./follow-up-ai.js";
import { checkSopSelection, followUpSopDocs, NO_SOP_MESSAGE, unmarkedSopDocs } from "./sop-check.js";
import { questionBlock, QUESTION_TOPICS, type QuestionTopic } from "../ui-blocks.js";
import { listSopDocs } from "../../follow-ups/sop-follow-up.service.js";
import { ICP_OPTION, NEW_OPTION, OTHER_OPTION } from "../answers.js";
import { dailyLeadsEnabled } from "../../../queues/cron-daily-leads.job.js";

const CHANNEL = z.enum(["linkedin", "email"]).default("linkedin").describe("linkedin = the LinkedIn message follow-ups (the default); email = the email follow-ups");
const POSITION = z.number().int().min(1).max(FOLLOW_UP_MAX_MESSAGES).describe("The number of the follow-up, starting at 1 (the first message after they connect)");
const GOAL = z.string().trim().min(1, "Add a goal so the AI knows what this follow-up should do.").max(AI_GOAL_MAX).describe(`What THIS follow-up should achieve, in one sentence, specific to its place in the sequence and the campaign purpose (at most ${AI_GOAL_MAX} characters). Examples: step 1 "Thank them for connecting and ask what they are working on"; step 3 "Share one short proof point and offer a 15 minute call". Never reuse one goal for two steps`);
const campaignId = plainId.describe("The campaign id from list_campaigns or discover_setup");

const nameLine = (s: unknown) => clip(String(s ?? "").replace(/\s+/g, " ").trim(), 80);

// ======================================================================================================================================
// Reads
// ======================================================================================================================================

const LIST_SHEETS = z.object({ query: z.string().trim().max(80).optional().describe("Words in the lead sheet name"), limit: z.number().int().min(1).max(30).default(15) }).strict();

export const listLeadSheetsTool: SuiteTool<z.infer<typeof LIST_SHEETS>> = {
    name: "list_lead_sheets", title: "Lead sheets", tier: "T0", effect: "read", minRole: "viewer",
    description: "List the workspace's lead sheets (saved searches and lists leads are collected into), newest first, with how many leads each holds, its source type, its import status and which campaigns already use it. Use this before creating a lead sheet: an existing one may already fit.",
    schema: LIST_SHEETS,
    async run(a, ctx) {
        const d = dbOf(ctx);
        const like = a.query ? `%${a.query.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
        const rows = (await d.query(
            `SELECT id, name, type, source_type, lead_count, import_status FROM lead_sheets WHERE workspace_id = ? ${like ? "AND name LIKE ?" : ""} ORDER BY updated_at DESC LIMIT ${a.limit}`,
            like ? [ctx.workspaceId, like] : [ctx.workspaceId],
        )) as any[];
        const ids = rows.map((r) => String(r.id));
        const used = ids.length ? ((await d.query(`SELECT id, name, status, lead_sheet_id FROM campaigns WHERE workspace_id = ? AND lead_sheet_id IN (${ids.map(() => "?").join(",")})`, [ctx.workspaceId, ...ids])) as any[]) : [];
        const sheets = rows.map((r) => ({
            id: String(r.id), name: nameLine(r.name), source_type: String(r.source_type ?? r.type ?? ""), leads: Number(r.lead_count ?? 0), import_status: String(r.import_status ?? "idle"), href: sheetHref(String(r.id)),
            used_by: used.filter((c) => c.lead_sheet_id === r.id).map((c) => ({ id: String(c.id), name: nameLine(c.name), status: String(c.status ?? "") })),
        }));
        return { result: { ok: true, count: sheets.length, ...untrusted({ lead_sheets: sheets }), ...(sheets.length === 0 ? { note: "No lead sheet matched. That is a complete answer." } : {}) } };
    },
};

const NO_ARGS = z.object({}).strict();

export const listSopDocsTool: SuiteTool<z.infer<typeof NO_ARGS>> = {
    name: "list_follow_up_sops", title: "SOP documents", tier: "T0", effect: "read", minRole: "viewer",
    description: "List the SOP documents the AI-written follow-ups can read: the docs marked for the follow-ups job (the same list the campaign editor shows). Also lists SOP documents that are NOT marked for follow-ups yet, with the AI jobs each one has, so you can offer to mark one with set_doc_ai_use. An empty list is a complete answer: it means no SOP is set up for follow-ups.",
    schema: NO_ARGS,
    async run(_a, ctx) {
        const marked = await listSopDocs(ctx.workspaceId);
        const unmarked = await unmarkedSopDocs(ctx);
        return {
            result: {
                ok: true, count: marked.length,
                ...untrusted({ docs: marked.map((d) => ({ id: d.id, title: nameLine(d.title), updated: d.updated_at })), sop_docs_not_marked_for_follow_ups: unmarked.map((d) => ({ id: d.id, title: nameLine(d.title), ai_jobs: d.ai_jobs })) }),
                ...(marked.length === 0 ? { note: unmarked.length ? "No document is marked for follow-ups yet, but the SOP documents listed in sop_docs_not_marked_for_follow_ups could be. Offer set_doc_ai_use with ai_jobs = that document's ai_jobs plus follow_ups." : NO_SOP_MESSAGE } : {}),
            },
        };
    },
};

function stepsOf(row: any, channel: FollowUpChannel): StoredStep[] {
    const v = parse(channel === "email" ? row.email_follow_up_messages : row.follow_up_messages, []);
    return Array.isArray(v) ? (v as StoredStep[]) : [];
}

const LIST_TEMPLATES = z.object({
    query: z.string().trim().max(80).optional().describe("Words in the template name"),
    type: z.enum(["connection_request", "follow_up", "meeting", "sales", "inmail", "email"]).optional(),
    limit: z.number().int().min(1).max(30).default(15),
}).strict();

export const listTemplatesTool: SuiteTool<z.infer<typeof LIST_TEMPLATES>> = {
    name: "list_templates", title: "Message templates", tier: "T0", effect: "read", minRole: "viewer",
    description: "List the Message Library: template id, name, type, whether it is the default for its type, how often it was used and the start of its text, newest first. Look here before writing a new template or follow-up: a fitting one may already exist.",
    schema: LIST_TEMPLATES,
    async run(a, ctx) {
        const like = a.query ? `%${a.query.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
        const where = ["workspace_id = ?", ...(like ? ["name LIKE ?"] : []), ...(a.type ? ["type = ?"] : [])];
        const params = [ctx.workspaceId, ...(like ? [like] : []), ...(a.type ? [a.type] : [])];
        const rows = (await dbOf(ctx).query(`SELECT id, name, type, subject, message, is_default, usage_count FROM message_templates WHERE ${where.join(" AND ")} ORDER BY updated_at DESC LIMIT ${a.limit}`, params)) as any[];
        const templates = rows.map((r) => ({ id: String(r.id), name: nameLine(r.name), type: String(r.type ?? ""), is_default: !!r.is_default, used: Number(r.usage_count ?? 0), ...(r.subject ? { subject: clip(r.subject, 120) } : {}), text: clip(r.message ?? "", 240), href: `/templates?template=${r.id}` }));
        return { result: { ok: true, count: templates.length, ...untrusted({ templates }), ...(templates.length === 0 ? { note: "No template matched. That is a complete answer." } : {}) } };
    },
};

const LIST_FOLLOW_UPS = z.object({ campaign_id: campaignId, channel: CHANNEL }).strict();

export const listFollowUpsTool: SuiteTool<z.infer<typeof LIST_FOLLOW_UPS>> = {
    name: "list_follow_ups", title: "Follow-ups", tier: "T0", effect: "read", minRole: "viewer",
    description: "List a campaign's follow-up messages in order, each with its delay, how it is written (a fixed text, or Pluto follow-ups), its goal, the SOP documents it reads and its text (the fallback text for an AI step). Use it before changing one follow-up.",
    schema: LIST_FOLLOW_UPS,
    async run(a, ctx) {
        const row = await loadCampaign(ctx, a.campaign_id);
        const steps = stepsOf(row, a.channel).map((s, i) => viewStep(s, i));
        return {
            result: {
                ok: true, campaign: { id: row.id, name: nameLine(row.name), status: String(row.status ?? ""), href: campaignHref(row.id) }, channel: a.channel, count: steps.length,
                ai_steps: steps.filter((s) => s.mode === "ai_sop").length, steps_missing_a_goal: steps.filter((s) => s.needs_goal).map((s) => s.position), ...untrusted({ follow_ups: steps }),
                ...(steps.length === 0 ? { note: "This campaign has no follow-ups on that channel yet. That is a complete answer." } : {}),
            },
        };
    },
};

const GET_DEFINITION = z.object({ campaign_id: campaignId }).strict();

export const getCampaignDefinitionTool: SuiteTool<z.infer<typeof GET_DEFINITION>> = {
    name: "get_campaign_definition", title: "Campaign definition", tier: "T0", effect: "read", minRole: "viewer",
    description: "Read one campaign's whole definition: status, audience (lead sheet), sender accounts, connection note, InMail, every LinkedIn and email follow-up with how it is written and its goal, the schedule (days, hours, time zone) and the daily cap. Use it before editing a campaign, and to answer what a campaign does.",
    schema: GET_DEFINITION,
    async run(a, ctx) {
        const d = dbOf(ctx);
        const row = await loadCampaign(ctx, a.campaign_id);
        const sheet = row.lead_sheet_id ? ((await d.queryOne(`SELECT id, name, lead_count, source_type, type FROM lead_sheets WHERE id = ? AND workspace_id = ? LIMIT 1`, [row.lead_sheet_id, ctx.workspaceId])) as any) : null;
        const ids: string[] = parse(row.linkedin_account_ids, []) ?? (row.linkedin_account_id ? [row.linkedin_account_id] : []);
        const senders = ids.length ? ((await d.query(`SELECT id, account_name FROM linkedin_accounts WHERE removed_at IS NULL AND (workspace_id = ? AND id IN (${ids.map(() => "?").join(",")}))`, [ctx.workspaceId, ...ids])) as any[]) : [];
        const hours: Record<string, any> | null = parse(row.working_hours, null);
        const days = hours ? Object.entries(hours).filter(([, v]) => v?.active === true) : [];
        const first: any = days[0]?.[1];
        const li = stepsOf(row, "linkedin").map((s, i) => viewStep(s, i));
        const em = stepsOf(row, "email").map((s, i) => viewStep(s, i));
        return {
            result: {
                ok: true,
                campaign: { id: row.id, name: nameLine(row.name), status: String(row.status ?? ""), href: campaignHref(row.id), started: String(row.status) === "active", leads: Number(row.total_leads ?? 0) },
                audience: sheet ? { lead_sheet_id: sheet.id, name: nameLine(sheet.name), leads: Number(sheet.lead_count ?? 0), source_type: String(sheet.source_type ?? sheet.type ?? "") } : null,
                senders: senders.map((s) => ({ id: String(s.id), name: nameLine(s.account_name) })),
                schedule: hours ? { days: days.map(([k]) => k), from: first?.from ?? null, to: first?.to ?? null, timezone: row.schedule_timezone ?? "UTC" } : null,
                daily_limit: row.daily_limit == null ? null : Number(row.daily_limit),
                email_enabled: !!row.enable_email,
                ai_follow_ups: li.filter((s) => s.mode === "ai_sop").length + em.filter((s) => s.mode === "ai_sop").length,
                ...untrusted({ connection_note: clip(row.message_template ?? "", 400) || null, inmail_subject: clip(row.inmail_subject ?? "", 160) || null, linkedin_follow_ups: li, email_follow_ups: em }),
            },
        };
    },
};

const DISCOVER = z.object({}).strict();

export const discoverSetupTool: SuiteTool<z.infer<typeof DISCOVER>> = {
    name: "discover_setup", title: "Workspace checked", tier: "T0", effect: "read", minRole: "viewer",
    description: "ONE call that shows what already exists before you build or set up anything: the campaigns (drafts, running, paused) with their lead sheet and how many follow-ups are written by AI, the lead sheets with their lead counts, the person's connected LinkedIn sender accounts, how many SOP documents the AI follow-ups can read, and how many message templates exist. Call it first when the person asks to set up a campaign, then call ask_choice for whatever is unknown. Never create a lead sheet or campaign that already exists here.",
    schema: DISCOVER,
    async run(_a, ctx) {
        const d = dbOf(ctx);
        const camp = (await d.query(`SELECT id, name, status, total_leads, lead_sheet_id, follow_up_messages FROM campaigns WHERE workspace_id = ? AND status IN ('draft','active','paused') ORDER BY updated_at DESC LIMIT 15`, [ctx.workspaceId])) as any[];
        const sheets = (await d.query(`SELECT id, name, type, source_type, lead_count, import_status FROM lead_sheets WHERE workspace_id = ? ORDER BY updated_at DESC LIMIT 15`, [ctx.workspaceId])) as any[];
        const accounts = (await d.query(`SELECT id, account_name, status FROM linkedin_accounts WHERE removed_at IS NULL AND (workspace_id = ? AND user_id = ?)`, [ctx.workspaceId, ctx.userId])) as any[];
        const sop = await followUpSopDocs(ctx);
        const tpl = (await d.queryOne(`SELECT COUNT(*) AS n FROM message_templates WHERE workspace_id = ?`, [ctx.workspaceId])) as any;
        const sheetName = new Map(sheets.map((s) => [String(s.id), nameLine(s.name)] as const));
        const usedBy = new Map<string, string[]>();
        for (const c of camp) if (c.lead_sheet_id) usedBy.set(String(c.lead_sheet_id), [...(usedBy.get(String(c.lead_sheet_id)) ?? []), nameLine(c.name)]);
        const campaignsOut = camp.map((c) => {
            const steps = parse(c.follow_up_messages, []) as StoredStep[];
            return { id: String(c.id), name: nameLine(c.name), status: String(c.status), leads: Number(c.total_leads ?? 0), lead_sheet: c.lead_sheet_id ? { id: String(c.lead_sheet_id), name: sheetName.get(String(c.lead_sheet_id)) ?? null } : null, follow_ups: Array.isArray(steps) ? steps.length : 0, ai_follow_ups: Array.isArray(steps) ? steps.filter((s) => s?.mode === "ai_sop").length : 0, href: campaignHref(String(c.id)) };
        });
        const sheetsOut = sheets.map((s) => ({ id: String(s.id), name: nameLine(s.name), source_type: String(s.source_type ?? s.type ?? ""), leads: Number(s.lead_count ?? 0), import_status: String(s.import_status ?? "idle"), used_by: usedBy.get(String(s.id)) ?? [], daily_icp: String(s.source_type ?? s.type) === "icp_daily" }));
        const active = accounts.filter((x) => !x.status || x.status === "active");
        const counts = { campaigns: campaignsOut.length, lead_sheets: sheetsOut.length, sender_accounts: active.length, sop_docs: sop.length, templates: Number(tpl?.n ?? 0) };
        const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
        const summary = [plural(counts.campaigns, "campaign"), plural(counts.lead_sheets, "lead sheet"), plural(counts.sender_accounts, "sender account"), plural(counts.sop_docs, "SOP document")].join(", ");
        return {
            result: {
                ok: true, counts, summary_line: `Looked at your workspace: ${summary}`,
                ...untrusted({ campaigns: campaignsOut, lead_sheets: sheetsOut, daily_icp_sheet: sheetsOut.find((s) => s.daily_icp) ? { id: sheetsOut.find((s) => s.daily_icp)!.id, name: sheetsOut.find((s) => s.daily_icp)!.name } : null, sender_accounts: active.map((x) => ({ id: String(x.id), name: nameLine(x.account_name) })), sop_documents_for_follow_ups: sop.map((s) => ({ id: s.id, title: nameLine(s.title) })) }),
                note: "This is everything that exists. Do not create something that is listed here. Next: call ask_choice for what is still unknown (which campaign, which lead sheet, which sender if more than one, how the follow-ups are written).",
            },
        };
    },
};

// ======================================================================================================================================
// ask_choice: one question card, options built by the SERVER from verified records
// ======================================================================================================================================

export { NEW_OPTION, ICP_OPTION, OTHER_OPTION };

const ASK = z.object({
    questions: z.array(z.object({ topic: z.enum(QUESTION_TOPICS).describe("campaign = which campaign to work on; lead_sheet = which lead sheet is the audience; sender = which LinkedIn account sends (only asked when there is more than one); follow_up_mode = fixed texts or Pluto follow-ups"), reason: z.string().trim().max(200).optional().describe("One short plain sentence on why you ask this") }).strict()).min(1).max(4).describe("Only what is unknown or ambiguous. Never ask for something the person already said"),
    hint: z.string().trim().max(80).optional().describe("Words from the person's request (a name or an audience) used to put the likeliest options first"),
    intro: z.string().trim().max(240).optional().describe("One plain sentence shown above the questions"),
}).strict();

const rank = (items: any[], hint: string | undefined, nameKey = "name") => {
    const h = (hint ?? "").toLowerCase().split(/\s+/).filter((w) => w.length >= 3);
    const score = (x: any) => h.filter((w) => String(x[nameKey] ?? "").toLowerCase().includes(w)).length;
    return items.map((x, i) => ({ x, i, s: score(x) })).sort((p, q) => q.s - p.s || p.i - q.i);
};

async function buildQuestion(topic: QuestionTopic, reason: string | undefined, hint: string | undefined, ctx: SuiteCtx): Promise<{ q: any | null; skipped?: string }> {
    const d = dbOf(ctx);
    if (topic === "campaign") {
        const rows = (await d.query(`SELECT id, name, status, total_leads, lead_sheet_id, follow_up_messages FROM campaigns WHERE workspace_id = ? AND status IN ('draft','paused','active') ORDER BY updated_at DESC LIMIT 20`, [ctx.workspaceId])) as any[];
        const order: Record<string, number> = { draft: 0, paused: 1, active: 2 };
        const ranked = rank(rows, hint).sort((p, q) => q.s - p.s || (order[String(p.x.status)] ?? 3) - (order[String(q.x.status)] ?? 3) || p.i - q.i).slice(0, 4);
        const sheetIds = ranked.map((r) => r.x.lead_sheet_id).filter(Boolean).map(String);
        const sheets = sheetIds.length ? ((await d.query(`SELECT id, name FROM lead_sheets WHERE workspace_id = ? AND id IN (${sheetIds.map(() => "?").join(",")})`, [ctx.workspaceId, ...sheetIds])) as any[]) : [];
        const matches = ranked.filter((r) => r.s > 0);
        const only = ranked.length === 1 ? ranked[0] : matches.length === 1 ? matches[0] : null;
        const options: any[] = ranked.map((r) => {
            const sheet = sheets.find((s) => String(s.id) === String(r.x.lead_sheet_id));
            const steps = parse(r.x.follow_up_messages, []) as StoredStep[];
            const ai = Array.isArray(steps) ? steps.filter((s) => s?.mode === "ai_sop").length : 0;
            return {
                id: String(r.x.id), label: nameLine(r.x.name) || "Untitled", detail: `${String(r.x.status).replace(/^./, (c) => c.toUpperCase())}, ${Number(r.x.total_leads ?? 0)} leads${sheet ? `, audience: ${nameLine(sheet.name)}` : ", no lead sheet yet"}`,
                meta: ai ? [`${ai} follow-up${ai === 1 ? "" : "s"} written by AI`] : undefined, kind: "existing" as const, recommended: only === r,
            };
        });
        options.push({ id: NEW_OPTION, label: "Create a new campaign", detail: "A new draft. Nothing is sent until you press Start.", meta: undefined, kind: "new" as any, recommended: ranked.length === 0 });
        return { q: { topic, prompt: "Which campaign?", ...(reason ? { reason } : {}), options } };
    }
    if (topic === "lead_sheet") {
        const rows = (await d.query(`SELECT id, name, type, source_type, lead_count, import_status FROM lead_sheets WHERE workspace_id = ? ORDER BY updated_at DESC LIMIT 20`, [ctx.workspaceId])) as any[];
        const ids = rows.map((r) => String(r.id));
        const used = ids.length ? ((await d.query(`SELECT name, lead_sheet_id FROM campaigns WHERE workspace_id = ? AND lead_sheet_id IN (${ids.map(() => "?").join(",")})`, [ctx.workspaceId, ...ids])) as any[]) : [];
        const ranked = rank(rows, hint)
            .sort((p, q) => q.s - p.s || Number(String(q.x.source_type) === "icp_daily") - Number(String(p.x.source_type) === "icp_daily") || p.i - q.i).slice(0, 4);
        const matches = ranked.filter((r) => r.s > 0);
        const only = ranked.length === 1 ? ranked[0] : matches.length === 1 ? matches[0] : null;
        const options: any[] = ranked.map((r) => {
            const by = used.filter((u) => String(u.lead_sheet_id) === String(r.x.id)).map((u) => nameLine(u.name));
            const daily = String(r.x.source_type ?? r.x.type) === "icp_daily";
            return {
                id: String(r.x.id), label: nameLine(r.x.name) || "Untitled", detail: `${Number(r.x.lead_count ?? 0)} leads${daily ? ", finds new people every day" : ""}${by.length ? `. Already used by ${by[0]}${by.length > 1 ? ` and ${by.length - 1} more` : ""}` : ""}`,
                meta: daily ? ["Daily ICP leads"] : undefined, kind: "existing" as const, recommended: only === r,
            };
        });
        // "from my ICP" is the Daily ICP leads sheet; without that feature there is no ICP sheet to build (Pluto makes no keyword search sheets)
        if (dailyLeadsEnabled())
            options.push({ id: ICP_OPTION, label: "Daily ICP leads from my ICP", detail: "Finds new decision makers every day at companies hiring for what you sell. It starts only after you confirm it.", meta: ["Daily ICP leads"], kind: "new" as any, recommended: ranked.length === 0 });
        if (options.length === 0) return { q: null, skipped: "There is no lead list yet and no ICP list can be built here. Ask the person, in one short question, for a LinkedIn post link, a search link, or whether to sync their connections, incoming invitations or sent requests." };
        return { q: { topic, prompt: "Which lead sheet should it contact?", ...(reason ? { reason } : {}), options } };
    }
    if (topic === "sender") {
        const rows = ((await d.query(`SELECT id, account_name, is_premium, status FROM linkedin_accounts WHERE removed_at IS NULL AND (workspace_id = ? AND user_id = ?)`, [ctx.workspaceId, ctx.userId])) as any[]).filter((x) => !x.status || x.status === "active");
        if (rows.length === 0) return { q: null, skipped: "No LinkedIn account is connected for this person. Say so: a person connects one in Settings; you cannot." };
        if (rows.length === 1) return { q: null, skipped: `Only one sender account (${nameLine(rows[0].account_name)}), so it is used. Say its name.` };
        return { q: { topic, prompt: "Which LinkedIn account should send it?", ...(reason ? { reason } : {}), options: rows.slice(0, 6).map((r, i) => ({ id: String(r.id), label: nameLine(r.account_name) || "Account", detail: r.is_premium ? "Premium account" : "Standard account", kind: "existing" as const, recommended: i === 0 && false })) } };
    }
    const sop = await followUpSopDocs(ctx);
    return {
        q: {
            topic, prompt: "How should the follow-ups be written?", ...(reason ? { reason } : {}),
            options: [
                { id: "template", label: "Write it myself", detail: "One text per follow-up, the same for every lead (their name and company filled in).", kind: "existing" as const, recommended: sop.length === 0 },
                { id: "ai_sop", label: "Written by AI from my SOP (Pluto follow-ups)", detail: sop.length ? `A different message for each lead, from ${sop.length} SOP document${sop.length === 1 ? "" : "s"}. Each follow-up gets its own goal.` : "A different message for each lead. You have no SOP document for follow-ups yet, so I would help you add one first.", kind: "existing" as const, recommended: sop.length > 0 },
            ],
        },
    };
}

export const askChoiceTool: SuiteTool<z.infer<typeof ASK>> = {
    name: "ask_choice", title: "Question", tier: "T0", effect: "read", minRole: "viewer",
    description: "Ask the person ONE question card before you create or change anything, when it is unknown or ambiguous which campaign, which lead sheet, which sender account (only when they have more than one) or how the follow-ups are written (fixed text or Pluto follow-ups). You give only the topics: the options are built from the person's real records, so you never write options. The card has a Something else box. After this call STOP: the card is shown and the answer arrives as the person's next message starting with 'My answers:' with record ids you can use. Never ask what the person already said; never call it twice in a row.",
    schema: ASK,
    async run(a, ctx) {
        const built: any[] = [];
        const skipped: Record<string, string> = {};
        const seen = new Set<string>();
        for (const q of a.questions) {
            if (seen.has(q.topic)) continue;
            seen.add(q.topic);
            const r = await buildQuestion(q.topic, q.reason, a.hint, ctx);
            if (r.q) built.push(r.q);
            else if (r.skipped) skipped[q.topic] = r.skipped;
        }
        if (built.length === 0) return { result: { ok: true, awaiting_answer: false, skipped, note: "Nothing needs asking. Carry on with what you know, and say which sender is used." } };
        const questionId = randomUUID();
        const ui = questionBlock({ id: questionId, title: "Before I set this up", intro: a.intro, questions: built });
        if (!ui) return { result: { ok: false, error: "The question could not be drawn. Ask it in plain words instead." } };
        return {
            result: { ok: true, awaiting_answer: true, question_id: questionId, asked: built.map((q) => q.topic), skipped, note: "The question card is shown. STOP now: write at most one short sentence and wait. The answer arrives as the person's next message ('My answers:' with ids). Do not create anything before then." },
            ui,
        };
    },
};

// ======================================================================================================================================
// Editing one follow-up (or the audience, or the hours) of an existing campaign
// ======================================================================================================================================

const ALWAYS_CONFIRM_WRITING = "Changing how a follow-up is written changes what your leads receive, so it needs your confirmation.";

type Snap = Record<string, unknown>;
const SNAP_KEYS = ["followUpMessages", "emailFollowUpMessages", "flowSettings", "leadSheetId", "totalLeads", "sourceType", "leadSheetType", "workingHours", "scheduleTimezone", "dailyLimit"] as const;
type SnapKey = (typeof SNAP_KEYS)[number];

export function flowSnap(row: any, keys: readonly SnapKey[]): Snap {
    const all: Record<SnapKey, unknown> = {
        followUpMessages: parse(row.follow_up_messages, []), emailFollowUpMessages: parse(row.email_follow_up_messages, []), flowSettings: parse(row.flow_settings, null),
        leadSheetId: row.lead_sheet_id ?? null, totalLeads: Number(row.total_leads ?? 0), sourceType: row.source_type ?? null, leadSheetType: row.lead_sheet_type ?? null,
        workingHours: parse(row.working_hours, null), scheduleTimezone: row.schedule_timezone ?? null, dailyLimit: row.daily_limit == null ? null : Number(row.daily_limit),
    };
    return Object.fromEntries(keys.map((k) => [k, all[k]]));
}

/** The campaigns.updateCampaign payload that puts back the values in `before` (what Undo sends). */
function restorePayload(before: Snap): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(before)) {
        if (k === "followUpMessages" || k === "emailFollowUpMessages") out[k] = Array.isArray(v) ? v : [];
        else if (k === "flowSettings") out[k] = v == null ? null : JSON.stringify(v);
        else out[k] = v;
    }
    return out;
}

const changedSince = () => new ToolRefused("That changed after Pluto's edit, so it was not undone. Change it by hand if you want it back.", "changed_since");

export const FLOW_UNDO_HANDLERS: Record<string, (ctx: SuiteCtx, plan: Record<string, any>) => Promise<void>> = {
    async campaign_fields_restore(ctx, p) {
        const row = await loadCampaign(ctx, p.campaign_id);
        const now = flowSnap(row, Object.keys(p.expect ?? {}) as SnapKey[]);
        for (const [k, v] of Object.entries(p.expect ?? {})) if (!same(now[k], v)) throw changedSince();
        await campaigns.updateCampaign(ctx.workspaceId, p.campaign_id, restorePayload(p.before ?? {}));
    },
};

const statusProblem = (row: any, touchesAudience = false) => {
    const status = String(row.status ?? "draft");
    if (!["draft", "paused", "active"].includes(status)) return new ToolRefused(`This campaign is ${status}. Only draft, paused and running campaigns can be edited here.`, "not_editable");
    if (status === "active" && touchesAudience) return new ToolRefused("The audience of a running campaign cannot be changed. Pause it on the campaign page first.", "running");
    return null;
};

/** The confirmation rule shared by the edits that do not change how a message is written: running campaigns and campaigns Pluto did not create ask first. */
async function editConfirm(ctx: SuiteCtx, id: string, touchesContent: boolean): Promise<string | null> {
    const row = await loadCampaign(ctx, id);
    if (String(row.status) === "active" && touchesContent) return "This campaign is running, so a change to its messages always needs your confirmation.";
    return askFirstReason(ctx, "campaigns", { type: "campaign", id });
}

type Edit = { row: any; keys: SnapKey[]; patch: Record<string, unknown>; details: { label: string; value: string }[]; summary: string };

async function applyEdit(ctx: SuiteCtx, e: Edit, opts: { touchesContent: boolean }): Promise<SuiteRun> {
    const row = await loadCampaign(ctx, e.row.id);
    if (String(row.status) === "active" && opts.touchesContent && !ctx.confirmed) throw new ToolRefused("A running campaign's messages can only be changed from a Confirm card.", "needs_confirm");
    if (String(row.status) === "active" && opts.touchesContent && ctx.fromPlan) throw new ToolRefused("A running campaign's messages can only be changed from a Confirm card, not from a plan step.", "needs_confirm");
    const before = flowSnap(row, e.keys);
    await campaigns.updateCampaign(ctx.workspaceId, row.id, e.patch);
    const fresh = await loadCampaign(ctx, row.id);
    const after = flowSnap(fresh, e.keys);
    const changed = e.keys.filter((k) => !same(before[k], after[k]));
    if (changed.length === 0) return { result: { ok: true, no_change: true, note: "The campaign already matched." } };
    return {
        result: { ok: true, campaign_id: row.id, status: String(fresh.status), changed, href: campaignHref(row.id) },
        action: {
            summary: e.summary, entity: { type: "campaign", id: row.id, label: String(fresh.name) }, openUrl: campaignHref(row.id),
            undo: { type: "campaign_fields_restore", campaign_id: row.id, before: Object.fromEntries(changed.map((k) => [k, before[k]])), expect: Object.fromEntries(changed.map((k) => [k, after[k]])) },
            details: e.details,
        },
    };
}

type FollowUpArgs = { campaign_id: string; channel: FollowUpChannel; position: number };

/** Builds one edit of ONE follow-up: loads the campaign, applies `mutate` to the stored list, validates with the screens' validator. Throws ToolRefused with a message the model can act on. */
async function followUpEdit<A extends FollowUpArgs>(ctx: SuiteCtx, a: A, mutate: (list: StoredStep[], row: any) => Promise<StoredStep[]> | StoredStep[], summary: (row: any) => string, check?: (after: StoredStep[], index: number) => Promise<string[]>): Promise<Edit> {
    const row = await loadCampaign(ctx, a.campaign_id);
    const problem = statusProblem(row);
    if (problem) throw problem;
    const before = stepsOf(row, a.channel);
    let after: StoredStep[];
    try {
        after = await mutate(before, row);
    } catch (err) {
        if (err instanceof StepProblem) throw new ToolRefused(err.message, err.code);
        throw err;
    }
    const patch: Record<string, unknown> = a.channel === "email" ? { emailFollowUpMessages: after } : { followUpMessages: after, flowSettings: JSON.stringify(flowSteps(after, parse(row.flow_settings, []) ?? [])) };
    assertCampaignPayload(patch);
    const index = Math.min(a.position, after.length) - 1;
    const warnings = check ? await check(after, index) : [];
    const keys: SnapKey[] = a.channel === "email" ? ["emailFollowUpMessages"] : ["followUpMessages", "flowSettings"];
    const step = after[index];
    const details = [
        { label: "Campaign", value: nameLine(row.name) },
        { label: `${a.channel === "email" ? "Email follow-up" : "Follow-up"} ${a.position}`, value: `${describeDelay(Number(step?.delay ?? 0), Number(step?.delay_hours ?? 0), index === 0)}` },
        ...aiStepLines([step ?? {}]).map((l) => ({ label: "How it is written", value: l.value })),
        ...(step && step.mode !== "ai_sop" ? [{ label: "How it is written", value: "Fixed text, the same for every lead" }] : []),
        { label: step?.mode === "ai_sop" ? "Fallback text" : "Text", value: clip(String(step?.message ?? ""), 240) },
        ...(String(row.status) === "active" ? [{ label: "Heads up", value: "This campaign is running. New messages apply to leads that have not received that step yet." }] : []),
        ...warnings.map((w) => ({ label: "Check", value: w })),
    ];
    return { row, keys, patch, details, summary: summary(row) };
}

async function sopChecksFor(ctx: SuiteCtx, ids: string[] | undefined, requireAny: boolean): Promise<string[]> {
    const sop = await checkSopSelection(ctx, ids);
    if (sop.unknown.length) throw new ToolRefused("A chosen SOP document is not marked for the follow-ups job. Use list_follow_up_sops for the documents that can be used.", "unknown_sop_doc");
    if (requireAny && sop.all.length === 0) throw new ToolRefused(NO_SOP_MESSAGE, "no_sop");
    return sop.selected.length ? [`The AI will read: ${sop.selected.map((d) => nameLine(d.title)).join(", ")}`] : [];
}

// ---------------------------------------------------------------------------------------------------- AI mode with a goal

const SET_AI = z.object({
    campaign_id: campaignId, channel: CHANNEL, position: POSITION, goal: GOAL,
    sop_doc_ids: z.array(plainId).max(SOP_DOC_IDS_MAX).optional().describe("Narrow the SOP to these document ids from list_follow_up_sops. Leave out to use every document marked for follow-ups"),
    fallback_message: z.string().max(8000).optional().describe("Your own text for this step, sent as it is when the AI cannot write a safe message. Required when the step has no text yet (a new step)"),
    fallback_subject: z.string().max(200).optional().describe("Email only: the subject of the fallback"),
    review_before_send: z.boolean().optional().describe("true = each written message waits in Follow-ups to review instead of being sent"),
    delay_days: z.number().int().min(0).max(FOLLOW_UP_MAX_DELAY_DAYS).optional().describe("Days after the previous step. Required when adding a new step (position one past the last)"),
    delay_hours: z.number().int().min(0).max(23).optional(),
}).strict();

export const setFollowUpAiModeTool: SuiteTool<z.infer<typeof SET_AI>> = {
    name: "use_ai_for_follow_up", title: "Follow-up set to AI", tier: "T1", effect: "internal_write", minRole: "member", domain: "campaigns", confirmLabel: "Use AI for this follow-up",
    description: "Set ONE follow-up of a campaign (LinkedIn or email) to 'Pluto follow-ups': the AI writes a different message for each lead by following the SOP documents marked for follow-ups. A GOAL IS MANDATORY and must be specific to this step (step 1 differs from step 3), derived from the campaign purpose and the SOP: always write one, the person can edit it on the card. The step keeps its own text as the fallback. Use position one past the last follow-up to add a new AI step (then delay_days and fallback_message are required). It waits for the person's Confirm card and never starts or sends anything. If no SOP document exists it refuses with no_sop: tell the person plainly and offer to save an SOP.",
    schema: SET_AI,
    pendingTitle: "Use AI for a follow-up: waiting for you",
    confirm: () => ALWAYS_CONFIRM_WRITING,
    async preflight(a, ctx) {
        const e = await edit(a, ctx);
        return { summary: e.summary, entity: { type: "campaign", id: e.row.id, label: String(e.row.name) }, openUrl: campaignHref(e.row.id), details: e.details };
    },
    async run(a, ctx) {
        return applyEdit(ctx, await edit(a, ctx), { touchesContent: true });
    },
};
async function edit(a: z.infer<typeof SET_AI>, ctx: SuiteCtx): Promise<Edit> {
    let notes: string[] = [];
    const e = await followUpEdit(ctx, a, async (list) => {
        notes = await sopChecksFor(ctx, a.sop_doc_ids, true);
        const next = withAiMode(list, a.position, a, a.channel);
        const idx = indexOfPosition(next, a.position, false);
        const step = next[idx]!;
        // the fallback is a normal template: it passes the same checks as the Message Library
        templateGate(`Follow-up ${a.position} fallback`, String(step.message ?? ""), a.channel === "email" ? "email" : "follow_up", { subject: step.subject ?? null });
        return next;
    }, (row) => `Set follow-up ${a.position} of "${clip(row.name, 50)}" to a Pluto follow-up`);
    e.details.push(...notes.map((v) => ({ label: "SOP", value: v })));
    return e;
}

// ---------------------------------------------------------------------------------------------------- goal only

const SET_GOAL = z.object({ campaign_id: campaignId, channel: CHANNEL, position: POSITION, goal: GOAL }).strict();

export const setFollowUpGoalTool: SuiteTool<z.infer<typeof SET_GOAL>> = {
    name: "edit_follow_up_goal", title: "Follow-up goal set", tier: "T1", effect: "internal_write", minRole: "member", domain: "campaigns", confirmLabel: "Save the goal",
    description: "Change only the GOAL of a follow-up that is already 'Pluto follow-ups' (a goal is mandatory and cannot be empty). A fixed-text follow-up has no goal: switch it with use_ai_for_follow_up first. It waits for the person's Confirm card.",
    schema: SET_GOAL,
    pendingTitle: "Change a follow-up goal: waiting for you",
    confirm: () => ALWAYS_CONFIRM_WRITING,
    async preflight(a, ctx) {
        const e = await goalEdit(a, ctx);
        return { summary: e.summary, entity: { type: "campaign", id: e.row.id, label: String(e.row.name) }, openUrl: campaignHref(e.row.id), details: e.details };
    },
    async run(a, ctx) {
        return applyEdit(ctx, await goalEdit(a, ctx), { touchesContent: true });
    },
};
const goalEdit = (a: z.infer<typeof SET_GOAL>, ctx: SuiteCtx) => followUpEdit(ctx, a, (list) => withGoal(list, a.position, a.goal), (row) => `Change the goal of follow-up ${a.position} of "${clip(row.name, 50)}"`);

// ---------------------------------------------------------------------------------------------------- back to a fixed text

const SET_FIXED = z.object({
    campaign_id: campaignId, channel: CHANNEL, position: POSITION,
    message: z.string().max(8000).optional().describe("The fixed text every lead should get. Leave out to keep the step's current text (its fallback)"),
}).strict();

export const useFixedFollowUpTool: SuiteTool<z.infer<typeof SET_FIXED>> = {
    name: "use_fixed_follow_up", title: "Follow-up set to fixed text", tier: "T1", effect: "internal_write", minRole: "member", domain: "campaigns", confirmLabel: "Use a fixed text",
    description: "Switch ONE follow-up that is 'Pluto follow-ups' back to a fixed text that every lead gets. Its goal is dropped. It waits for the person's Confirm card.",
    schema: SET_FIXED,
    pendingTitle: "Use a fixed text for a follow-up: waiting for you",
    confirm: () => ALWAYS_CONFIRM_WRITING,
    async preflight(a, ctx) {
        const e = await fixedEdit(a, ctx);
        return { summary: e.summary, entity: { type: "campaign", id: e.row.id, label: String(e.row.name) }, openUrl: campaignHref(e.row.id), details: e.details };
    },
    async run(a, ctx) {
        return applyEdit(ctx, await fixedEdit(a, ctx), { touchesContent: true });
    },
};
const fixedEdit = (a: z.infer<typeof SET_FIXED>, ctx: SuiteCtx) => followUpEdit(ctx, a, (list) => {
    const next = withFixedText(list, a.position, a.message);
    templateGate(`Follow-up ${a.position}`, String(next[a.position - 1]!.message ?? ""), a.channel === "email" ? "email" : "follow_up", { subject: next[a.position - 1]!.subject ?? null });
    return next;
}, (row) => `Set follow-up ${a.position} of "${clip(row.name, 50)}" to a fixed text`);

// ---------------------------------------------------------------------------------------------------- one fixed follow-up (text and timing)

const SET_MESSAGE = z.object({
    campaign_id: campaignId, channel: CHANNEL, position: POSITION,
    message: z.string().min(1).max(8000).describe("The follow-up text. Variables like {{first_name}} are checked like in the Message Library. On a step written by AI this is the fallback text"),
    subject: z.string().max(200).optional().describe("Email only: the subject"),
    delay_days: z.number().int().min(0).max(FOLLOW_UP_MAX_DELAY_DAYS).optional().describe("Days after the previous step. Required when adding a new follow-up (position one past the last)"),
    delay_hours: z.number().int().min(0).max(23).optional(),
}).strict();

export const setFollowUpMessageTool: SuiteTool<z.infer<typeof SET_MESSAGE>> = {
    name: "edit_follow_up_text", title: "Follow-up saved", tier: "T1", effect: "internal_write", minRole: "member", domain: "campaigns", confirmLabel: "Save this follow-up",
    description: "Replace the text (and optionally the timing) of ONE follow-up of a campaign, or add a new one at the end (position one past the last, then delay_days is required). The other follow-ups are untouched, unlike update_campaign which replaces all of them. The text passes the same checks as the Message Library. A running campaign always shows a Confirm card.",
    schema: SET_MESSAGE,
    pendingTitle: "Change a follow-up: waiting for you",
    confirm: (a, ctx) => editConfirm(ctx, a.campaign_id, true),
    async preflight(a, ctx) {
        const e = await messageEdit(a, ctx);
        return { summary: e.summary, entity: { type: "campaign", id: e.row.id, label: String(e.row.name) }, openUrl: campaignHref(e.row.id), details: e.details };
    },
    async run(a, ctx) {
        return applyEdit(ctx, await messageEdit(a, ctx), { touchesContent: true });
    },
};
const messageEdit = (a: z.infer<typeof SET_MESSAGE>, ctx: SuiteCtx) => followUpEdit(ctx, a, (list) => {
    const index = indexOfPosition(list, a.position, true);
    const existing = list[index];
    if (!existing && a.delay_days === undefined) throw new StepProblem("A new follow-up needs delay_days (how many days after the previous step).", "delay_required");
    templateGate(`Follow-up ${a.position}`, a.message, a.channel === "email" ? "email" : "follow_up", { subject: a.subject ?? existing?.subject ?? null });
    const step: StoredStep = { ...(existing ?? { delay: a.delay_days ?? 0, delay_hours: a.delay_hours ?? 0 }), message: a.message };
    if (a.delay_days !== undefined) step.delay = a.delay_days;
    if (a.delay_hours !== undefined) step.delay_hours = a.delay_hours;
    if (a.channel === "email" && a.subject !== undefined) step.subject = a.subject;
    const next = list.map((s) => ({ ...s }));
    next[index] = step;
    return next;
}, (row) => `Save follow-up ${a.position} of "${clip(row.name, 50)}"`);

const SET_DELAY = z.object({
    campaign_id: campaignId, channel: CHANNEL, position: POSITION,
    delay_days: z.number().int().min(0).max(FOLLOW_UP_MAX_DELAY_DAYS).describe("Days after the previous step (after they connect, for the first)"),
    delay_hours: z.number().int().min(0).max(23).optional(),
}).strict();

export const setFollowUpDelayTool: SuiteTool<z.infer<typeof SET_DELAY>> = {
    name: "edit_follow_up_timing", title: "Follow-up timing saved", tier: "T1", effect: "internal_write", minRole: "member", domain: "campaigns", confirmLabel: "Save the timing",
    description: "Change only WHEN one follow-up is sent: the days (0 to 365) and hours (0 to 23) after the previous step. It does not touch the text, the mode or the other follow-ups, and it changes no limit or working hour.",
    schema: SET_DELAY,
    pendingTitle: "Change follow-up timing: waiting for you",
    confirm: (a, ctx) => editConfirm(ctx, a.campaign_id, false),
    async preflight(a, ctx) {
        const e = await delayEdit(a, ctx);
        return { summary: e.summary, entity: { type: "campaign", id: e.row.id, label: String(e.row.name) }, openUrl: campaignHref(e.row.id), details: e.details };
    },
    async run(a, ctx) {
        return applyEdit(ctx, await delayEdit(a, ctx), { touchesContent: false });
    },
};
const delayEdit = (a: z.infer<typeof SET_DELAY>, ctx: SuiteCtx) => followUpEdit(ctx, a, (list) => {
    const index = indexOfPosition(list, a.position, false);
    const next = list.map((s) => ({ ...s }));
    next[index] = { ...next[index], delay: a.delay_days, delay_hours: a.delay_hours ?? 0 };
    return next;
}, (row) => `Change the timing of follow-up ${a.position} of "${clip(row.name, 50)}"`);

// ======================================================================================================================================
// Audience and schedule
// ======================================================================================================================================

const ATTACH = z.object({ campaign_id: campaignId, lead_sheet_id: plainId.describe("A lead sheet id from list_lead_sheets or discover_setup") }).strict();

async function attachEdit(a: z.infer<typeof ATTACH>, ctx: SuiteCtx): Promise<Edit> {
    const row = await loadCampaign(ctx, a.campaign_id);
    const problem = statusProblem(row, true);
    if (problem) throw problem;
    const ids: string[] = parse(row.linkedin_account_ids, []) ?? [];
    const { sheet } = await audienceAndSenders(ctx, a.lead_sheet_id, ids.length ? ids : row.linkedin_account_id ? [row.linkedin_account_id] : []);
    if (!sheet) throw new ToolNotFound("Lead sheet");
    const type = String(sheet.source_type ?? sheet.type ?? "") || null;
    const others = (await dbOf(ctx).query(`SELECT name FROM campaigns WHERE workspace_id = ? AND lead_sheet_id = ? AND id <> ? LIMIT 3`, [ctx.workspaceId, sheet.id, row.id])) as any[];
    const patch = { leadSheetId: sheet.id, totalLeads: Number(sheet.lead_count ?? 0), sourceType: type, leadSheetType: type };
    assertCampaignPayload(patch);
    return {
        row, keys: ["leadSheetId", "totalLeads", "sourceType", "leadSheetType"], patch, summary: `Use the lead sheet "${clip(sheet.name, 50)}" for "${clip(row.name, 50)}"`,
        details: [
            { label: "Campaign", value: nameLine(row.name) }, { label: "Lead sheet", value: `${nameLine(sheet.name)} (${Number(sheet.lead_count ?? 0)} leads)` },
            ...(others.length ? [{ label: "Check", value: `This lead sheet is already used by ${others.map((o) => nameLine(o.name)).join(", ")}. Two campaigns on one sheet can contact the same people.` }] : []),
        ],
    };
}

export const attachLeadSheetTool: SuiteTool<z.infer<typeof ATTACH>> = {
    name: "attach_lead_sheet", title: "Lead sheet attached", tier: "T1", effect: "internal_write", minRole: "member", domain: "campaigns", confirmLabel: "Use this lead sheet",
    description: "Make a lead sheet the audience of a campaign that is a draft or paused (a running campaign's audience cannot be changed). It imports nothing and sends nothing; the sheet and the sender rules are the same as the New Campaign screen. Use list_lead_sheets or discover_setup first and never create a sheet that already exists.",
    schema: ATTACH,
    pendingTitle: "Attach a lead sheet: waiting for you",
    confirm: (a, ctx) => editConfirm(ctx, a.campaign_id, false),
    async preflight(a, ctx) {
        const e = await attachEdit(a, ctx);
        return { summary: e.summary, entity: { type: "campaign", id: e.row.id, label: String(e.row.name) }, openUrl: campaignHref(e.row.id), details: e.details };
    },
    async run(a, ctx) {
        return applyEdit(ctx, await attachEdit(a, ctx), { touchesContent: false });
    },
};

const DETACH = z.object({ campaign_id: campaignId }).strict();

async function detachEdit(a: z.infer<typeof DETACH>, ctx: SuiteCtx): Promise<Edit> {
    const row = await loadCampaign(ctx, a.campaign_id);
    const problem = statusProblem(row, true);
    if (problem) throw problem;
    if (!row.lead_sheet_id) throw new ToolRefused("This campaign has no lead sheet attached.", "no_change");
    const leads = (await dbOf(ctx).queryOne(`SELECT COUNT(*) AS n FROM leads WHERE workspace_id = ? AND campaign_id = ?`, [ctx.workspaceId, row.id])) as any;
    if (Number(leads?.n ?? 0) > 0) throw new ToolRefused(`This campaign already has ${Number(leads.n)} leads, so its lead sheet cannot be detached without leaving them behind. Change the audience on the campaign page.`, "has_leads");
    const patch = { leadSheetId: null, totalLeads: 0, sourceType: null, leadSheetType: null };
    return { row, keys: ["leadSheetId", "totalLeads", "sourceType", "leadSheetType"], patch, summary: `Detach the lead sheet from "${clip(row.name, 50)}"`, details: [{ label: "Campaign", value: nameLine(row.name) }, { label: "Result", value: "The campaign has no audience until a lead sheet is attached." }] };
}

export const detachLeadSheetTool: SuiteTool<z.infer<typeof DETACH>> = {
    name: "detach_lead_sheet", title: "Lead sheet detached", tier: "T1", effect: "internal_write", minRole: "member", domain: "campaigns", confirmLabel: "Detach it",
    description: "Take the lead sheet off a draft or paused campaign that has no leads yet. The sheet and its leads are not deleted. Refused when the campaign already has leads or is running.",
    schema: DETACH,
    pendingTitle: "Detach a lead sheet: waiting for you",
    confirm: (a, ctx) => editConfirm(ctx, a.campaign_id, false),
    async preflight(a, ctx) {
        const e = await detachEdit(a, ctx);
        return { summary: e.summary, entity: { type: "campaign", id: e.row.id, label: String(e.row.name) }, openUrl: campaignHref(e.row.id), details: e.details };
    },
    async run(a, ctx) {
        return applyEdit(ctx, await detachEdit(a, ctx), { touchesContent: false });
    },
};

const HOURS = z.object({
    campaign_id: campaignId, schedule: SCHEDULE,
    daily_limit: z.number().nullable().optional().describe(`The campaign's own cap on sends per day: ${LIMITS["campaign.daily_limit"].min} to ${LIMITS["campaign.daily_limit"].max}; null removes the campaign cap. It can never raise the sender's LinkedIn limits`),
}).strict();

async function hoursEdit(a: z.infer<typeof HOURS>, ctx: SuiteCtx): Promise<Edit> {
    const row = await loadCampaign(ctx, a.campaign_id);
    const problem = statusProblem(row);
    if (problem) throw problem;
    const patch: Record<string, unknown> = { workingHours: fullHours(a.schedule), scheduleTimezone: a.schedule.timezone };
    if (a.daily_limit !== undefined) patch.dailyLimit = a.daily_limit;
    assertCampaignPayload(patch);
    const keys: SnapKey[] = ["workingHours", "scheduleTimezone", ...(a.daily_limit !== undefined ? (["dailyLimit"] as SnapKey[]) : [])];
    return {
        row, keys, patch, summary: `Change the sending hours of "${clip(row.name, 50)}"`,
        details: [
            { label: "Campaign", value: nameLine(row.name) }, { label: "Sends on", value: `${a.schedule.days.join(", ")} from ${a.schedule.from} to ${a.schedule.to} (${a.schedule.timezone})` },
            ...(a.daily_limit !== undefined ? [{ label: "Campaign cap", value: a.daily_limit === null ? "no campaign cap" : `${a.daily_limit} sends a day` }] : []),
            { label: "Limit", value: "The sender accounts' weekly and daily LinkedIn limits still apply. Nothing here raises them." },
        ],
    };
}

export const setCampaignHoursTool: SuiteTool<z.infer<typeof HOURS>> = {
    name: "edit_campaign_hours", title: "Sending hours saved", tier: "T1", effect: "internal_write", minRole: "member", domain: "campaigns", confirmLabel: "Save the hours",
    description: "Change the days, hours and time zone a campaign may send in, and optionally the campaign's own daily cap, using the same validators as the Schedule tab. It can only stay inside the allowed ranges: it never raises a limit and never starts or pauses the campaign.",
    schema: HOURS,
    pendingTitle: "Change sending hours: waiting for you",
    confirm: (a, ctx) => editConfirm(ctx, a.campaign_id, false),
    async preflight(a, ctx) {
        const e = await hoursEdit(a, ctx);
        return { summary: e.summary, entity: { type: "campaign", id: e.row.id, label: String(e.row.name) }, openUrl: campaignHref(e.row.id), details: e.details };
    },
    async run(a, ctx) {
        return applyEdit(ctx, await hoursEdit(a, ctx), { touchesContent: false });
    },
};

// ---------------------------------------------------------------------------------------------------- duplicate as a draft

const DUPLICATE = z.object({
    campaign_id: campaignId,
    name: z.string().trim().min(1).max(CAMPAIGN_NAME_MAX).optional().describe("Name of the copy. Default: Copy of <name>"),
    keep_audience: z.boolean().default(false).describe("false (the default): the copy has no lead sheet, so it cannot contact the same people twice. true: it uses the same lead sheet"),
}).strict();

async function duplicateInputs(a: z.infer<typeof DUPLICATE>, ctx: SuiteCtx) {
    const row = await loadCampaign(ctx, a.campaign_id);
    const name = a.name ?? clip(`Copy of ${String(row.name ?? "campaign")}`, CAMPAIGN_NAME_MAX);
    const ids: string[] = parse(row.linkedin_account_ids, []) ?? (row.linkedin_account_id ? [row.linkedin_account_id] : []);
    let mine: Awaited<ReturnType<typeof ownedAccounts>> = [];
    try {
        mine = ids.length ? await ownedAccounts(ctx, ids) : [];
    } catch (err) {
        if (!(err instanceof ToolNotFound)) throw err;
    }
    if (mine.length === 0) throw new ToolRefused("None of the original campaign's sender accounts are this person's own, so the copy has no sender. Create the campaign with create_campaign_draft and a sender from get_setup instead.", "no_sender");
    const sheet = a.keep_audience && row.lead_sheet_id ? await audienceAndSenders(ctx, String(row.lead_sheet_id), mine.map((m) => m.id)).then((r) => r.sheet) : null;
    const follow = stepsOf(row, "linkedin").map((s, i) => ({ ...s, id: `fu-${i}` }));
    const emailFollow = stepsOf(row, "email");
    const hours = parse(row.working_hours, null);
    assertCampaignPayload({ name, dailyLimit: row.daily_limit == null ? undefined : Number(row.daily_limit), followUpMessages: follow, ...(hours ? { workingHours: hours } : {}) }, { creating: true });
    return { row, name, mine, sheet, follow, emailFollow, hours };
}

export const duplicateCampaignTool: SuiteTool<z.infer<typeof DUPLICATE>> = {
    name: "duplicate_campaign", title: "Campaign copied", tier: "T1", effect: "draft", minRole: "member", domain: "campaigns", confirmLabel: "Make the copy",
    description: "Copy a campaign's definition (connection note, every follow-up including AI-written ones with their goals, schedule, daily cap, sender) into a NEW DRAFT. By default the copy has no lead sheet so it cannot contact the same people twice. It never starts anything: a person reviews it and presses Start.",
    schema: DUPLICATE,
    pendingTitle: "Copy a campaign: waiting for you",
    confirm: (_a, ctx) => askFirstReason(ctx, "campaigns"),
    async preflight(a, ctx) {
        const i = await duplicateInputs(a, ctx);
        return { summary: `Copy "${clip(i.row.name, 50)}" as the draft "${i.name}"`, details: [{ label: "Name", value: i.name }, { label: "Sender", value: i.mine.map((m) => m.account_name).join(", ") }, { label: "Follow-ups", value: String(i.follow.length) }, ...aiStepLines(i.follow), { label: "Audience", value: i.sheet ? `${nameLine(i.sheet.name)} (the same lead sheet)` : "none yet: attach a lead sheet after" }] };
    },
    async run(a, ctx) {
        const i = await duplicateInputs(a, ctx);
        const created: any = await campaigns.createCampaign(ctx.workspaceId, {
            name: i.name, status: "draft", linkedinAccountId: i.mine[0]!.id, linkedinAccountIds: i.mine.map((m) => m.id), leadSheetId: i.sheet?.id ?? null, totalLeads: Number(i.sheet?.lead_count ?? 0),
            sourceType: i.sheet ? String(i.sheet.source_type ?? i.sheet.type ?? "") || null : null, leadSheetType: i.sheet ? String(i.sheet.source_type ?? i.sheet.type ?? "") || null : null,
            messageTemplate: i.row.message_template ?? null, scheduleTimezone: i.row.schedule_timezone ?? "UTC", enableConnectionRequest: true, dailyLimit: i.row.daily_limit == null ? null : Number(i.row.daily_limit),
            userId: ctx.userId, createdBy: ctx.userId, flowSettings: flowSteps(i.follow, parse(i.row.flow_settings, []) ?? []),
        });
        const id = created.id as string;
        try {
            await campaigns.updateCampaign(ctx.workspaceId, id, { ...(i.hours ? { workingHours: i.hours } : {}), ...(i.follow.length ? { followUpMessages: i.follow } : {}), ...(i.emailFollow.length ? { emailFollowUpMessages: i.emailFollow } : {}) });
        } catch (err) {
            await campaigns.deleteCampaign(ctx.workspaceId, id).catch(() => {});
            throw err;
        }
        return {
            result: { ok: true, campaign_id: id, status: "draft", started: false, note: "It is a draft copy. A person reviews it and presses Start.", href: campaignHref(id) },
            action: { summary: `Campaign "${i.name}" copied from "${clip(i.row.name, 50)}"`, entity: { type: "campaign", id, label: i.name }, openUrl: campaignHref(id), undo: { type: "campaign_delete", campaign_id: id }, details: [{ label: "Name", value: i.name }, { label: "Follow-ups", value: String(i.follow.length) }, ...aiStepLines(i.follow)] },
            aiCreated: [{ type: "campaign", id }],
        };
    },
};

export const COPILOT_FLOW_TOOLS: SuiteTool<any>[] = [
    discoverSetupTool, askChoiceTool, listLeadSheetsTool, listTemplatesTool, listSopDocsTool, getCampaignDefinitionTool, listFollowUpsTool,
    setFollowUpAiModeTool, setFollowUpGoalTool, useFixedFollowUpTool, setFollowUpMessageTool, setFollowUpDelayTool,
    attachLeadSheetTool, detachLeadSheetTool, setCampaignHoursTool, duplicateCampaignTool,
];
