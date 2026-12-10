/**
 * Everything the next-action proposals are checked against, read from records (never from the transcript): who the attendee is and whether their
 * address was confirmed, the lead and its campaign and chat, the person's open deal and the stages it can move to, the pricing items the workspace
 * allows to be quoted (numbered, so a model names a number and the server writes the amount), the documents the bot's knowledge comes from, the
 * quote template, and the owner's voice and forbidden words.
 */
import { query, queryOne } from "@plutomis/db";
import { fromDb } from "../../booking/common.js";
import { effectiveValues } from "../../../lib/bot-config.js";
import type { OwnerVoice } from "../../../lib/bot-prompt.js";
import { loadOwnerVoice } from "../../bot/voice.service.js";
import { loadEffective } from "../../bot/config.service.js";
import { listPipelines } from "../../crm/deals.service.js";
import { listDefinitions } from "../../crm/properties.service.js";
import { normalizeActionSettings, type ActionSettings } from "../../../lib/meeting-note-actions.js";

export type QuotableItem = { ref: number; id: string; title: string; amount_text: string; body: string };
export type StageInfo = { id: string; name: string };
export type DealInfo = { id: string; title: string; stage_id: string; stage_name: string | null; pipeline_id: string; expected_close: string | null };
export type DocInfo = { id: string; title: string };
export type PropDef = { id: string; label: string; data_type: string };

export type ActionContext = {
    workspaceId: string;
    note: { id: string; title: string | null; created_by: string; lead_id: string | null; person_id: string | null; booking_id: string | null; started_at: number; duration_ms: number };
    booking: { id: string; meeting_type_id: string; host_user_id: string; attendee_name: string; attendee_email: string | null; email_confirmed: boolean; timezone: string; starts_at: number; status: string } | null;
    lead: { id: string; name: string | null; campaign_id: string | null; chat_id: string | null; assigned_account_id: string | null } | null;
    person: { id: string; full_name: string } | null;
    deals: DealInfo[];
    openStages: StageInfo[];
    quotable: QuotableItem[];
    knowledgeDocs: DocInfo[];
    quoteTemplate: DocInfo | null;
    personProps: PropDef[];
    voice: OwnerVoice | null;
    personaMode: "assistant" | "me";
    bannedTopics: string[];
    settings: ActionSettings;
};

export async function loadActionSettings(workspaceId: string): Promise<ActionSettings> {
    const row = await queryOne<any>(`SELECT actions_json FROM meeting_notes_settings WHERE workspace_id = ?`, [workspaceId]);
    let raw: unknown = null;
    try {
        raw = row?.actions_json ? JSON.parse(row.actions_json) : null;
    } catch {
        raw = null;
    }
    return normalizeActionSettings(raw);
}

export async function loadActionContext(workspaceId: string, noteId: string): Promise<ActionContext | null> {
    const note = await queryOne<any>(`SELECT id, title, created_by, lead_id, person_id, booking_id, started_at, duration_ms FROM meeting_recordings WHERE workspace_id = ? AND id = ?`, [workspaceId, noteId]);
    if (!note) return null;
    return buildActionContext(workspaceId, note);
}

/** What `buildActionContext` needs of the record the proposals hang on: a meeting note, or (playbooks) a stand-in made of a lead, person and booking. */
export type ContextSubject = { id: string; deal_id?: string | null; title: string | null; created_by: string; lead_id: string | null; person_id: string | null; booking_id: string | null; started_at: unknown; duration_ms: number | string | null };

export async function buildActionContext(workspaceId: string, note: ContextSubject): Promise<ActionContext> {
    const [b, settings] = await Promise.all([
        note.booking_id
            ? queryOne<any>(`SELECT id, meeting_type_id, host_user_id, attendee_name, attendee_email, attendee_email_confirmed, attendee_timezone, starts_at, status, lead_id, person_id FROM bookings WHERE workspace_id = ? AND id = ?`, [workspaceId, note.booking_id])
            : null,
        loadActionSettings(workspaceId),
    ]);
    const leadId: string | null = note.lead_id ?? b?.lead_id ?? null;
    const lead = leadId ? await queryOne<any>(`SELECT id, name, campaign_id, chat_id, assigned_account_id, person_id FROM leads WHERE workspace_id = ? AND id = ?`, [workspaceId, leadId]) : null;
    const personId: string | null = note.person_id ?? b?.person_id ?? lead?.person_id ?? null;
    const person = personId ? await queryOne<any>(`SELECT id, full_name FROM people WHERE workspace_id = ? AND id = ? AND merged_into IS NULL`, [workspaceId, personId]) : null;

    const crm = { workspaceId, userId: note.created_by, role: "member" };
    const [pipelines, dealRows, defs, voice] = await Promise.all([
        listPipelines(crm).catch(() => []),
        // a deal named by the caller (playbooks: the deal an event is about, open or closed) comes first, then the person's open deals
        (async () => {
            const forced = note.deal_id ? await queryOne<any>(`SELECT id, title, stage_id, pipeline_id, expected_close FROM deals WHERE workspace_id = ? AND id = ?`, [workspaceId, note.deal_id]) : null;
            const open = person
                ? await query<any>(`SELECT id, title, stage_id, pipeline_id, expected_close FROM deals WHERE workspace_id = ? AND person_id = ? AND status = 'open' ORDER BY updated_at DESC LIMIT 5`, [workspaceId, person.id])
                : ([] as any[]);
            return forced ? [forced, ...open.filter((d) => d.id !== forced.id)] : open;
        })(),
        listDefinitions(workspaceId, "person").catch(() => []),
        loadOwnerVoice(workspaceId).catch(() => null),
    ]);
    const stageName = new Map(pipelines.flatMap((p) => p.stages.map((s) => [s.id, s.name] as const)));
    const deals: DealInfo[] = dealRows.map((d) => ({
        id: d.id, title: d.title, stage_id: d.stage_id, stage_name: stageName.get(d.stage_id) ?? null, pipeline_id: d.pipeline_id,
        expected_close: d.expected_close ? new Date(d.expected_close).toISOString().slice(0, 10) : null,
    }));
    const pipeline = pipelines.find((p) => p.id === deals[0]?.pipeline_id) ?? pipelines.find((p) => p.is_default) ?? pipelines[0];
    const openStages = (pipeline?.stages ?? []).filter((s) => s.kind === "open").map((s) => ({ id: s.id, name: s.name }));

    // knowledge: the same effective set the bot reads (workspace, campaign, inheritance), pricing only when the policy allows quoting
    let quotable: QuotableItem[] = [];
    let knowledgeDocs: DocInfo[] = [];
    let personaMode: "assistant" | "me" = "assistant";
    let bannedTopics: string[] = [];
    try {
        const loaded = await loadEffective(workspaceId, lead?.campaign_id ?? null, "published");
        const values = effectiveValues(loaded.fields);
        personaMode = values.persona_mode === "me" ? "me" : "assistant";
        bannedTopics = Array.isArray(values.banned_topics) ? values.banned_topics.map(String) : [];
        if (values.pricing_policy === "quote_allowed") {
            const ids = loaded.sources.filter((s) => s.source_type === "pricing_item" && s.classification === "shareable").map((s) => s.source_id);
            if (ids.length) {
                const rows = await query<any>(
                    `SELECT id, title, body, amount_text FROM bot_knowledge_items WHERE workspace_id = ? AND kind = 'pricing_item' AND quote_allowed = 1 AND amount_text IS NOT NULL AND amount_text <> '' AND id IN (${ids.map(() => "?").join(",")}) ORDER BY title LIMIT 40`,
                    [workspaceId, ...ids.slice(0, 200)],
                );
                quotable = rows.map((r, i) => ({ ref: i + 1, id: r.id, title: String(r.title), amount_text: String(r.amount_text), body: String(r.body ?? "") }));
            }
        }
        const docIds = loaded.sources.filter((s) => s.source_type === "doc").map((s) => s.source_id);
        if (docIds.length) {
            const rows = await query<any>(`SELECT id, title FROM docs WHERE workspace_id = ? AND deleted_at IS NULL AND archived_at IS NULL AND visibility = 'workspace' AND id IN (${docIds.map(() => "?").join(",")}) LIMIT 8`, [workspaceId, ...docIds.slice(0, 50)]);
            knowledgeDocs = rows.map((r) => ({ id: r.id, title: String(r.title || "Untitled") }));
        }
    } catch {
        /* no bot configuration for this campaign: nothing is quotable and there are no knowledge documents */
    }
    const tpl = await queryOne<any>(
        `SELECT id, title FROM docs WHERE workspace_id = ? AND deleted_at IS NULL AND archived_at IS NULL AND visibility = 'workspace' AND LOWER(title) LIKE '%quote template%' ORDER BY updated_at DESC LIMIT 1`,
        [workspaceId],
    );
    return {
        workspaceId,
        note: { id: note.id, title: note.title ?? null, created_by: note.created_by, lead_id: lead?.id ?? null, person_id: person?.id ?? null, booking_id: b?.id ?? null, started_at: fromDb(note.started_at), duration_ms: Number(note.duration_ms ?? 0) },
        booking: b
            ? { id: b.id, meeting_type_id: b.meeting_type_id, host_user_id: b.host_user_id, attendee_name: b.attendee_name, attendee_email: b.attendee_email ?? null, email_confirmed: Number(b.attendee_email_confirmed) === 1 && !!b.attendee_email, timezone: b.attendee_timezone || "UTC", starts_at: fromDb(b.starts_at), status: b.status }
            : null,
        lead: lead ? { id: lead.id, name: lead.name ?? null, campaign_id: lead.campaign_id ?? null, chat_id: lead.chat_id ?? null, assigned_account_id: lead.assigned_account_id ?? null } : null,
        person: person ? { id: person.id, full_name: person.full_name } : null,
        deals,
        openStages,
        quotable,
        knowledgeDocs,
        quoteTemplate: tpl ? { id: tpl.id, title: String(tpl.title) } : null,
        personProps: defs.filter((d) => d.agent_writable && !d.is_multi && (d.data_type === "text" || d.data_type === "number")).map((d) => ({ id: d.id, label: d.label, data_type: d.data_type })),
        voice,
        personaMode,
        bannedTopics,
        settings,
    };
}
