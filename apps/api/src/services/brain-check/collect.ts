/**
 * Everything the Brain Check reads about a workspace, in one place, every query filtered by the workspace. Reads only (never writes). A table that
 * does not exist yet (its migration is not applied) gives an empty list, never a failure. Lists are capped so a huge workspace stays cheap.
 * `fingerprintInputs` is the hash of what the checks depend on: an unchanged hash means the previous run's findings are still true.
 */
import { query, queryOne } from "@plutomis/db";
import { loadProfile, realDb, type LoadedProfile } from "../business-profile/profile.service.js";
import { getWorkspaceKeywords } from "../shared-keywords.service.js";
import { completeWorkspaceSettings, type BotSettings } from "../../lib/bot-config.js";
import { getConfigRow, rowToSettings } from "../bot/config-store.js";
import { campaignAccountIds } from "../dashboard/attention-rules.js";
import { hashOf, redactPersonal, type AskedQuestion } from "../../lib/brain-check.js";
import { iso, parseJson } from "./common.js";
import { loadSopDocs, type SopDoc } from "./sources.js";

const empty = async <T>(fn: () => Promise<T>, fallback: T): Promise<T> => {
    try {
        return await fn();
    } catch (err: any) {
        if (err?.code === "ER_NO_SUCH_TABLE" || err?.errno === 1146 || err?.code === "ER_BAD_FIELD_ERROR") return fallback;
        throw err;
    }
};
const asList = (v: unknown): any[] => {
    const p = parseJson<any>(v, null);
    return Array.isArray(p) ? p : [];
};
const text = (v: unknown) => (v === null || v === undefined ? "" : String(v));

export type DocInfo = { id: string; title: string; version: number; role: string | null; jobs: string[]; updated_at: string | null };
export type TemplateRow = { id: string; name: string; type: string | null; subject: string; message: string };
export type CampaignRow = {
    id: string; name: string; status: string; messages: { field: string; label: string; text: string }[]; follow_up_count: number; flow_settings: any; working_hours: any;
    account_ids: string[]; lead_sheet_id: string | null; selected_filters: unknown; keywords: unknown; ai_enabled: boolean; updated_at: string | null;
    schedule_timezone: string | null;
};
export type KnowledgeItem = { id: string; kind: string; title: string; body: string; amount_text: string | null; quote_allowed: boolean; enabled: boolean };
export type BotInfo = {
    hasConfig: boolean;
    settings: BotSettings;
    revision: number | null;
    overrides: { scope: "campaign"; campaign_id: string; persona: string; instructions: string }[];
    items: KnowledgeItem[];
    sources: number;
    inUse: boolean;
};
export type MeetingTypeRow = { id: string; name: string; is_active: boolean; is_bot_default: boolean; host_user_id: string | null; schedule_id: string | null; link_only_url: string | null; segment_ids: string[]; duration_min: number; version: number };
export type ScheduleRow = { id: string; user_id: string; is_default: boolean; weekly_rules: number };
export type SheetRow = { id: string; name: string; selected_filters: unknown; keywords: unknown; campaign_ids: string[] };
export type ContentInfo = {
    hasSetup: boolean;
    keywords: string[];
    icp: { summary: string; titles: string[]; industries: string[] };
    comments_use_voice: boolean;
    voice: { voice_prompt: string; system_prompt: string; forbidden_words: string; voice_tone: string; required_elements: string; sop_content: string } | null;
    feed_prompts: { id: string; ai_prompt: string }[];
};
export type DraftRow = { id: string; text: string };

export type Inputs = {
    profile: LoadedProfile;
    sopDocs: SopDoc[];
    docs: DocInfo[];
    templates: TemplateRow[];
    campaigns: CampaignRow[];
    bot: BotInfo;
    drafts: DraftRow[];
    content: ContentInfo;
    meetingTypes: MeetingTypeRow[];
    schedules: ScheduleRow[];
    sheets: SheetRow[];
    accounts: { id: string; status: string | null; name: string | null }[];
    questions: AskedQuestion[];
    settingsChangedAt: string | null;
};

const DAY = 86_400_000;

export async function collectInputs(workspaceId: string, now = Date.now()): Promise<Inputs> {
    const ws = workspaceId;
    const profile = await empty(() => loadProfile(realDb, ws), (null as unknown) as LoadedProfile);
    const sopDocs = await loadSopDocs(ws);

    const docRows = (await query(
        `SELECT d.id, d.title, d.version, d.doc_role, d.updated_at FROM docs d
          WHERE d.workspace_id = ? AND d.deleted_at IS NULL AND d.archived_at IS NULL AND d.visibility = 'workspace' ORDER BY d.updated_at DESC LIMIT 300`,
        [ws],
    )) as any[];
    const jobRows = await empty(() => query(`SELECT doc_id, job FROM doc_ai_jobs WHERE workspace_id = ?`, [ws]) as Promise<any[]>, []);
    const docs: DocInfo[] = docRows.map((d) => ({
        id: String(d.id), title: String(d.title || "Untitled"), version: Number(d.version), role: d.doc_role ?? null,
        jobs: jobRows.filter((j) => String(j.doc_id) === String(d.id)).map((j) => String(j.job)), updated_at: iso(d.updated_at),
    }));

    const templates = ((await empty(() => query(`SELECT id, name, type, subject, message FROM message_templates WHERE workspace_id = ? ORDER BY updated_at DESC LIMIT 200`, [ws]) as Promise<any[]>, [])) as any[])
        .map((t): TemplateRow => ({ id: String(t.id), name: text(t.name), type: t.type ?? null, subject: text(t.subject), message: text(t.message) }));

    const campRows = (await query(
        `SELECT id, name, status, message_template, follow_up_messages, email_follow_up_messages, inmail_subject, inmail_body, inmail_message, auto_reply_text, second_reply_text,
                ai_conversation_system_instructions, flow_settings, working_hours, linkedin_account_ids, linkedin_account_id, lead_sheet_id, selected_filters, keywords,
                enable_ai_conversation, schedule_timezone, updated_at
           FROM campaigns WHERE workspace_id = ? AND COALESCE(status, 'draft') NOT IN ('completed', 'archived', 'deleted') ORDER BY updated_at DESC LIMIT 200`,
        [ws],
    )) as any[];
    const campaigns = campRows.map((c): CampaignRow => {
        const fu = asList(c.follow_up_messages);
        const messages: CampaignRow["messages"] = [];
        const add = (field: string, label: string, v: unknown) => { const t = text(v).trim(); if (t) messages.push({ field, label, text: t }); };
        add("message_template", "Connection note", c.message_template);
        fu.forEach((m, i) => add(`follow_up_${i + 1}`, `Follow-up ${i + 1}`, typeof m === "string" ? m : m?.message));
        asList(c.email_follow_up_messages).forEach((m, i) => add(`email_follow_up_${i + 1}`, `Email follow-up ${i + 1}`, typeof m === "string" ? m : m?.message ?? m?.body));
        add("inmail_subject", "InMail subject", c.inmail_subject);
        add("inmail_body", "InMail", c.inmail_body ?? c.inmail_message);
        add("auto_reply_text", "Auto reply", c.auto_reply_text);
        add("second_reply_text", "Second reply", c.second_reply_text);
        return {
            id: String(c.id), name: text(c.name) || "Untitled campaign", status: text(c.status) || "draft", messages,
            follow_up_count: fu.filter((m) => text(typeof m === "string" ? m : m?.message).trim()).length,
            flow_settings: parseJson<any>(c.flow_settings, null), working_hours: parseJson<any>(c.working_hours, null), account_ids: campaignAccountIds(c),
            lead_sheet_id: c.lead_sheet_id ? String(c.lead_sheet_id) : null, selected_filters: c.selected_filters, keywords: c.keywords, ai_enabled: Number(c.enable_ai_conversation) === 1,
            updated_at: iso(c.updated_at), schedule_timezone: c.schedule_timezone ?? null,
            // the campaign's own AI instructions are an instruction text, checked with the bot's
            ...(text(c.ai_conversation_system_instructions).trim() ? { instructionsText: text(c.ai_conversation_system_instructions) } : {}),
        } as CampaignRow;
    });
    const campInstr = campRows.filter((c) => text(c.ai_conversation_system_instructions).trim()).map((c) => ({ id: String(c.id), text: text(c.ai_conversation_system_instructions) }));

    // the bot
    const wsRow = await empty(() => getConfigRow(ws, { scope: "workspace", campaignId: null }), null);
    const overridesRows = await empty(() => query(`SELECT campaign_id, persona, instructions FROM bot_configs WHERE workspace_id = ? AND scope = 'campaign' AND (persona IS NOT NULL OR instructions IS NOT NULL) LIMIT 200`, [ws]) as Promise<any[]>, []);
    const itemRows = await empty(() => query(
        `SELECT i.id, i.kind, i.title, i.body, i.amount_text, i.quote_allowed, COALESCE(s.enabled, 1) AS enabled
           FROM bot_knowledge_items i
           LEFT JOIN bot_knowledge_sources s ON s.workspace_id = i.workspace_id AND s.source_id = i.id AND s.source_type = i.kind
           LEFT JOIN bot_configs c ON c.id = s.config_id AND c.scope = 'workspace'
          WHERE i.workspace_id = ? AND i.scope = 'workspace' AND (s.id IS NULL OR c.id IS NOT NULL) ORDER BY i.updated_at DESC LIMIT 500`, [ws]) as Promise<any[]>, []);
    const sourceCount = Number(((await empty(() => queryOne(`SELECT COUNT(*) AS n FROM bot_knowledge_sources s JOIN bot_configs c ON c.id = s.config_id AND c.scope = 'workspace' WHERE s.workspace_id = ? AND s.enabled = 1 AND s.source_type IN ('sop_document','doc','file')`, [ws]) as Promise<any>, null)) as any)?.n ?? 0);
    const settings = completeWorkspaceSettings(wsRow ? rowToSettings(wsRow) : null);
    const bot: BotInfo = {
        hasConfig: !!wsRow, settings, sources: sourceCount, revision: wsRow ? Number(wsRow.revision) : null,
        overrides: [
            ...overridesRows.map((o) => ({ scope: "campaign" as const, campaign_id: String(o.campaign_id), persona: text(o.persona), instructions: text(o.instructions) })),
            ...campInstr.map((c) => ({ scope: "campaign" as const, campaign_id: c.id, persona: "", instructions: c.text })),
        ],
        items: itemRows.map((i): KnowledgeItem => ({ id: String(i.id), kind: String(i.kind), title: text(i.title), body: text(i.body), amount_text: i.amount_text ?? null, quote_allowed: Number(i.quote_allowed) === 1, enabled: Number(i.enabled) === 1 })),
        inUse: campaigns.some((c) => c.ai_enabled) || (!!wsRow && settings.autonomy_level !== "off"),
    };

    const drafts = ((await empty(() => query(`SELECT id, draft_text FROM bot_drafts WHERE workspace_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 100`, [ws]) as Promise<any[]>, [])) as any[])
        .map((d): DraftRow => ({ id: String(d.id), text: text(d.draft_text) }));

    // content automation
    const ca = await empty(() => queryOne(`SELECT keywords, icp, comments_use_voice FROM content_automation_settings WHERE workspace_id = ? LIMIT 1`, [ws]) as Promise<any>, null);
    const voice = await empty(() => queryOne(`SELECT voice_prompt, system_prompt, forbidden_words, voice_tone, required_elements, sop_content FROM post_content_configs WHERE workspace_id = ? AND is_active = 1 ORDER BY updated_at DESC LIMIT 1`, [ws]) as Promise<any>, null);
    const feed = await empty(() => query(`SELECT id, ai_prompt FROM feed_automation_settings WHERE workspace_id = ? AND ai_prompt IS NOT NULL LIMIT 20`, [ws]) as Promise<any[]>, []);
    const icp = parseJson<any>(ca?.icp, {});
    const content: ContentInfo = {
        hasSetup: !!ca,
        // one list: the content setup and the profile share it (services/shared-keywords.service.ts), so there is nothing left to drift
        keywords: await empty(() => getWorkspaceKeywords({ query: (sql, params) => query(sql, params) as Promise<any[]> }, ws), [] as string[]),
        icp: { summary: text(icp?.summary), titles: asList(icp?.titles).map(text), industries: asList(icp?.industries).map(text) },
        comments_use_voice: Number(ca?.comments_use_voice) === 1,
        voice: voice ? { voice_prompt: text(voice.voice_prompt), system_prompt: text(voice.system_prompt), forbidden_words: text(voice.forbidden_words), voice_tone: text(voice.voice_tone), required_elements: text(voice.required_elements), sop_content: text(voice.sop_content) } : null,
        feed_prompts: feed.map((f) => ({ id: String(f.id), ai_prompt: text(f.ai_prompt) })),
    };

    // booking
    const mtRows = await empty(() => query(`SELECT id, name, is_active, is_bot_default, host_user_id, schedule_id, link_only_url, segment_ids, duration_min, version FROM meeting_types WHERE workspace_id = ? AND deleted_at IS NULL LIMIT 100`, [ws]) as Promise<any[]>, []);
    const meetingTypes = mtRows.map((m): MeetingTypeRow => ({
        id: String(m.id), name: text(m.name), is_active: Number(m.is_active) === 1, is_bot_default: Number(m.is_bot_default) === 1, host_user_id: m.host_user_id ?? null,
        schedule_id: m.schedule_id ?? null, link_only_url: m.link_only_url ?? null, segment_ids: asList(m.segment_ids).map(String), duration_min: Number(m.duration_min), version: Number(m.version),
    }));
    const schedRows = await empty(() => query(
        `SELECT s.id, s.user_id, s.is_default, (SELECT COUNT(*) FROM availability_rules r WHERE r.workspace_id = s.workspace_id AND r.schedule_id = s.id AND r.rule_type IN ('weekly','date_open')) AS n
           FROM availability_schedules s WHERE s.workspace_id = ? LIMIT 200`, [ws]) as Promise<any[]>, []);
    const schedules = schedRows.map((s): ScheduleRow => ({ id: String(s.id), user_id: String(s.user_id), is_default: Number(s.is_default) === 1, weekly_rules: Number(s.n) }));

    const sheetRows = await empty(() => query(`SELECT id, name, selected_filters, keywords FROM lead_sheets WHERE workspace_id = ? ORDER BY updated_at DESC LIMIT 100`, [ws]) as Promise<any[]>, []);
    const sheets = sheetRows.map((s): SheetRow => ({ id: String(s.id), name: text(s.name) || "Untitled sheet", selected_filters: s.selected_filters, keywords: s.keywords, campaign_ids: campaigns.filter((c) => c.lead_sheet_id === String(s.id)).map((c) => c.id) }));

    const accounts = ((await query(`SELECT id, status, account_name FROM linkedin_accounts WHERE removed_at IS NULL AND (workspace_id = ?) LIMIT 200`, [ws])) as any[]).map((a) => ({ id: String(a.id), status: a.status ?? null, name: a.account_name ?? null }));

    // what leads asked: the bot's turns with a question, price or objection (the lead's last message is kept in the draft's context), and the questions of meeting notes
    const since = new Date(now - 90 * DAY).toISOString().replace("T", " ").replace("Z", "");
    const turnRows = await empty(() => query(
        `SELECT t.created_at, d.context_json FROM bot_turns t JOIN bot_drafts d ON d.id = t.draft_id AND d.workspace_id = t.workspace_id
          WHERE t.workspace_id = ? AND t.intent IN ('question','price','objection') AND t.created_at >= ? ORDER BY t.created_at DESC LIMIT 400`, [ws, since]) as Promise<any[]>, []);
    const questions: AskedQuestion[] = [];
    for (const r of turnRows) {
        const ctx = asList(r.context_json).filter((m) => m?.from === "lead");
        const last = ctx[ctx.length - 1];
        const t = redactPersonal(text(last?.text), 240);
        if (t.length >= 8 && /\?|^(how|what|when|where|why|who|can|do|does|is|are|will|which|could)\b/i.test(t)) questions.push({ text: t, source: "bot", at: iso(r.created_at) });
    }
    const mRows = await empty(() => query(
        `SELECT s.questions_json, s.generated_at FROM meeting_summaries s JOIN meeting_recordings r ON r.workspace_id = s.workspace_id AND r.id = s.recording_id
          WHERE s.workspace_id = ? AND r.state = 'ready' AND s.generated_at >= ? ORDER BY s.generated_at DESC LIMIT 100`, [ws, since]) as Promise<any[]>, []);
    for (const r of mRows) for (const q of asList(r.questions_json).slice(0, 15)) {
        const t = redactPersonal(text(typeof q === "string" ? q : q?.text), 240);
        if (t.length >= 8) questions.push({ text: t, source: "meeting", at: iso(r.generated_at) });
    }

    const changed = ((await empty(() => queryOne(
        `SELECT GREATEST(
            COALESCE((SELECT MAX(updated_at) FROM bot_configs WHERE workspace_id = ?), '1970-01-01'),
            COALESCE((SELECT MAX(updated_at) FROM business_profiles WHERE workspace_id = ?), '1970-01-01'),
            COALESCE((SELECT MAX(updated_at) FROM campaigns WHERE workspace_id = ?), '1970-01-01'),
            COALESCE((SELECT MAX(updated_at) FROM meeting_types WHERE workspace_id = ?), '1970-01-01')) AS at`, [ws, ws, ws, ws]) as Promise<any>, null)) as any)?.at;

    return { profile, sopDocs, docs, templates, campaigns, bot, drafts, content, meetingTypes, schedules, sheets, accounts, questions, settingsChangedAt: changed && iso(changed) !== "1970-01-01T00:00:00.000Z" ? iso(changed) : null };
}

/** The hash of everything the checks depend on. Timestamps that change without meaning (updated_at) are left out. */
export function fingerprintInputs(i: Inputs): string {
    return hashOf({
        profile: i.profile && { rev: i.profile.revision, core: i.profile.profile, seg: i.profile.segments, kw: i.profile.keywords, voice: i.profile.default_voice },
        sop: i.sopDocs.map((d) => [d.doc_id, d.version, d.role, d.jobs]),
        docs: i.docs.map((d) => [d.id, d.version, d.role, d.jobs]),
        templates: i.templates, campaigns: i.campaigns.map((c) => ({ ...c, updated_at: null })), bot: { ...i.bot, revision: i.bot.revision },
        drafts: i.drafts, content: i.content, mt: i.meetingTypes, sched: i.schedules, sheets: i.sheets, accounts: i.accounts.map((a) => [a.id, a.status]),
        q: i.questions.map((q) => [q.text, q.source]),
    });
}
