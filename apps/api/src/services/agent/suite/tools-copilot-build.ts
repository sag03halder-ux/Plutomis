/**
 * Pluto's creation and edit tools (migration 69): lead sheets, campaign drafts, templates, and proposals for the reply bot and the booking setup.
 *
 * What they have in common:
 *   - every write goes through the SAME service and validator the screens use (insertLeadSheet, CampaignService with assertCampaignPayload, the
 *     Message Library service and its checks, putWorkspaceConfig, createMeetingType), so every limits registry value, range and role rule applies unchanged;
 *   - everything created is a DRAFT: a campaign is created with status draft (there is no status argument and no start tool), a lead sheet only holds its
 *     configuration (it never starts an import), a template is just text;
 *   - what is created is marked AI-created and can be undone from its ledger card; editing something Pluto did not create asks first;
 *   - ids come from the workspace (a foreign and a missing id are the same "not found"), sender accounts must be the caller's own, and text from records
 *     comes back inside an untrusted_data block.
 */
import { z } from "zod";
import { LEAD_SHEET_MULTI_ACCOUNT_SUPPORT } from "@plutomis/shared-constants";
import { CampaignService } from "../../campaign.service.js";
import { assertCampaignPayload, CAMPAIGN_NAME_MAX, FOLLOW_UP_MAX_DELAY_DAYS, FOLLOW_UP_MAX_MESSAGES } from "../../../lib/campaign-config.js";
import { followUpStepProblem } from "../../../lib/campaign-validation.js";
import { applyLeadSheetUpdate, insertLeadSheet } from "../../lead-sheets.service.js";
import { createMessageTemplate, restoreVersion as restoreTemplateVersion, updateMessageTemplate } from "../../template-library.service.js";
import { checkTemplate, TEMPLATE_TYPES, templateErrors, type Check } from "../../../lib/template-checks.js";
import { putCampaignConfig, putWorkspaceConfig, getConfig } from "../../bot/config.service.js";
import { BotError } from "../../bot/errors.js";
import { buildSettingsPatchSchema } from "../../../lib/bot-config.js";
import { createMeetingType, deleteMeetingType, updateMeetingType, loadMeetingType } from "../../booking/meeting-types.service.js";
import { BookingError } from "../../booking/common.js";
import { unmarkAiCreated } from "../../copilot/ai-created.service.js";
import { LIMITS } from "@plutomis/shared-constants";
import { normaliseVariables } from "../../../lib/normalise-variables.js";
import {
    LINKEDIN_SOURCES, askFirstReason, campaignHref, db, importEffect, isLinkedinSource, linkedinUrl, accountRef, ownedAccounts, plainId, refId, sheetHref, templateHref, STEP_REF_RE,
} from "./tools-copilot-shared.js";
import { icpSchema, icpSources } from "../../../lib/icp.js";
import { AI_GOAL_MAX, SOP_DOC_IDS_MAX } from "../../../lib/sop-follow-up.js";
import { FOLLOW_UP_FALLBACK_NOTE, setupFlowEnabled } from "../setup-flow.js";
import { FALLBACK_REQUIRED, aiStepLines, distinctGoalsProblem, goalProblem } from "./follow-up-ai.js";
import { checkSopSelection } from "./sop-check.js";
import { dailyLeadsEnabled } from "../../../queues/cron-daily-leads.job.js";
import { ICP_OPTION } from "../answers.js";
import { clip, dbOf, ToolNotFound, ToolRefused, untrusted, type PlanPreview, type SuiteCtx, type SuiteTool } from "./kit.js";

const changedSince = () => new ToolRefused("That changed after Pluto's edit, so it was not undone. Change it by hand if you want it back.", "changed_since");
export const campaigns = new CampaignService(null);
const isRef = (v: unknown) => typeof v === "string" && STEP_REF_RE.test(v);
export const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
export const parse = (v: unknown, fallback: any = null) => {
    if (v == null || v === "") return fallback;
    if (typeof v !== "string") return v;
    try {
        return JSON.parse(v);
    } catch {
        return fallback;
    }
};

// ======================================================================================================================================
// Lead sheets
// ======================================================================================================================================

/**
 * The lead lists Pluto may create (owner's rule, 2026-11-15): from a LinkedIn POST link (post_engagers), from a LinkedIn people SEARCH link
 * (linkedin_url_search), by syncing the account's existing connections, incoming invitations or sent connection requests, and the Daily ICP leads sheet
 * when the person asks for an ICP list. A CSV list, a classic search with filters and Sales Navigator are SELF_SERVE_SOURCES below.
 */
export const SHEET_SOURCES = ["post_engagers", "linkedin_url_search", "existing_connections", "incoming_invitations", "sent_connection_requests", "icp_daily"] as const;
/**
 * Lists the person makes THEMSELVES on the Lists page, for better results (owner's rule, 2026-11-15): a CSV upload, a classic LinkedIn search and a Sales
 * Navigator search, where they pick LinkedIn's own filters and see the people before importing. Pluto never creates them; if it tries, the tool says so.
 */
export const SELF_SERVE_SOURCES = { custom_list: "a CSV upload", linkedin_search: "a LinkedIn search with filters", sales_navigator: "a Sales Navigator search" } as const;
export const SELF_SERVE_MESSAGE = (what: string) =>
    `Pluto does not make ${what}: the person makes it themselves on the Lists page for better results (they pick LinkedIn's own filters and see the people before importing). Tell them that, in one or two sentences, and give them the link /lists?new=true (New list). Do not create another kind of list instead unless they ask for one.`;
/** Sync sources: they read the sender account's own LinkedIn network, so they take no link, keyword or import size. */
export const SYNC_SOURCES = ["existing_connections", "incoming_invitations", "sent_connection_requests"] as const;
const isSyncSource = (t: string) => (SYNC_SOURCES as readonly string[]).includes(t);
/** A Sales Navigator search link (linkedin.com/sales/...) versus a LinkedIn people search link (linkedin.com/search/results/...). */
const isSalesNavUrl = (u: string) => { try { return /^\/sales\//i.test(new URL(u).pathname); } catch { return false; } };
const isPeopleSearchUrl = (u: string) => { try { return /^\/search\/results\//i.test(new URL(u).pathname); } catch { return false; } };
const isPostUrl = (u: string) => { try { const p = new URL(u).pathname; return /^\/(posts|feed\/update)\//i.test(p) || /activity[-:]\d+/i.test(u); } catch { return false; } };
/** The import size the screens allow: 800 for a LinkedIn search, 2000 for Sales Navigator. */
export const importCap = (source: string) => (source === "sales_navigator" ? 2000 : 800);
export const IMPORT_DEFAULT = 100;

const KEYWORD = z.object({ type: z.enum(["include", "exclude"]), text: z.string().trim().min(1).max(80) }).strict();
const FILTER_HINTS = z.object({
    locations: z.array(z.string().trim().min(1).max(80)).max(10).optional(),
    industries: z.array(z.string().trim().min(1).max(80)).max(10).optional(),
    seniority: z.array(z.string().trim().min(1).max(60)).max(10).optional(),
}).strict();

const CREATE_SHEET = z.object({
    name: z.string().trim().min(1).max(50).describe("Lead sheet name, at most 50 characters"),
    source_type: z.enum([...SHEET_SOURCES, ...(Object.keys(SELF_SERVE_SOURCES) as (keyof typeof SELF_SERVE_SOURCES)[])]).describe("Where the leads come from. post_engagers: the people who engaged with a LinkedIn post (needs post_url). linkedin_url_search: a LinkedIn people search link (needs search_url, linkedin.com/search/results/...). custom_list (CSV), linkedin_search (a classic search with filters) and sales_navigator are REFUSED: the person makes those on the Lists page for better results. existing_connections, incoming_invitations, sent_connection_requests: synced from the sender account itself (no link, no keywords). icp_daily: the Daily ICP leads sheet, only when the person asks for an ICP list (needs the icp object; it finds new decision makers by itself every day). There is no keyword search: when the person gives neither a link nor one of these sources, ask which one."),
    linkedin_account_id: accountRef.describe("One of the caller's own connected LinkedIn accounts: its id from get_setup (sender_accounts), or its name. Never ask the person for an id"),
    keywords: z.array(KEYWORD).max(6).optional().describe("Up to 6 search keywords; for linkedin_search at least one include keyword"),
    target_count: z.number().int().optional().describe("How many leads the sheet is meant to hold when a person presses Import. 1 to 800 (Sales Navigator 2000). Default 100"),
    search_url: linkedinUrl.optional().describe("A LinkedIn people search link, for linkedin_url_search (a Sales Navigator link is refused: the person makes that list themselves)"),
    post_url: linkedinUrl.optional().describe("The LinkedIn post link (post_engagers)"),
    icp: icpSchema.optional().describe("Only for icp_daily: job_keywords (1 to 5 jobs a buying company would hire for, such as \"recruiter\"), decision_maker_titles (up to 12), headcount_min and headcount_max, industries (up to 10), daily_target (1 to 50, default 14), max_people_per_company (1 to 3)"),
    suggested_filters: FILTER_HINTS.optional().describe("Location, industry or seniority filters you recommend. They are shown to the person and picked on the sheet page, because LinkedIn filters use LinkedIn's own lists"),
}).strict();

function checkSheetShape(a: z.infer<typeof CREATE_SHEET>, target: number) {
    const selfServe = (SELF_SERVE_SOURCES as Record<string, string>)[a.source_type];
    if (selfServe) throw new ToolRefused(SELF_SERVE_MESSAGE(selfServe), "self_serve");
    if (a.search_url && isSalesNavUrl(a.search_url)) throw new ToolRefused(SELF_SERVE_MESSAGE(SELF_SERVE_SOURCES.sales_navigator), "self_serve");
    if (a.source_type === "icp_daily") {
        if (!a.icp) throw new ToolRefused("A Daily ICP leads sheet needs the icp object: job_keywords (1 to 5) at least.", "invalid");
        if (!dailyLeadsEnabled()) throw new ToolRefused("Daily ICP leads is not switched on for this app yet, so that sheet type cannot be created. Tell the person, and offer a list from a post link, a search link, or their connections, invitations or sent requests instead. Do not try icp_daily again.", "feature_off");
        return;
    }
    if (a.icp) throw new ToolRefused("The icp object is only for source_type icp_daily.", "invalid");
    const cap = importCap(a.source_type);
    if (!Number.isInteger(target) || target < 1 || target > cap) throw new ToolRefused(`target_count must be a whole number from 1 to ${cap} for this source type (the same range as the import screen).`, "invalid");
    if (a.source_type === "post_engagers") {
        if (!a.post_url) throw new ToolRefused("A list from a post needs the post's link (post_url). Ask the person for it.", "invalid");
        if (!isPostUrl(a.post_url)) throw new ToolRefused("post_url is not a LinkedIn post link (linkedin.com/posts/... or linkedin.com/feed/update/...). Ask the person for the post's link.", "invalid");
    }
    if (a.source_type === "linkedin_url_search") {
        if (!a.search_url) throw new ToolRefused("A list from a search needs the search link (search_url). Ask the person for it.", "invalid");
        if (!isPeopleSearchUrl(a.search_url)) throw new ToolRefused("search_url is not a LinkedIn people search link (linkedin.com/search/results/...). Ask the person for the search link.", "invalid");
    }
    if (isSyncSource(a.source_type) && (a.search_url || a.post_url || (a.keywords ?? []).length)) throw new ToolRefused("This list is synced from the sender account itself: it takes no link and no keywords.", "invalid");
    if (a.source_type !== "post_engagers" && a.post_url) throw new ToolRefused("post_url is only for a list from a post (post_engagers).", "invalid");
}

/**
 * With the campaign setup flow on (XUPY_SETUP_FLOW): a lead sheet or campaign with the name of one that already exists is not created a second time.
 * The person named an existing record, or one clearly matches: Pluto uses it (attach_lead_sheet, update_campaign ...) instead of creating a copy.
 */
async function assertNameFree(ctx: SuiteCtx, table: "lead_sheets" | "campaigns", name: string) {
    if (!setupFlowEnabled()) return;
    const row: any = await dbOf(ctx).queryOne(`SELECT id, name FROM ${table} WHERE workspace_id = ? AND LOWER(name) = LOWER(?) LIMIT 1`, [ctx.workspaceId, name]);
    if (!row) return;
    const what = table === "lead_sheets" ? "lead sheet" : "campaign";
    throw new ToolRefused(`A ${what} called "${clip(row.name, 60)}" already exists (id ${row.id}). Use that one${table === "lead_sheets" ? " (attach_lead_sheet puts it on a campaign)" : " (get_campaign_definition, then the follow-up and audience tools)"} instead of creating a copy. If the person really wants a second one, give it a different name.`, "already_exists");
}

/**
 * The person's last message picked "Daily ICP leads from my ICP" on the lead sheet question: only an icp_daily sheet answers it. The model once built a
 * one-time LinkedIn search sheet for that choice (2026-11-15); this refusal sends it back with the reason. Only while that choice is the person's latest
 * message, so a later "make it a LinkedIn search instead" is followed.
 */
export async function assertIcpChoiceHonoured(a: { source_type: string }, ctx: SuiteCtx): Promise<void> {
    if (a.source_type === "icp_daily" || !dailyLeadsEnabled() || !ctx.conversationId) return;
    let row: any = null;
    try {
        row = await dbOf(ctx).queryOne(`SELECT parts_json FROM agent_messages WHERE conversation_id = ? AND role = 'user' ORDER BY seq DESC LIMIT 1`, [ctx.conversationId]);
    }
    catch {
        return; // no history to read: never block on it
    }
    let parts: any = row?.parts_json;
    if (typeof parts === "string") { try { parts = JSON.parse(parts); } catch { parts = null; } }
    const choseIcp = Array.isArray(parts) && parts.some((p: any) => p?.type === "choice" && Array.isArray(p.answers) && p.answers.some((x: any) => x?.topic === "lead_sheet" && x?.id === ICP_OPTION));
    if (choseIcp) {
        throw new ToolRefused("The person chose a Daily ICP leads sheet from their ICP. Create it with source_type icp_daily and the icp object (job_keywords: 1 to 5 roles a buying company would be hiring for; decision_maker_titles; headcount, industries and locations from the ICP), not a " + a.source_type + " sheet.", "invalid");
    }
}

async function sheetPreview(a: z.infer<typeof CREATE_SHEET>, ctx: SuiteCtx): Promise<PlanPreview> {
    const target = a.target_count ?? IMPORT_DEFAULT;
    checkSheetShape(a, target);
    await assertIcpChoiceHonoured(a, ctx);
    await assertNameFree(ctx, "lead_sheets", a.name);
    const accounts = await ownedAccounts(ctx, [a.linkedin_account_id]);
    a.linkedin_account_id = accounts[0].id; // the app's id, whatever the person or the model called the account
    if (a.source_type === "sales_navigator" && !accounts[0].is_premium) throw new ToolRefused("Sales Navigator sheets need a Premium LinkedIn account (same rule as the Lead Lists screen).", "premium_required");
    if (a.source_type === "icp_daily") {
        const icp = a.icp!;
        return {
            risk: "medium",
            creates: `Daily ICP leads sheet "${a.name}": every day it finds up to ${icp.daily_target} new decision makers by itself`,
            limits: [
                `Every day, automatically (the hourly job): up to ${icp.daily_target} new people, at most ${icp.max_people_per_company} per company. It starts as soon as the sheet exists.`,
                "To contact them automatically, a campaign uses this sheet (this plan can create one). Once you press Start on that campaign, each day's new people go into it by themselves, inside the campaign's own limits and working hours. Until then they only wait on the sheet and nobody is contacted.",
                "It searches LinkedIn through the sender account, inside the app's own daily search cap. If nobody uses the people it finds, it pauses by itself when too many are waiting. Delete the sheet to stop it.",
            ],
            willNot: ["Contact anyone until you press Start on a campaign that uses this sheet", "Start a campaign for you", "Change the sender's limits"],
            details: [
                { label: "Source", value: "Daily ICP leads" }, { label: "Sender", value: accounts[0].account_name },
                // the sources this sheet runs (2026-11-19): a person approving the plan sees that people who know them get a message
                { label: "Where leads come from", value: icpSources(icp).map((x) => ({ champions: "People who know you and changed jobs (they get a message, no new request)", posts: "People posting about the problem", hiring: "Companies hiring for the role" })[x]).join(", ") },
                ...(icpSources(icp).includes("posts") ? [{ label: "What they write", value: (icp.post_keywords ?? []).join(", ") }] : []),
                ...(icpSources(icp).includes("hiring") ? [{ label: "Jobs that signal a buyer", value: icp.job_keywords.join(", ") }] : []),
                ...(icp.decision_maker_titles?.length ? [{ label: "Decision makers", value: icp.decision_maker_titles.join(", ") }] : []),
                ...(icp.industries?.length ? [{ label: "Industries", value: icp.industries.join(", ") }] : []),
                ...(icp.headcount_min !== undefined || icp.headcount_max !== undefined ? [{ label: "Company size", value: `${icp.headcount_min ?? 1} to ${icp.headcount_max ?? "any"} people` }] : []),
            ],
            needsAck: true,
            target: a.name,
        };
    }
    const li = isLinkedinSource(a.source_type);
    const effect = li ? importEffect(accounts, target) : null;
    return {
        risk: li ? "medium" : "low",
        creates: `Lead sheet "${a.name}" (${a.source_type.replace(/_/g, " ")}), empty until a person starts the import`,
        limits: li ? [effect!.line, `Import size is capped at ${importCap(a.source_type)} per run, the same as the screen.`, "The sender's weekly and daily LinkedIn limits keep applying to everything that runs afterwards."] : [],
        willNot: ["Start the import or pull any lead from LinkedIn", "Contact anyone", "Change the sender's limits"],
        details: [
            { label: "Source", value: a.source_type.replace(/_/g, " ") }, { label: "Sender", value: accounts[0].account_name },
            ...(a.keywords?.length ? [{ label: "Keywords", value: a.keywords.map((k) => (k.type === "exclude" ? `not ${k.text}` : k.text)).join(", ") }] : []),
            ...(li ? [{ label: "Import size", value: `up to ${target} leads` }] : []),
            ...(a.suggested_filters ? [{ label: "Suggested filters", value: Object.entries(a.suggested_filters).map(([k, v]) => `${k}: ${(v as string[]).join(", ")}`).join("; ") }] : []),
        ],
        needsAck: li,
        target: a.name,
    };
}

export const createLeadSheetTool: SuiteTool<z.infer<typeof CREATE_SHEET>> = {
    name: "create_lead_sheet", title: "Lead sheet created", tier: "T1", effect: "draft", minRole: "member", domain: "leads",
    description: "Create a lead list for one of the caller's own LinkedIn accounts, from ONE of: a LinkedIn post link (people who engaged with the post), a LinkedIn people search link, the account's existing connections, its incoming invitations, its sent connection requests, or (only when the person asks for an ICP list) the Daily ICP leads sheet. A CSV upload, a classic LinkedIn search with filters and Sales Navigator are NOT made by Pluto: tell the person to make those themselves on the Lists page (/lists?new=true) for better results. If the person did not give a link or say which source, ask first. It only SAVES the list: it never starts an import and never contacts anyone; a person presses Import (or Sync) on the list page. An import that would pull leads from LinkedIn is shown with its size and the sender's daily import limit.",
    schema: CREATE_SHEET,
    // a Daily ICP leads sheet starts finding people by itself every day, so it always waits for a person, whatever the autonomy setting says
    confirm: (a, ctx) => (a.source_type === "icp_daily" ? Promise.resolve("A Daily ICP leads sheet starts finding people on its own every day, so it always waits for you to confirm it.") : askFirstReason(ctx, "leads")),
    pendingTitle: "New lead sheet: waiting for you",
    async preflight(a, ctx) {
        const p = await sheetPreview(a, ctx);
        return { summary: `Create the lead sheet "${a.name}"`, details: [...p.details, ...p.limits.map((l) => ({ label: "Limit", value: l }))] };
    },
    plan: { describe: sheetPreview },
    async run(a, ctx) {
        const p = await sheetPreview(a, ctx);
        const target = a.target_count ?? IMPORT_DEFAULT;
        const payload: Record<string, unknown> = {
            name: a.name, source_type: a.source_type, type: a.source_type, linkedin_account_id: a.linkedin_account_id, linkedin_account_ids: [a.linkedin_account_id], lead_count: 0, import_status: "idle",
        };
        if (a.keywords?.length) payload.keywords = JSON.stringify(a.keywords);
        if (a.search_url) payload[a.source_type === "sales_navigator" ? "sales_nav_url" : "search_url"] = a.search_url;
        if (a.post_url) payload.post_url = a.post_url;
        if (a.source_type === "icp_daily") {
            const { id: sheetId } = await insertLeadSheet(ctx.workspaceId, payload, { icpJson: JSON.stringify(a.icp) });
            return {
                result: { ok: true, lead_sheet_id: sheetId, status: `Daily ICP leads sheet created. Every day it finds up to ${a.icp!.daily_target} new decision makers by itself.`, next: "A campaign that uses this sheet contacts each day's new people automatically once a person presses Start on it. Without a campaign they only wait on the sheet. Deleting the sheet stops it.", href: sheetHref(sheetId) },
                action: { summary: `Daily ICP leads sheet "${a.name}" created`, entity: { type: "lead_sheet", id: sheetId, label: a.name }, openUrl: sheetHref(sheetId), undo: { type: "lead_sheet_delete", sheet_id: sheetId }, details: p.details },
                aiCreated: [{ type: "lead_sheet", id: sheetId }],
            };
        }
        const { id } = await insertLeadSheet(ctx.workspaceId, payload);
        if (isLinkedinSource(a.source_type)) await applyLeadSheetUpdate(ctx.workspaceId, id, { import_target_count: target });
        return {
            result: { ok: true, lead_sheet_id: id, status: "empty, import not started", import_size: isLinkedinSource(a.source_type) ? target : null, suggested_filters: a.suggested_filters ?? null, next: "A person opens the sheet and presses Import. Filters are picked there.", href: sheetHref(id) },
            action: { summary: `Lead sheet "${a.name}" created`, entity: { type: "lead_sheet", id, label: a.name }, openUrl: sheetHref(id), undo: { type: "lead_sheet_delete", sheet_id: id }, details: [...p.details, ...p.limits.slice(0, 1).map((l) => ({ label: "Limit", value: l }))] },
            aiCreated: [{ type: "lead_sheet", id }],
        };
    },
};

const UPDATE_SHEET = z.object({
    lead_sheet_id: refId,
    name: z.string().trim().min(1).max(50).optional(),
    keywords: z.array(KEYWORD).max(6).optional().describe("Replaces the whole keyword list"),
    target_count: z.number().int().optional().describe("Import size, 1 to 800 (Sales Navigator 2000)"),
    search_url: linkedinUrl.optional(),
    post_url: linkedinUrl.optional(),
}).strict();

const SHEET_FIELDS = ["name", "keywords", "import_target_count", "search_url", "sales_nav_url", "post_url"] as const;
const sheetSnap = (r: any) => ({ name: r.name ?? null, keywords: r.keywords ?? null, import_target_count: r.import_target_count == null ? null : Number(r.import_target_count), search_url: r.search_url ?? null, sales_nav_url: r.sales_nav_url ?? null, post_url: r.post_url ?? null });

async function loadSheet(ctx: SuiteCtx, id: string) {
    const r = await dbOf(ctx).queryOne(`SELECT * FROM lead_sheets WHERE id = ? AND workspace_id = ? LIMIT 1`, [id, ctx.workspaceId]);
    if (!r) throw new ToolNotFound("Lead sheet");
    return r as any;
}

function sheetPatch(a: z.infer<typeof UPDATE_SHEET>, row: any) {
    const src = String(row.source_type ?? row.type ?? "");
    const set: Record<string, unknown> = {};
    if (a.name !== undefined) set.name = a.name;
    if (a.keywords !== undefined) set.keywords = JSON.stringify(a.keywords);
    if (a.target_count !== undefined) {
        const cap = importCap(src);
        if (a.target_count < 1 || a.target_count > cap) throw new ToolRefused(`target_count must be a whole number from 1 to ${cap} for this source type (the same range as the import screen).`, "invalid");
        set.import_target_count = a.target_count;
    }
    if (a.search_url !== undefined) set[src === "sales_navigator" ? "sales_nav_url" : "search_url"] = a.search_url;
    if (a.post_url !== undefined) set.post_url = a.post_url;
    if (Object.keys(set).length === 0) throw new ToolRefused("Nothing to change: give at least one field.", "no_change");
    if (String(row.import_status ?? "idle") === "in_progress") throw new ToolRefused("An import is running on this sheet. Wait until it finishes before changing it.", "busy");
    return set;
}

export const updateLeadSheetTool: SuiteTool<z.infer<typeof UPDATE_SHEET>> = {
    name: "update_lead_sheet", title: "Lead sheet updated", tier: "T1", effect: "internal_write", minRole: "member", domain: "leads",
    description: "Change a lead sheet's name, keywords, import size or search link. It never starts an import. A sheet Pluto did not create asks the person first; an import that is running blocks the change.",
    schema: UPDATE_SHEET,
    confirm: (a, ctx) => (isRef(a.lead_sheet_id) ? null : askFirstReason(ctx, "leads", { type: "lead_sheet", id: a.lead_sheet_id })),
    pendingTitle: "Change a lead sheet: waiting for you",
    async preflight(a, ctx) {
        const row = await loadSheet(ctx, a.lead_sheet_id);
        const set = sheetPatch(a, row);
        return { summary: `Change the lead sheet "${clip(row.name, 60)}"`, entity: { type: "lead_sheet", id: row.id, label: row.name }, openUrl: sheetHref(row.id), details: Object.entries(set).map(([k, v]) => ({ label: k.replace(/_/g, " "), value: clip(String(v), 200) })) };
    },
    plan: {
        async describe(a) {
            return { risk: "low", changes: `Change a lead sheet (${Object.keys(a).filter((k) => k !== "lead_sheet_id").join(", ")})`, limits: [], willNot: ["Start an import", "Contact anyone"], details: [], target: a.lead_sheet_id };
        },
    },
    async run(a, ctx) {
        const row = await loadSheet(ctx, a.lead_sheet_id);
        const set = sheetPatch(a, row);
        const before = sheetSnap(row);
        const item = await applyLeadSheetUpdate(ctx.workspaceId, row.id, set);
        const after = sheetSnap(item!);
        const keys = Object.keys(set).filter((k) => !same((before as any)[k], (after as any)[k]));
        if (keys.length === 0) return { result: { ok: true, no_change: true, note: "The sheet already matched." } };
        return {
            result: { ok: true, lead_sheet_id: row.id, changed: keys, href: sheetHref(row.id) },
            action: {
                summary: `Lead sheet "${clip(item!.name, 60)}" updated (${keys.join(", ")})`, entity: { type: "lead_sheet", id: row.id, label: item!.name }, openUrl: sheetHref(row.id),
                undo: { type: "lead_sheet_restore", sheet_id: row.id, before: Object.fromEntries(keys.map((k) => [k, (before as any)[k]])), expect: Object.fromEntries(keys.map((k) => [k, (after as any)[k]])) },
                details: keys.map((k) => ({ label: k.replace(/_/g, " "), value: `${clip(String((before as any)[k] ?? "empty"), 80)} → ${clip(String((after as any)[k] ?? "empty"), 80)}` })),
            },
        };
    },
};

// ======================================================================================================================================
// Campaign drafts
// ======================================================================================================================================

export const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;
const FOLLOW_UP_BASE = z.object({
    message: z.string().max(8000).transform(normaliseVariables).describe("The follow-up text; variables like {{first_name}} are checked like in the Message Library" + FOLLOW_UP_FALLBACK_NOTE),
    delay_days: z.number().int().min(0).max(FOLLOW_UP_MAX_DELAY_DAYS).describe("Days after the previous step"),
    delay_hours: z.number().int().min(0).max(23).optional(),
    mode: z.literal("ai_sop").optional().describe('Set to "ai_sop" for Pluto follow-ups: a different message for each lead, written by following the SOP documents marked for follow-ups. Needs ai_goal and a fallback message. Leave it out for a fixed text'),
    ai_goal: z.string().max(AI_GOAL_MAX).optional().describe(`REQUIRED when mode is ai_sop: what THIS follow-up should achieve, specific to its step number and the campaign purpose (at most ${AI_GOAL_MAX} characters). Each step has its own goal`),
    sop_doc_ids: z.array(plainId).max(SOP_DOC_IDS_MAX).optional().describe("Only for mode ai_sop: narrow the SOP to these document ids from list_follow_up_sops. Leave out to use every document marked for follow-ups"),
    review_before_send: z.boolean().optional().describe("Only for mode ai_sop: true makes each written message wait for a person in Follow-ups to review instead of being sent"),
}).strict();
const aiStepRefine = (f: z.infer<typeof FOLLOW_UP_BASE>, ctx: z.RefinementCtx) => {
    const ai = f.mode !== undefined || f.ai_goal !== undefined || f.sop_doc_ids !== undefined || f.review_before_send !== undefined;
    if (!ai) return;
    if (!setupFlowEnabled()) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Pluto follow-ups are not switched on for this app yet, so use a fixed text.", path: ["mode"] });
        return;
    }
    if (f.mode !== "ai_sop") ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'ai_goal, sop_doc_ids and review_before_send only apply when mode is "ai_sop".', path: ["mode"] });
    else {
        const problem = goalProblem(f.ai_goal);
        if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem, path: ["ai_goal"] });
        if (!f.message.trim()) ctx.addIssue({ code: z.ZodIssueCode.custom, message: FALLBACK_REQUIRED, path: ["message"] });
    }
};
export const FOLLOW_UP = FOLLOW_UP_BASE.superRefine(aiStepRefine);
/**
 * An EMAIL follow-up step: its own subject and body. Email steps are a separate sequence (campaigns.email_follow_up_messages) and never replace or borrow
 * the LinkedIn steps: on 2026-11-16 a request for email follow-ups replaced a campaign's whole LinkedIn sequence, because this field did not exist.
 */
export const EMAIL_FOLLOW_UP = FOLLOW_UP_BASE.extend({
    subject: z.string().trim().min(1).max(200).describe("The email subject line"),
}).strict().superRefine(aiStepRefine);
export const SCHEDULE = z.object({
    days: z.array(z.enum(WEEKDAYS)).min(1).max(7).describe("Days the campaign may send on"),
    from: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "use HH:MM, for example 09:00"),
    to: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "use HH:MM, for example 17:00"),
    timezone: z.string().max(12).describe("One of the Schedule tab's zones, for example UTC+01:00 for Berlin"),
}).strict();

const CREATE_CAMPAIGN = z.object({
    name: z.string().trim().min(1).max(CAMPAIGN_NAME_MAX),
    lead_sheet_id: refId.optional().describe("The audience: a lead sheet of this workspace (or @step:N for a sheet an earlier plan step creates)"),
    linkedin_account_ids: z.array(accountRef).min(1).max(5).describe("Sender accounts: the caller's own connected LinkedIn accounts, by id from get_setup (sender_accounts) or by name"),
    connection_note: z.string().max(2000).transform(normaliseVariables).optional().describe("The connection request note, at most 300 characters when sent"),
    follow_ups: z.array(FOLLOW_UP).max(FOLLOW_UP_MAX_MESSAGES).optional(),
    schedule: SCHEDULE,
    daily_limit: z.number().optional().describe(`Optional cap on sends per day for this campaign: ${LIMITS["campaign.daily_limit"].min} to ${LIMITS["campaign.daily_limit"].max}. The server rejects anything outside that range`),
}).strict();

export const fullHours = (s: z.infer<typeof SCHEDULE>) => Object.fromEntries(WEEKDAYS.map((d) => [d, { active: s.days.includes(d), from: s.from, to: s.to }]));

export function templateGate(label: string, text: string, type: string, extra?: { subject?: string | null }): Check[] {
    const checks = checkTemplate({ message: text, subject: extra?.subject ?? null, type });
    const errs = templateErrors(checks);
    if (errs.length) throw new ToolRefused(`${label}: ${errs.slice(0, 3).map((c) => c.message).join(" ")} (the same checks as the Message Library)`, "template_checks");
    return checks;
}

export function messageGates(a: { connection_note?: string | null; follow_ups?: z.infer<typeof FOLLOW_UP>[] }) {
    const warnings: string[] = [];
    if (a.connection_note) warnings.push(...templateGate("Connection note", a.connection_note, "connection_request").filter((c) => c.level === "warn").map((c) => c.message));
    (a.follow_ups ?? []).forEach((f, i) => {
        if (f.message.trim()) warnings.push(...templateGate(`Follow-up ${i + 1}`, f.message, "follow_up").filter((c) => c.level === "warn").map((c) => c.message));
    });
    return warnings;
}

export const uiFollowUps = (list: z.infer<typeof FOLLOW_UP>[]) => list.map((f, i) => ({
    id: `fu-${i}`, message: f.message, delay: f.delay_days, delay_hours: f.delay_hours ?? 0, isActive: true,
    ...(f.mode === "ai_sop" ? { mode: "ai_sop" as const, ai_goal: String(f.ai_goal).trim(), ...(f.sop_doc_ids?.length ? { sop_doc_ids: [...new Set(f.sop_doc_ids)] } : {}), ...(f.review_before_send ? { review_before_send: true } : {}) } : {}),
}));
export const flowSteps = (follow: Record<string, any>[], existing: any[] = []) => {
    const hasMessage = follow.some((f) => f.message.trim().length > 0);
    const steps = existing.length ? existing.map((s) => ({ ...s })) : [{ id: "connection", isActive: true, settings: {} }, { id: "follow_up", isActive: hasMessage, settings: {} }];
    if (!steps.some((s) => s.id === "connection")) steps.unshift({ id: "connection", isActive: true, settings: {} });
    if (!steps.some((s) => s.id === "follow_up")) steps.push({ id: "follow_up", isActive: hasMessage, settings: {} });
    return steps.map((s) => (s.id === "follow_up" ? { ...s, isActive: hasMessage, settings: { ...(s.settings ?? {}), messages: follow } } : s));
};

async function loadSheetForCampaign(ctx: SuiteCtx, id: string) {
    const r = await dbOf(ctx).queryOne(`SELECT id, name, type, source_type, lead_count, linkedin_account_id FROM lead_sheets WHERE id = ? AND workspace_id = ? LIMIT 1`, [id, ctx.workspaceId]);
    if (!r) throw new ToolNotFound("Lead sheet");
    return r as any;
}

const INBOUND = ["incoming_invitations", "sent_connection_requests", "existing_connections"];
export async function audienceAndSenders(ctx: SuiteCtx, sheetId: string | undefined, accountIds: string[]) {
    const accounts = await ownedAccounts(ctx, accountIds);
    accountIds.splice(0, accountIds.length, ...accounts.map((x) => x.id)); // the app's ids, written back into the arguments
    let sheet: any = null;
    if (sheetId && !isRef(sheetId)) {
        sheet = await loadSheetForCampaign(ctx, sheetId);
        const type = String(sheet.source_type ?? sheet.type ?? "");
        if (accounts.length > 1 && !(LEAD_SHEET_MULTI_ACCOUNT_SUPPORT[type] ?? true)) throw new ToolRefused("This lead sheet type works with one sender account only (same rule as the New Campaign screen).", "invalid");
        if (INBOUND.includes(type) && sheet.linkedin_account_id && !(accounts.length === 1 && accounts[0].id === sheet.linkedin_account_id)) throw new ToolRefused("This lead sheet is tied to one account; the campaign has to use that account.", "invalid");
    }
    return { accounts, sheet };
}

/** Checks for the "Pluto follow-ups" steps of a list of follow-ups: distinct goals, chosen SOP documents exist, and a warning when there is no SOP yet. */
export async function aiFollowUpChecks(ctx: SuiteCtx, list: z.infer<typeof FOLLOW_UP>[]): Promise<string[]> {
    const ai = list.filter((f) => f.mode === "ai_sop");
    if (ai.length === 0) return [];
    const dup = distinctGoalsProblem(list);
    if (dup) throw new ToolRefused(dup, "goal");
    const ids = [...new Set(ai.flatMap((f) => f.sop_doc_ids ?? []))];
    const sop = await checkSopSelection(ctx, ids);
    if (sop.unknown.length) throw new ToolRefused("A chosen SOP document is not marked for the follow-ups job. Use list_follow_up_sops for the documents that can be used.", "unknown_sop_doc");
    return sop.all.length === 0 ? ["No SOP document is marked for follow-ups yet, so these steps would send their fallback text until one is. Offer to save the person's SOP."] : [];
}

async function campaignCreatePreview(a: z.infer<typeof CREATE_CAMPAIGN>, ctx: SuiteCtx): Promise<PlanPreview> {
    await assertFollowUpModeChosen(ctx, a.follow_ups);
    await assertNameFree(ctx, "campaigns", a.name);
    const { accounts, sheet } = await audienceAndSenders(ctx, a.lead_sheet_id, a.linkedin_account_ids);
    const warnings = messageGates(a);
    const aiWarnings = await aiFollowUpChecks(ctx, a.follow_ups ?? []);
    assertCampaignPayload({ name: a.name, dailyLimit: a.daily_limit, followUpMessages: uiFollowUps(a.follow_ups ?? []), workingHours: fullHours(a.schedule), scheduleTimezone: a.schedule.timezone, messageTemplate: a.connection_note }, { creating: true });
    const caps = [`Sends only on ${a.schedule.days.join(", ")} between ${a.schedule.from} and ${a.schedule.to} (${a.schedule.timezone})`, "The sender accounts' weekly and daily LinkedIn limits apply, nothing here raises them"];
    if (a.daily_limit) caps.push(`Campaign cap: ${a.daily_limit} sends a day`);
    return {
        risk: "medium",
        creates: `Campaign draft "${a.name}" (draft, not started)`,
        limits: caps,
        willNot: ["Start the campaign (a person presses Start)", "Send any message or connection request", "Raise any limit"],
        details: [
            { label: "Audience", value: sheet ? `${sheet.name} (${Number(sheet.lead_count ?? 0)} leads)` : a.lead_sheet_id ? "the lead sheet an earlier step creates" : "none yet" },
            { label: "Senders", value: accounts.map((x) => x.account_name).join(", ") },
            { label: "Connection note", value: a.connection_note ? clip(a.connection_note, 120) : "none" },
            { label: "Follow-ups", value: String((a.follow_ups ?? []).length) },
            ...aiStepLines(uiFollowUps(a.follow_ups ?? [])),
            ...warnings.map((w) => ({ label: "Check", value: w })),
            ...aiWarnings.map((w) => ({ label: "Check", value: w })),
        ],
        target: a.name,
    };
}

export const createCampaignDraftTool: SuiteTool<z.infer<typeof CREATE_CAMPAIGN>> = {
    name: "create_campaign_draft", title: "Campaign draft created", tier: "T1", effect: "draft", minRole: "member", domain: "campaigns",
    description: "Create a campaign as a DRAFT: name, audience (a lead sheet), sender accounts the caller owns, an optional connection note, follow-up messages and a schedule. The status is always draft: there is no way to start it, and nothing is sent. A person reviews it and presses Start on the campaign page. Messages go through the Message Library checks, the schedule and daily limit through the same validators as the Campaigns screens (a value outside the allowed range is rejected).",
    schema: CREATE_CAMPAIGN,
    confirm: (_a, ctx) => askFirstReason(ctx, "campaigns"),
    pendingTitle: "New campaign draft: waiting for you",
    async preflight(a, ctx) {
        const p = await campaignCreatePreview(a, ctx);
        return { summary: `Create the campaign draft "${a.name}"`, details: [...p.details, ...p.limits.map((l) => ({ label: "Limit", value: l }))] };
    },
    plan: { describe: campaignCreatePreview },
    async run(a, ctx) {
        const p = await campaignCreatePreview(a, ctx);
        const { accounts, sheet } = await audienceAndSenders(ctx, a.lead_sheet_id, a.linkedin_account_ids);
        const follow = uiFollowUps(a.follow_ups ?? []);
        const sheetType = sheet ? String(sheet.source_type ?? sheet.type ?? "") || null : null;
        const created: any = await campaigns.createCampaign(ctx.workspaceId, {
            name: a.name, status: "draft", linkedinAccountId: accounts[0].id, linkedinAccountIds: accounts.map((x) => x.id), leadSheetId: sheet?.id ?? null, totalLeads: Number(sheet?.lead_count ?? 0),
            sourceType: sheetType, leadSheetType: sheetType, messageTemplate: a.connection_note ?? null, scheduleTimezone: a.schedule.timezone,
            enableConnectionRequest: true, dailyLimit: a.daily_limit ?? null, userId: ctx.userId, createdBy: ctx.userId,
            flowSettings: flowSteps(follow),
        });
        const id = created.id as string;
        // like the screens: the schedule and the follow-up messages are saved by the update call (the create call stores the working hours twice encoded)
        try {
            await campaigns.updateCampaign(ctx.workspaceId, id, { workingHours: fullHours(a.schedule), ...(follow.length > 0 ? { followUpMessages: follow } : {}) });
        } catch (err) {
            await campaigns.deleteCampaign(ctx.workspaceId, id).catch(() => {});
            throw err;
        }
        const stepProblem = followUpStepProblem(flowSteps(follow), follow);
        return {
            result: { ok: true, campaign_id: id, status: "draft", started: false, note: "It is a draft. A person presses Start on the campaign page.", ...(stepProblem ? { warning: stepProblem } : {}), href: campaignHref(id) },
            action: { summary: `Campaign draft "${a.name}" created`, entity: { type: "campaign", id, label: a.name }, openUrl: campaignHref(id), undo: { type: "campaign_delete", campaign_id: id }, details: [...p.details, ...p.limits.slice(0, 2).map((l) => ({ label: "Limit", value: l }))] },
            aiCreated: [{ type: "campaign", id }],
        };
    },
};

const UPDATE_CAMPAIGN = z.object({
    campaign_id: refId,
    name: z.string().trim().min(1).max(CAMPAIGN_NAME_MAX).optional(),
    connection_note: z.string().max(2000).transform(normaliseVariables).nullable().optional().describe("Replaces the connection note; null clears it"),
    follow_ups: z.array(FOLLOW_UP).max(FOLLOW_UP_MAX_MESSAGES).optional().describe("The LINKEDIN follow-ups (messages in the LinkedIn chat after the person accepts). Replaces ALL of them. Never use this for email: email steps go in email_follow_ups"),
    email_follow_ups: z.array(EMAIL_FOLLOW_UP).max(FOLLOW_UP_MAX_MESSAGES).optional().describe("The EMAIL follow-ups (each with a subject and a body). Replaces ALL email steps and never touches the LinkedIn follow-ups. Whether email is switched on for the campaign stays the person's choice"),
    schedule: SCHEDULE.optional(),
    daily_limit: z.number().nullable().optional().describe(`Campaign cap on sends per day: ${LIMITS["campaign.daily_limit"].min} to ${LIMITS["campaign.daily_limit"].max}; null removes it`),
    lead_sheet_id: refId.optional().describe("Change the audience (only while the campaign is a draft or paused)"),
    linkedin_account_ids: z.array(accountRef).min(1).max(5).optional().describe("Change the senders (only while the campaign is a draft or paused), by id from get_setup (sender_accounts) or by name"),
}).strict();

const CAMPAIGN_KEYS = ["name", "messageTemplate", "followUpMessages", "emailFollowUpMessages", "flowSettings", "workingHours", "scheduleTimezone", "dailyLimit", "linkedinAccountIds", "leadSheetId"] as const;
const campaignSnap = (r: any) => ({
    name: r.name ?? null, messageTemplate: r.message_template ?? null, followUpMessages: parse(r.follow_up_messages, []), emailFollowUpMessages: parse(r.email_follow_up_messages, []), flowSettings: parse(r.flow_settings, null),
    workingHours: parse(r.working_hours, null), scheduleTimezone: r.schedule_timezone ?? null, dailyLimit: r.daily_limit == null ? null : Number(r.daily_limit),
    linkedinAccountIds: parse(r.linkedin_account_ids, []), leadSheetId: r.lead_sheet_id ?? null,
});

export async function loadCampaign(ctx: SuiteCtx, id: string) {
    const r = await dbOf(ctx).queryOne(`SELECT * FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1`, [id, ctx.workspaceId]);
    if (!r) throw new ToolNotFound("Campaign");
    return r as any;
}

const touchesContent = (a: z.infer<typeof UPDATE_CAMPAIGN>) => a.connection_note !== undefined || a.follow_ups !== undefined || a.email_follow_ups !== undefined;
const touchesAudience = (a: z.infer<typeof UPDATE_CAMPAIGN>) => a.lead_sheet_id !== undefined || a.linkedin_account_ids !== undefined;

/**
 * Follow-ups are written only after the person chose HOW: "Write it myself" (fixed text) or "Written by AI from my SOP" (Pluto follow-ups). On 2026-11-16
 * Pluto wrote a whole email sequence as fixed text without asking (the question existed only in the campaign setup flow). Now any tool call that writes
 * follow-up steps in a chat is refused until the person answered the follow_up_mode question (ask_choice) or said it in their own words, and the steps
 * must match that answer. Approved cards (confirmed) and plan runs were checked when they were proposed; calls outside a chat (the setup interview, tests)
 * are not checked.
 */
const SAYS_AI = /\b(written by ai|ai[- ]written|(?:xupy|pluto) follow[- ]?ups?|ai follow[- ]?ups?|from (my|the|our) sops?|ai from (my|the|our) sop)\b/i;
const SAYS_MYSELF = /\b(write it myself|fixed text|my own (text|words|wording)|same text|i('ll| will) write (them|it))\b/i;
export async function assertFollowUpModeChosen(ctx: SuiteCtx, steps: { mode?: string }[] | undefined): Promise<void> {
    if (!steps?.length || !ctx.conversationId || ctx.confirmed || (ctx as any).fromPlan) return;
    let rows: any[] = [];
    try {
        rows = await dbOf(ctx).query(`SELECT parts_json FROM agent_messages WHERE conversation_id = ? AND role = 'user' ORDER BY seq DESC LIMIT 30`, [ctx.conversationId]) as any[];
    }
    catch {
        return; // no history to read: never block on it
    }
    let chosen: "ai_sop" | "template" | null = null;
    for (const r of rows) {
        let parts: any = r?.parts_json;
        if (typeof parts === "string") { try { parts = JSON.parse(parts); } catch { parts = null; } }
        if (!Array.isArray(parts)) continue;
        const answer = parts.flatMap((p: any) => (p?.type === "choice" && Array.isArray(p.answers) ? p.answers : [])).find((x: any) => x?.topic === "follow_up_mode");
        if (answer && (answer.id === "ai_sop" || answer.id === "template")) { chosen = answer.id; break; }
        const text = parts.filter((p: any) => p?.type === "text").map((p: any) => String(p.text ?? "")).join(" ");
        if (SAYS_AI.test(text)) { chosen = "ai_sop"; break; }
        if (SAYS_MYSELF.test(text)) { chosen = "template"; break; }
    }
    if (!chosen) {
        throw new ToolRefused("Ask the person first how these follow-ups should be written: call ask_choice with the follow_up_mode question (Write it myself, or Written by AI from my SOP). Then write every step that way. Nothing was changed.", "ask_follow_up_mode");
    }
    const ai = steps.filter((x) => x?.mode === "ai_sop").length;
    if (chosen === "ai_sop" && ai !== steps.length) throw new ToolRefused("The person chose Written by AI from my SOP: every step needs mode ai_sop with its own goal (and a fallback text). Nothing was changed.", "follow_up_mode_mismatch");
    if (chosen === "template" && ai > 0) throw new ToolRefused("The person chose Write it myself: the steps are fixed text, with no mode ai_sop. Nothing was changed.", "follow_up_mode_mismatch");
}

/** The patch for CampaignService.updateCampaign (camelCase) and the same patch described for people. */
async function campaignPatch(a: z.infer<typeof UPDATE_CAMPAIGN>, row: any, ctx: SuiteCtx) {
    const status = String(row.status ?? "draft");
    if (!["draft", "paused", "active"].includes(status)) throw new ToolRefused(`This campaign is ${status}. Only draft, paused and running campaigns can be edited here.`, "not_editable");
    if (status === "active" && touchesAudience(a)) throw new ToolRefused("The audience and the senders cannot be changed while a campaign is running. Pause it on the campaign page first.", "running");
    const patch: Record<string, unknown> = {};
    if (a.name !== undefined) patch.name = a.name;
    if (a.connection_note !== undefined) patch.messageTemplate = a.connection_note;
    if (a.follow_ups !== undefined) {
        const follow = uiFollowUps(a.follow_ups);
        patch.followUpMessages = follow;
        patch.flowSettings = JSON.stringify(flowSteps(follow, parse(row.flow_settings, []) ?? []));
    }
    if (a.email_follow_ups !== undefined) {
        patch.emailFollowUpMessages = uiFollowUps(a.email_follow_ups).map((s, i) => ({ ...s, id: `efu-${i}`, subject: a.email_follow_ups![i].subject }));
        for (const [i, s] of a.email_follow_ups.entries()) templateGate(`Email follow-up ${i + 1}`, s.message, "email", { subject: s.subject });
    }
    if (a.schedule !== undefined) {
        patch.workingHours = fullHours(a.schedule);
        patch.scheduleTimezone = a.schedule.timezone;
    }
    if (a.daily_limit !== undefined) patch.dailyLimit = a.daily_limit;
    if (touchesAudience(a)) {
        const { accounts, sheet } = await audienceAndSenders(ctx, a.lead_sheet_id ?? row.lead_sheet_id ?? undefined, a.linkedin_account_ids ?? parse(row.linkedin_account_ids, []));
        if (a.linkedin_account_ids !== undefined) {
            patch.linkedinAccountId = accounts[0].id;
            patch.linkedinAccountIds = JSON.stringify(accounts.map((x) => x.id));
        }
        if (a.lead_sheet_id !== undefined && sheet) {
            const t = String(sheet.source_type ?? sheet.type ?? "") || null;
            Object.assign(patch, { leadSheetId: sheet.id, totalLeads: Number(sheet.lead_count ?? 0), sourceType: t, leadSheetType: t });
        }
    }
    if (Object.keys(patch).length === 0) throw new ToolRefused("Nothing to change: give at least one field.", "no_change");
    await assertFollowUpModeChosen(ctx, [...(a.follow_ups ?? []), ...(a.email_follow_ups ?? [])]);
    messageGates({ connection_note: a.connection_note, follow_ups: a.follow_ups });
    if (a.follow_ups !== undefined) await aiFollowUpChecks(ctx, a.follow_ups);
    if (a.email_follow_ups !== undefined) await aiFollowUpChecks(ctx, a.email_follow_ups);
    assertCampaignPayload(patch);
    return patch;
}

/**
 * What a campaign change REPLACES, in plain words, at the top of the card the person approves: "Replaces your 10 LinkedIn follow-ups with 5 new ones".
 * A card that only listed the new messages let a person approve the loss of a whole LinkedIn sequence without seeing it (2026-11-16).
 */
export function replacementLines(row: any, patch: Record<string, unknown>): { label: string; value: string }[] {
    const out: { label: string; value: string }[] = [];
    const count = (raw: unknown) => (parse(raw as any, []) as any[]).length;
    if (Array.isArray(patch.followUpMessages)) {
        const was = count(row.follow_up_messages), now = (patch.followUpMessages as any[]).length;
        out.push({ label: "LinkedIn follow-ups", value: was ? `Replaces your ${was} LinkedIn follow-up${was === 1 ? "" : "s"} with ${now} new one${now === 1 ? "" : "s"}` : `Adds ${now} LinkedIn follow-up${now === 1 ? "" : "s"}` });
    }
    if (Array.isArray(patch.emailFollowUpMessages)) {
        const was = count(row.email_follow_up_messages), now = (patch.emailFollowUpMessages as any[]).length;
        out.push({ label: "Email follow-ups", value: `${was ? `Replaces your ${was} email follow-up${was === 1 ? "" : "s"} with ${now}` : `Adds ${now} email follow-up${now === 1 ? "" : "s"}`}. Your LinkedIn follow-ups stay as they are.` });
        const emailOn = Number(row.enable_email ?? 0) === 1 && !!row.email_account_id;
        out.push({ label: "Email sending", value: emailOn ? "Email is ON for this campaign: these emails start going out inside its working hours." : "Email is OFF for this campaign: nothing is emailed until you switch it on in the campaign settings." });
    }
    return out;
}

const runningEdit = (row: any, a: z.infer<typeof UPDATE_CAMPAIGN>) => String(row.status) === "active" && touchesContent(a);

export const updateCampaignTool: SuiteTool<z.infer<typeof UPDATE_CAMPAIGN>> = {
    name: "update_campaign", title: "Campaign updated", tier: "T1", effect: "internal_write", minRole: "member", domain: "campaigns",
    description: "Edit a campaign's name, connection note, LinkedIn follow-ups (follow_ups), EMAIL follow-ups (email_follow_ups, each with a subject; they never touch the LinkedIn ones), schedule, daily cap, audience or senders, inside the allowed ranges. When the person asks for email follow-ups, use email_follow_ups ONLY: follow_ups would replace the LinkedIn sequence. It cannot change the status: it never starts, pauses, resumes or stops a campaign. A campaign Pluto did not create asks first. Changing the messages of a RUNNING campaign always shows a Confirm card, and the audience and senders of a running campaign cannot be changed at all.",
    schema: UPDATE_CAMPAIGN,
    async confirm(a, ctx) {
        if (isRef(a.campaign_id)) return null;
        const row = await loadCampaign(ctx, a.campaign_id);
        if (runningEdit(row, a)) return "This campaign is running, so a change to its messages always needs your confirmation.";
        return askFirstReason(ctx, "campaigns", { type: "campaign", id: a.campaign_id });
    },
    pendingTitle: "Change a campaign: waiting for you",
    async preflight(a, ctx) {
        const row = await loadCampaign(ctx, a.campaign_id);
        const patch = await campaignPatch(a, row, ctx);
        const running = String(row.status) === "active";
        const details = Object.keys(patch).filter((k) => !["flowSettings", "totalLeads", "sourceType", "leadSheetType", "linkedinAccountId"].includes(k)).map((k) => ({ label: k.replace(/([A-Z])/g, " $1").toLowerCase(), value: clip(typeof patch[k] === "string" ? (patch[k] as string) : JSON.stringify(patch[k]), 220) }));
        if (Array.isArray(patch.followUpMessages)) details.push(...aiStepLines(patch.followUpMessages as any[]));
        details.unshift(...replacementLines(row, patch));
        if (running) details.unshift({ label: "Heads up", value: "This campaign is running. New messages apply to leads that have not received that step yet." });
        return { summary: `Change the campaign "${clip(row.name, 60)}"`, entity: { type: "campaign", id: row.id, label: row.name }, openUrl: campaignHref(row.id), details };
    },
    plan: {
        async describe(a, ctx) {
            await assertFollowUpModeChosen(ctx, [...(a.follow_ups ?? []), ...(a.email_follow_ups ?? [])]);
            if (!isRef(a.campaign_id)) {
                const row = await loadCampaign(ctx, a.campaign_id);
                if (runningEdit(row, a)) throw new ToolRefused("This campaign is running. Changes to its messages need a Confirm card and cannot be a step of a plan.", "running");
                if (String(row.status) === "active" && touchesAudience(a)) throw new ToolRefused("The audience and senders of a running campaign cannot be changed.", "running");
            }
            return { risk: "low", changes: `Change a campaign (${Object.keys(a).filter((k) => k !== "campaign_id").join(", ")})`, limits: ["Daily limit, schedule and message checks are the same as the screens"], willNot: ["Start, pause or stop the campaign", "Send anything"], details: [], target: a.campaign_id };
        },
    },
    async run(a, ctx) {
        const row = await loadCampaign(ctx, a.campaign_id);
        if (runningEdit(row, a) && !ctx.confirmed) throw new ToolRefused("A running campaign's messages can only be changed from a Confirm card.", "needs_confirm");
        if (runningEdit(row, a) && ctx.fromPlan) throw new ToolRefused("A running campaign's messages can only be changed from a Confirm card, not from a plan step.", "needs_confirm");
        const patch = await campaignPatch(a, row, ctx);
        const before = campaignSnap(row);
        const updated: any = await campaigns.updateCampaign(ctx.workspaceId, row.id, patch);
        const fresh = await loadCampaign(ctx, row.id);
        void updated;
        const after = campaignSnap(fresh);
        const keys = CAMPAIGN_KEYS.filter((k) => !same((before as any)[k], (after as any)[k]));
        if (keys.length === 0) return { result: { ok: true, no_change: true, note: "The campaign already matched." } };
        return {
            result: { ok: true, campaign_id: row.id, status: fresh.status, changed: keys, href: campaignHref(row.id) },
            action: {
                summary: `Campaign "${clip(fresh.name, 60)}" updated (${keys.join(", ")})`, entity: { type: "campaign", id: row.id, label: fresh.name }, openUrl: campaignHref(row.id),
                undo: { type: "campaign_restore", campaign_id: row.id, before: Object.fromEntries(keys.map((k) => [k, (before as any)[k]])), expect: Object.fromEntries(keys.map((k) => [k, (after as any)[k]])) },
                details: keys.filter((k) => k !== "flowSettings").map((k) => ({ label: k.replace(/([A-Z])/g, " $1").toLowerCase(), value: clip(JSON.stringify((after as any)[k]), 160) })),
            },
        };
    },
};

// ======================================================================================================================================
// Templates
// ======================================================================================================================================

const CREATE_TEMPLATE = z.object({
    name: z.string().trim().min(1).max(100),
    type: z.enum(TEMPLATE_TYPES).describe("connection_request (a note, 300 characters), follow_up, meeting, sales, inmail or email"),
    subject: z.string().trim().max(200).transform(normaliseVariables).optional().describe("Subject for inmail and email"),
    message: z.string().min(1).max(20000).transform(normaliseVariables).describe("The text. Variables look like {{first_name}}; unknown ones are rejected like in the Message Library"),
}).strict();

async function templateGatePreview(a: { type: string; message: string; subject?: string | null; name?: string }): Promise<PlanPreview> {
    const checks = checkTemplate({ message: a.message, subject: a.subject ?? null, type: a.type });
    const errs = templateErrors(checks);
    if (errs.length) throw new ToolRefused(`${errs.slice(0, 3).map((c) => c.message).join(" ")} (the same checks as the Message Library)`, "template_checks");
    return {
        risk: "low", creates: `Message template "${a.name ?? ""}" (${a.type.replace(/_/g, " ")})`, limits: [`Checked like the Message Library: length for the channel, known variables, brackets`],
        willNot: ["Send the message", "Attach it to a running campaign"], target: a.name ?? null,
        details: [{ label: "Type", value: a.type.replace(/_/g, " ") }, { label: "Text", value: clip(a.message, 200) }, ...checks.filter((c) => c.level !== "info").map((c) => ({ label: "Check", value: c.message }))],
    };
}

export const createTemplateTool: SuiteTool<z.infer<typeof CREATE_TEMPLATE>> = {
    name: "create_template", title: "Template created", tier: "T1", effect: "draft", minRole: "member", domain: "templates",
    description: "Add a message to the Message Library (connection note, follow-up, meeting, sales, InMail or email). The text goes through the same checks as the editor: over the channel's length limit, unknown variables and stray brackets are refused. It only saves the text; it sends nothing and does not put it in any campaign.",
    schema: CREATE_TEMPLATE,
    confirm: (_a, ctx) => askFirstReason(ctx, "templates"),
    pendingTitle: "New template: waiting for you",
    async preflight(a) {
        const p = await templateGatePreview(a);
        return { summary: `Add the template "${a.name}"`, details: p.details };
    },
    plan: { describe: templateGatePreview },
    async run(a, ctx) {
        const p = await templateGatePreview(a);
        const item = await createMessageTemplate(ctx.workspaceId, ctx.userId, { name: a.name, type: a.type, subject: a.subject ?? null, message: a.message }, ctx.log);
        return {
            result: { ok: true, template_id: item.id, href: templateHref(item.id), warnings: p.details.filter((d) => d.label === "Check").map((d) => d.value) },
            action: { summary: `Template "${a.name}" created`, entity: { type: "template" as any, id: item.id, label: a.name }, openUrl: templateHref(item.id), undo: { type: "template_delete", template_id: item.id }, details: p.details, noActivity: true },
            aiCreated: [{ type: "template", id: item.id }],
        };
    },
};

const UPDATE_TEMPLATE = z.object({
    template_id: refId,
    name: z.string().trim().min(1).max(100).optional(),
    subject: z.string().trim().max(200).transform(normaliseVariables).nullable().optional(),
    message: z.string().min(1).max(20000).transform(normaliseVariables).optional().describe("The new text; the old text stays in the version history"),
}).strict();

async function loadTemplate(ctx: SuiteCtx, id: string) {
    const r = await dbOf(ctx).queryOne(`SELECT * FROM message_templates WHERE id = ? AND workspace_id = ? LIMIT 1`, [id, ctx.workspaceId]);
    if (!r) throw new ToolNotFound("Template");
    return r as any;
}

export const updateTemplateTool: SuiteTool<z.infer<typeof UPDATE_TEMPLATE>> = {
    name: "update_template", title: "Template updated", tier: "T1", effect: "internal_write", minRole: "member", domain: "templates",
    description: "Change a message template's name, subject or text. The old text is kept in its version history, and the new text goes through the same checks as the Message Library editor. It cannot make a template the default. A template Pluto did not create asks first.",
    schema: UPDATE_TEMPLATE,
    confirm: (a, ctx) => (isRef(a.template_id) ? null : askFirstReason(ctx, "templates", { type: "template", id: a.template_id })),
    pendingTitle: "Change a template: waiting for you",
    async preflight(a, ctx) {
        const row = await loadTemplate(ctx, a.template_id);
        const next = { message: a.message ?? row.message, subject: a.subject === undefined ? row.subject : a.subject, type: row.type ?? "connection_request" };
        const p = await templateGatePreview({ ...next, name: a.name ?? row.name });
        return { summary: `Change the template "${clip(row.name, 60)}"`, entity: { type: "template" as any, id: row.id, label: row.name }, openUrl: templateHref(row.id), details: p.details };
    },
    plan: {
        async describe(a) {
            return { risk: "low", changes: "Change a message template", limits: ["Checked like the Message Library"], willNot: ["Send the message"], details: [], target: a.template_id };
        },
    },
    async run(a, ctx) {
        const row = await loadTemplate(ctx, a.template_id);
        const next = { message: a.message ?? row.message, subject: a.subject === undefined ? row.subject : a.subject, type: row.type ?? "connection_request" };
        await templateGatePreview({ ...next, name: a.name ?? row.name });
        const input: Record<string, unknown> = {};
        if (a.name !== undefined) input.name = a.name;
        if (a.subject !== undefined) input.subject = a.subject;
        if (a.message !== undefined) input.message = a.message;
        if (Object.keys(input).length === 0) throw new ToolRefused("Nothing to change: give at least one field.", "no_change");
        const out = await updateMessageTemplate(ctx.workspaceId, ctx.userId, row.id, input, ctx.log);
        if (!out) throw new ToolNotFound("Template");
        const changed = Number(out.after.current_version) !== Number(out.before.current_version);
        if (!changed) return { result: { ok: true, no_change: true, note: "The template already matched." } };
        return {
            result: { ok: true, template_id: row.id, version: Number(out.after.current_version), href: templateHref(row.id) },
            action: {
                summary: `Template "${clip(out.after.name, 60)}" updated (version ${out.after.current_version})`, entity: { type: "template" as any, id: row.id, label: out.after.name }, openUrl: templateHref(row.id), noActivity: true,
                undo: { type: "template_restore", template_id: row.id, version: Number(out.before.current_version), expect_version: Number(out.after.current_version) },
                details: [{ label: "Text", value: clip(out.after.message, 240) }],
            },
        };
    },
};

// ======================================================================================================================================
// Proposals: the reply bot and the booking setup (always a Confirm card; publishing and Assist stay human)
// ======================================================================================================================================

const BOT_SETTINGS = z.object({
    persona: z.string().max(2000).nullable().optional(),
    instructions: z.string().max(8000).nullable().optional(),
    goal: z.string().max(40).nullable().optional(),
    tone: z.string().max(40).nullable().optional(),
    languages: z.array(z.string().max(12)).max(10).nullable().optional(),
    qualification_questions: z.array(z.object({ key: z.string().max(40), text: z.string().max(300), required: z.boolean() }).strict()).max(10).nullable().optional(),
    banned_topics: z.array(z.string().max(100)).max(50).nullable().optional(),
    meeting_type_ids: z.array(plainId).max(20).nullable().optional(),
}).strict();
export const BOT_PROPOSABLE_KEYS = Object.keys(BOT_SETTINGS.shape);

const PROPOSE_BOT = z.object({
    scope: z.enum(["workspace", "campaign"]),
    campaign_id: refId.optional().describe("Required when scope is campaign (or @step:N for a campaign an earlier plan step creates)"),
    settings: BOT_SETTINGS,
    reason: z.string().max(300).optional(),
    base_revision: z.number().int().optional().describe("Set by the system"),
}).strict();

const botCtx = (c: SuiteCtx) => ({ workspaceId: c.workspaceId, userId: c.userId, role: String(c.role ?? "viewer"), log: c.log });
const show = (v: unknown) => (v == null ? "empty" : typeof v === "string" ? clip(v, 120) : clip(JSON.stringify(v), 160));

export const proposeBotConfigTool: SuiteTool<z.infer<typeof PROPOSE_BOT>> = {
    name: "propose_bot_config", title: "Reply bot draft updated", tier: "T2", effect: "internal_write", minRole: "member", domain: "bot_booking",
    description: "Prepare a change to the reply bot's DRAFT configuration (persona, instructions, goal, tone, languages, qualification questions, banned topics, meeting types), for the workspace or one campaign. It shows the exact before and after on a card and changes nothing until the person confirms. It saves the draft only: publishing the bot, turning on Assist or Autopilot, the disclosure setting, caps and limits stay with people.",
    schema: PROPOSE_BOT,
    pendingTitle: "Reply bot change: waiting for you",
    confirmLabel: "Save to the bot draft",
    plan: {
        // as a step of a plan the person approved: the same draft-only save, with the same settings validator; publishing stays with people
        async describe(a, ctx) {
            if (a.scope === "campaign" && !a.campaign_id) throw new ToolRefused("campaign_id is required when scope is campaign.", "invalid");
            const parsed = buildSettingsPatchSchema().safeParse(a.settings);
            if (!parsed.success) throw new ToolRefused(parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`).join("; "), "invalid");
            if (a.scope === "campaign" && !isRef(a.campaign_id)) {
                await getConfig(botCtx(ctx), a.campaign_id!).catch((e) => {
                    if (e instanceof BotError && e.status === 404) throw new ToolNotFound("Campaign");
                    throw e;
                });
            }
            return {
                risk: "low", creates: null, changes: `The reply bot draft${a.scope === "campaign" ? " of the new campaign" : ""}: ${Object.keys(a.settings).map((k) => k.replace(/_/g, " ")).join(", ")}`,
                limits: ["Caps, working hours and autonomy stay exactly as they are"], willNot: ["Publish the bot or turn on Assist or Autopilot", "Change the disclosure text, caps or limits", "Send any reply"],
                details: Object.entries(a.settings).filter(([, v]) => v !== undefined).map(([k, v]) => ({ label: k.replace(/_/g, " "), value: show(v) })), target: "Reply bot draft",
            };
        },
    },
    async confirm(a, ctx) {
        if (a.scope === "campaign" && !a.campaign_id) throw new ToolRefused("campaign_id is required when scope is campaign.", "invalid");
        const cfg = await getConfig(botCtx(ctx), a.scope === "campaign" ? a.campaign_id! : null).catch((e) => {
            if (e instanceof BotError && e.status === 404) throw new ToolNotFound("Campaign");
            throw e;
        });
        a.base_revision = cfg.revision;
        return "Changes to the reply bot always wait for a person to confirm them.";
    },
    async preflight(a, ctx) {
        const parsed = buildSettingsPatchSchema().safeParse(a.settings);
        if (!parsed.success) throw new ToolRefused(parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`).join("; "), "invalid");
        const cfg = await getConfig(botCtx(ctx), a.scope === "campaign" ? a.campaign_id! : null);
        const lines = Object.entries(a.settings).filter(([, v]) => v !== undefined).filter(([k, v]) => !same((cfg.settings as any)[k], v)).map(([k, v]) => ({ label: k.replace(/_/g, " "), value: `${show((cfg.settings as any)[k])} → ${show(v)}` }));
        if (lines.length === 0) throw new ToolRefused("That is already how the bot draft is. Nothing would change.", "no_change");
        return { summary: `Update the reply bot draft${a.scope === "campaign" ? " of one campaign" : ""} (${lines.length} change${lines.length === 1 ? "" : "s"})${a.reason ? `: ${clip(a.reason, 140)}` : ""}`, details: lines, openUrl: a.scope === "campaign" ? `${campaignHref(a.campaign_id!)}/bot` : "/bot" };
    },
    async run(a, ctx) {
        const c = botCtx(ctx);
        // a campaign's bot draft that did not exist yet can be taken away again; an edit of an existing one cannot (restore it from the bot's own version history)
        const existed = a.scope === "campaign" ? !!(await dbOf(ctx).queryOne(`SELECT id FROM bot_configs WHERE workspace_id = ? AND scope = 'campaign' AND campaign_id = ? LIMIT 1`, [ctx.workspaceId, a.campaign_id])) : true;
        let view: any;
        try {
            view = a.scope === "campaign" ? await putCampaignConfig(c, a.campaign_id!, a.settings, a.base_revision ?? null) : await putWorkspaceConfig(c, a.settings, a.base_revision ?? null);
        } catch (err: any) {
            if (err instanceof BotError) {
                if (err.status === 409) throw new ToolRefused("The bot draft changed after this was proposed, so nothing was saved. Ask again and I will work from the current draft.", "stale");
                if (err.status === 404) throw new ToolNotFound("Campaign");
                throw new ToolRefused(err.message, err.code);
            }
            throw err;
        }
        return {
            result: { ok: true, saved_as: "draft", published: false, note: "Saved to the draft. A person reviews it on the Bot page and presses Save to make it live.", revision: view.revision },
            action: {
                summary: `Reply bot draft updated (${Object.keys(a.settings).join(", ")})`, entity: a.scope === "campaign" ? { type: "campaign", id: a.campaign_id! } : null, openUrl: a.scope === "campaign" ? `${campaignHref(a.campaign_id!)}/bot` : "/bot", noActivity: true,
                undo: a.scope === "campaign" && !existed ? { type: "bot_campaign_draft_remove", campaign_id: a.campaign_id, expect_revision: view.revision } : null,
            },
        };
    },
};

const MEETING_FIELDS = {
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().max(1000).nullable().optional(),
    duration_min: z.number().int().min(5).max(480).optional(),
    buffer_before_min: z.number().int().min(0).max(240).nullable().optional(),
    buffer_after_min: z.number().int().min(0).max(240).nullable().optional(),
    min_notice_min: z.number().int().min(0).max(43200).nullable().optional(),
    location_kind: z.enum(["meet", "zoom", "phone", "in_person", "custom"]).optional(),
    location_value: z.string().max(500).nullable().optional(),
    segment_ids: z.array(refId).max(12).optional().describe("Business Profile segment ids this meeting type is for (or @step:N for a segment an earlier plan step adds)"),
};
const PROPOSE_BOOKING = z.object({
    action: z.enum(["create_meeting_type", "update_meeting_type"]),
    meeting_type_id: plainId.optional().describe("Required for update_meeting_type"),
    ...MEETING_FIELDS,
    reason: z.string().max(300).optional(),
}).strict();

const bookCtx = (c: SuiteCtx) => ({ workspaceId: c.workspaceId, userId: c.userId, role: String(c.role ?? "viewer"), log: c.log });

export const proposeBookingSetupTool: SuiteTool<z.infer<typeof PROPOSE_BOOKING>> = {
    name: "propose_booking_setup", title: "Meeting type saved", tier: "T2", effect: "internal_write", minRole: "member", domain: "bot_booking",
    description: "Prepare a new meeting type (name, length, buffers, notice, location, segments) or a change to one, for the person to confirm. A new meeting type is saved INACTIVE: it does not appear on a booking page or to the bot until a person switches it on. It cannot change availability schedules, the host, the bot default or whether a type is active.",
    schema: PROPOSE_BOOKING,
    pendingTitle: "Meeting type: waiting for you",
    confirmLabel: "Save meeting type",
    plan: {
        async describe(a) {
            if (a.action === "update_meeting_type" && !a.meeting_type_id) throw new ToolRefused("meeting_type_id is required to update a meeting type.", "invalid");
            if (a.action === "create_meeting_type" && (!a.name || !a.duration_min)) throw new ToolRefused("A new meeting type needs a name and duration_min.", "invalid");
            return {
                risk: "low", creates: a.action === "create_meeting_type" ? `Meeting type "${a.name}", saved inactive` : null, changes: a.action === "update_meeting_type" ? "A meeting type" : null,
                limits: ["Availability schedules and the host are not touched"], willNot: ["Switch the meeting type on (a person does)", "Book anything", "Change availability"],
                details: Object.entries(a).filter(([k, v]) => !["action", "meeting_type_id", "reason"].includes(k) && v !== undefined).map(([k, v]) => ({ label: k.replace(/_/g, " "), value: show(v) })), target: a.name ?? "Meeting type",
            };
        },
    },
    async confirm(a) {
        if (a.action === "update_meeting_type" && !a.meeting_type_id) throw new ToolRefused("meeting_type_id is required to update a meeting type.", "invalid");
        if (a.action === "create_meeting_type" && (!a.name || !a.duration_min)) throw new ToolRefused("A new meeting type needs a name and duration_min.", "invalid");
        return "Meeting types always wait for a person to confirm them.";
    },
    async preflight(a, ctx) {
        const fields = Object.entries(a).filter(([k, v]) => !["action", "meeting_type_id", "reason"].includes(k) && v !== undefined);
        if (a.action === "update_meeting_type") {
            try {
                const row = await loadMeetingType(ctx.workspaceId, a.meeting_type_id!);
                return { summary: `Change the meeting type "${clip(row.name, 60)}"`, details: fields.map(([k, v]) => ({ label: k.replace(/_/g, " "), value: `${show((row as any)[k])} → ${show(v)}` })), openUrl: "/calendar" };
            } catch (err: any) {
                if (err instanceof BookingError && err.status === 404) throw new ToolNotFound("Meeting type");
                throw err;
            }
        }
        return { summary: `Add the meeting type "${a.name}" (inactive until you switch it on)`, details: fields.map(([k, v]) => ({ label: k.replace(/_/g, " "), value: show(v) })), openUrl: "/calendar" };
    },
    async run(a, ctx) {
        const { action, meeting_type_id, reason: _reason, ...fields } = a;
        const c = bookCtx(ctx);
        try {
            if (action === "create_meeting_type") {
                const created: any = await createMeetingType(c, { ...fields, is_active: false });
                const newId = created.id ?? created.meeting_type?.id;
                const version = Number(created.version ?? created.meeting_type?.version ?? 1);
                return {
                    result: { ok: true, meeting_type_id: newId, active: false, note: "Saved inactive. A person switches it on." },
                    action: { summary: `Meeting type "${a.name}" saved (inactive)`, entity: null, openUrl: "/calendar", noActivity: true, undo: newId ? { type: "meeting_type_remove", meeting_type_id: newId, expect_version: version } : null },
                };
            }
            await updateMeetingType(c, meeting_type_id!, fields);
            return { result: { ok: true, meeting_type_id }, action: { summary: `Meeting type updated (${Object.keys(fields).join(", ")})`, entity: null, openUrl: "/calendar", noActivity: true } };
        } catch (err: any) {
            if (err instanceof BookingError) {
                if (err.status === 404) throw new ToolNotFound("Meeting type");
                throw new ToolRefused(err.message, err.code);
            }
            throw err;
        }
    },
};

// ======================================================================================================================================
// Undo handlers
// ======================================================================================================================================

export const COPILOT_UNDO_HANDLERS: Record<string, (ctx: SuiteCtx, plan: Record<string, any>) => Promise<void>> = {
    async bot_campaign_draft_remove(ctx, p) {
        const row: any = await dbOf(ctx).queryOne(`SELECT id, status, revision FROM bot_configs WHERE workspace_id = ? AND scope = 'campaign' AND campaign_id = ? LIMIT 1`, [ctx.workspaceId, p.campaign_id]);
        if (!row) return;
        if (String(row.status) !== "draft" || Number(row.revision) !== Number(p.expect_revision)) throw changedSince();
        await dbOf(ctx).execute(`DELETE FROM bot_configs WHERE workspace_id = ? AND id = ? AND status = 'draft'`, [ctx.workspaceId, row.id]);
    },
    async meeting_type_remove(ctx, p) {
        let row;
        try {
            row = await loadMeetingType(ctx.workspaceId, p.meeting_type_id);
        } catch (err: any) {
            if (err instanceof BookingError && err.status === 404) return;
            throw err;
        }
        if (Number((row as any).version) !== Number(p.expect_version) || Number((row as any).is_active) !== 0) throw changedSince();
        try {
            await deleteMeetingType(bookCtx(ctx), p.meeting_type_id);
        } catch (err: any) {
            if (err instanceof BookingError) throw new ToolRefused(err.message, err.code);
            throw err;
        }
    },
    async lead_sheet_delete(ctx, p) {
        const d = dbOf(ctx);
        const row: any = await d.queryOne(`SELECT id, lead_count, import_status FROM lead_sheets WHERE id = ? AND workspace_id = ? LIMIT 1`, [p.sheet_id, ctx.workspaceId]);
        if (!row) return; // already gone: nothing to take back
        const leads: any = await d.queryOne(`SELECT COUNT(*) AS n FROM leads WHERE workspace_id = ? AND lead_sheet_id = ?`, [ctx.workspaceId, p.sheet_id]);
        const used: any = await d.queryOne(`SELECT COUNT(*) AS n FROM campaigns WHERE workspace_id = ? AND lead_sheet_id = ?`, [ctx.workspaceId, p.sheet_id]);
        if (Number(leads?.n ?? 0) > 0 || Number(used?.n ?? 0) > 0 || String(row.import_status ?? "idle") !== "idle") throw changedSince();
        await d.execute(`DELETE FROM lead_sheets WHERE id = ? AND workspace_id = ?`, [p.sheet_id, ctx.workspaceId]);
        await unmarkAiCreated(db(ctx), ctx.workspaceId, "lead_sheet", p.sheet_id);
    },
    async lead_sheet_restore(ctx, p) {
        const row = await loadSheet(ctx, p.sheet_id);
        const now: any = sheetSnap(row);
        for (const [k, v] of Object.entries(p.expect ?? {})) if (!same(now[k], v)) throw changedSince();
        await applyLeadSheetUpdate(ctx.workspaceId, p.sheet_id, p.before);
    },
    async campaign_delete(ctx, p) {
        const row: any = await dbOf(ctx).queryOne(`SELECT id, status, sent_count FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1`, [p.campaign_id, ctx.workspaceId]);
        if (!row) return;
        const leads: any = await dbOf(ctx).queryOne(`SELECT COUNT(*) AS n FROM leads WHERE workspace_id = ? AND campaign_id = ?`, [ctx.workspaceId, p.campaign_id]);
        if (String(row.status) !== "draft" || Number(row.sent_count ?? 0) > 0 || Number(leads?.n ?? 0) > 0) throw changedSince();
        await campaigns.deleteCampaign(ctx.workspaceId, p.campaign_id);
        await unmarkAiCreated(db(ctx), ctx.workspaceId, "campaign", p.campaign_id);
    },
    async campaign_restore(ctx, p) {
        const row = await loadCampaign(ctx, p.campaign_id);
        const now: any = campaignSnap(row);
        for (const [k, v] of Object.entries(p.expect ?? {})) if (!same(now[k], v)) throw changedSince();
        const before: Record<string, any> = { ...p.before };
        const payload: Record<string, any> = {};
        for (const [k, v] of Object.entries(before)) {
            if (k === "followUpMessages") payload.followUpMessages = Array.isArray(v) ? v : [];
            else if (k === "flowSettings" || k === "linkedinAccountIds") payload[k] = v == null ? null : JSON.stringify(v);
            else payload[k] = v;
        }
        await campaigns.updateCampaign(ctx.workspaceId, p.campaign_id, payload);
    },
    async template_delete(ctx, p) {
        const d = dbOf(ctx);
        const row: any = await d.queryOne(`SELECT id, usage_count, current_version FROM message_templates WHERE id = ? AND workspace_id = ? LIMIT 1`, [p.template_id, ctx.workspaceId]);
        if (!row) return;
        const used: any = await d.queryOne(`SELECT COUNT(*) AS n FROM template_usage WHERE template_id = ? AND workspace_id = ?`, [p.template_id, ctx.workspaceId]);
        if (Number(row.usage_count ?? 0) > 0 || Number(used?.n ?? 0) > 0 || Number(row.current_version ?? 1) > 1) throw changedSince();
        await d.execute(`DELETE FROM message_templates WHERE id = ? AND workspace_id = ?`, [p.template_id, ctx.workspaceId]);
        await d.execute(`DELETE FROM template_versions WHERE template_id = ? AND workspace_id = ?`, [p.template_id, ctx.workspaceId]);
        await d.execute(`DELETE FROM template_usage WHERE template_id = ? AND workspace_id = ?`, [p.template_id, ctx.workspaceId]);
        await unmarkAiCreated(db(ctx), ctx.workspaceId, "template", p.template_id);
    },
    async template_restore(ctx, p) {
        const row = await loadTemplate(ctx, p.template_id);
        if (Number(row.current_version ?? 1) !== Number(p.expect_version)) throw changedSince();
        await restoreTemplateVersion(ctx.workspaceId, p.template_id, Number(p.version), ctx.userId);
    },
};

export const COPILOT_BUILD_TOOLS: SuiteTool<any>[] = [
    createLeadSheetTool, updateLeadSheetTool, createCampaignDraftTool, updateCampaignTool, createTemplateTool, updateTemplateTool, proposeBotConfigTool, proposeBookingSetupTool,
];
export { untrusted, LINKEDIN_SOURCES };
