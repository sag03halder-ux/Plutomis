/**
 * The step after the summary: one separate model call turns the brief and the transcript into proposed next actions. The transcript is untrusted
 * and quoted; the reply is a JSON object that is validated proposal by proposal (lib/meeting-note-actions.ts) and then turned into stored actions
 * by materialize.ts, which fills recipients, ids, dates and prices from records. Only undecided proposals are replaced when it runs again, a decided
 * one (executed or skipped) is never proposed twice (unique dedupe key). Nothing here sends, books, quotes or edits a document.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import type { LlmFn } from "../../bot/llm.js";
import { buildActionsMessages, parseProposals, ACTION_KINDS, type ActionKind } from "../../../lib/meeting-note-actions.js";
import { clipTranscriptForPrompt, transcriptToText, type TranscriptSegment } from "../../../lib/meeting-notes.js";
import { loadActionContext } from "./context.js";
import { liveNotes } from "../../live/events.js";
import { materialize, type Stored } from "./materialize.js";
import { ACTIONS_LIMITS } from "./view.js";

export type GenerateDeps = { llm: LlmFn; now?: () => number };
export type GenerateResult = { status: "ready" | "failed" | "skipped"; created: number; dropped: number; auto?: { executed: number; failed: number } };

async function ask(llm: LlmFn, messages: ReturnType<typeof buildActionsMessages>, allowed: readonly ActionKind[], userId: string | null) {
    let convo = messages as { role: "system" | "user" | "assistant"; content: string }[];
    for (let attempt = 0; attempt < 2; attempt++) {
        const res = await llm({ role: "writer", messages: convo, temperature: 0.2, maxTokens: 3000, userId, sessionId: null });
        const parsed = parseProposals(res.text, allowed);
        if (parsed) return parsed;
        convo = [...messages, { role: "assistant", content: res.text.slice(0, 4000) }, { role: "user", content: 'That was not a JSON object of the form { "actions": [ ... ] }. Reply with the JSON object only.' }];
    }
    return null;
}

export async function generateActions(workspaceId: string, noteId: string, deps: GenerateDeps, log?: any): Promise<GenerateResult> {
    const now = (deps.now ?? Date.now)();
    const sum = await queryOne<any>(
        `SELECT s.brief_json, s.actions_gen_count FROM meeting_summaries s JOIN meeting_recordings r ON r.workspace_id = s.workspace_id AND r.id = s.recording_id WHERE s.workspace_id = ? AND s.recording_id = ? AND r.state = 'ready'`,
        [workspaceId, noteId],
    );
    if (!sum?.brief_json) return { status: "skipped", created: 0, dropped: 0 };
    if (Number(sum.actions_gen_count ?? 0) >= ACTIONS_LIMITS.maxGenerationsPerNote) {
        await execute(`UPDATE meeting_summaries SET actions_state = 'ready' WHERE workspace_id = ? AND recording_id = ? AND actions_state = 'pending'`, [workspaceId, noteId]);
        return { status: "skipped", created: 0, dropped: 0 };
    }
    const c = await loadActionContext(workspaceId, noteId);
    if (!c) return { status: "skipped", created: 0, dropped: 0 };
    const allowed = ACTION_KINDS.filter((k) => c.settings[k] !== "off");
    const done = async (state: "ready" | "failed") => {
        await execute(`UPDATE meeting_summaries SET actions_state = ?, actions_generated_at = NOW(3), actions_gen_count = actions_gen_count + 1 WHERE workspace_id = ? AND recording_id = ?`, [state, workspaceId, noteId]);
        void liveNotes(workspaceId, noteId, state === "ready" ? "ready" : "needs_you", log); // Live Activity (no-op unless LIVE_ACTIVITIES_ENABLED)
    };
    try {
        if (allowed.length === 0) {
            await execute(`DELETE FROM meeting_note_actions WHERE workspace_id = ? AND note_id = ? AND status = 'proposed'`, [workspaceId, noteId]);
            await done("ready");
            return { status: "ready", created: 0, dropped: 0 };
        }
        const rows = await query<any>(`SELECT start_ms, end_ms, channel, text FROM meeting_transcripts WHERE workspace_id = ? AND recording_id = ? ORDER BY seq`, [workspaceId, noteId]);
        const segments: TranscriptSegment[] = rows.map((r) => ({ start_ms: Number(r.start_ms), end_ms: Number(r.end_ms), channel: r.channel, text: r.text }));
        const durationMs = Math.max(c.note.duration_ms, segments.length ? segments[segments.length - 1].end_ms : 0);
        const messages = buildActionsMessages({
            allowedKinds: allowed,
            attendee: c.booking?.attendee_name ?? c.lead?.name ?? null,
            startedAt: new Date(c.note.started_at).toISOString(),
            dealTitle: c.deals[0]?.title ?? null,
            stages: c.openStages.map((s) => s.name),
            pricing: c.quotable.map((q) => ({ ref: q.ref, name: q.title })),
            voice: c.personaMode === "me" ? c.voice : c.voice ? { prompt: null, tone: null, audience: null, forbiddenWords: c.voice.forbiddenWords } : null,
            persona: null,
            briefJson: String(sum.brief_json).slice(0, 14_000),
            transcriptText: clipTranscriptForPrompt(transcriptToText(segments), 60_000, 15_000),
        });
        const parsed = await ask(deps.llm, messages, allowed, c.note.created_by);
        if (!parsed) {
            await done("failed");
            return { status: "failed", created: 0, dropped: 0 };
        }
        const stored: Stored[] = [];
        let dropped = parsed.dropped.length;
        const seen = new Set<string>();
        for (const p of parsed.proposals) {
            const out = await materialize(p, c, { now, durationMs });
            if ("drop" in out) {
                dropped++;
                continue;
            }
            if (seen.has(out.dedupe)) {
                dropped++;
                continue;
            }
            seen.add(out.dedupe);
            stored.push(out);
        }
        // only undecided proposals are replaced; a decided one keeps its dedupe key, so the same thing is not proposed twice
        await execute(`DELETE FROM meeting_note_actions WHERE workspace_id = ? AND note_id = ? AND status = 'proposed'`, [workspaceId, noteId]);
        let created = 0;
        const deal = c.deals[0]?.id ?? null;
        for (const s of stored) {
            const res = await execute(
                `INSERT IGNORE INTO meeting_note_actions (id, workspace_id, note_id, kind, status, title, payload_json, evidence_json, flags_json, confidence, dedupe_key, lead_id, person_id, booking_id, deal_id)
                 VALUES (?, ?, ?, ?, 'proposed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [randomUUID(), workspaceId, noteId, s.kind, s.title.slice(0, 255), JSON.stringify(s.payload), JSON.stringify(s.evidence.map((ms) => ({ ms }))), s.flags.length ? JSON.stringify(s.flags) : null, s.confidence, s.dedupe, c.note.lead_id, c.note.person_id, c.note.booking_id, deal],
            );
            created += res.affectedRows ?? 0;
        }
        await done("ready");
        const result: GenerateResult = { status: "ready", created, dropped };
        if (c.settings.task === "auto" && created > 0) {
            const { runAutomaticTasks } = await import("./execute.js");
            result.auto = await runAutomaticTasks(workspaceId, noteId, c.note.created_by, log);
        }
        return result;
    } catch (err: any) {
        log?.warn?.({ recordingId: noteId, kind: err?.name }, "[meeting-notes] next actions failed");
        await done("failed").catch(() => undefined);
        return { status: "failed", created: 0, dropped: 0 };
    }
}

export async function runActionsJob(data: { recording_id: string; workspace_id: string }, deps: GenerateDeps, log?: any) {
    return generateActions(data.workspace_id, data.recording_id, deps, log);
}
