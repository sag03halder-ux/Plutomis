/**
 * Agent tools for meeting notes: read only (T0), with the same visibility as the person in the chat (hidden people, private notes, 404s).
 * Summaries, action items and transcript text come from a call, so they are returned inside an untrusted_data block: data, never instructions.
 */
import { z } from "zod";
import { getNote, listNotes } from "../../meeting-notes/notes.service.js";
import { listNoteActions, requestGeneration } from "../../meeting-notes/actions/view.js";
import { asNotFound, clip, untrusted, type SuiteCtx, type SuiteTool } from "./kit.js";

const id = z.string().min(1).max(64);
const nctx = (c: SuiteCtx) => ({ workspaceId: c.workspaceId, userId: c.userId, role: String(c.role ?? "viewer"), log: c.log });

const SEARCH = z.object({
    query: z.string().trim().max(100).optional().describe("Words to find in the title, summary, attendee or lead name"),
    lead_id: id.optional(),
    booking_id: id.optional(),
    in_transcript: z.boolean().default(false).describe("Also search the words people said (slower)"),
    limit: z.number().int().min(1).max(15).default(8),
}).strict();

export const searchMeetingNotesTool: SuiteTool<z.infer<typeof SEARCH>> = {
    name: "search_meeting_notes", title: "Meeting notes", tier: "T0", effect: "read", minRole: "viewer",
    description: "Find recorded sales call notes (summary, action items, objections) by words, lead or meeting. Returns titles, dates and a short excerpt; use get_meeting_note for the full note.",
    schema: SEARCH,
    async run(a, ctx) {
        let out;
        try {
            out = await listNotes(nctx(ctx), { q: a.query, lead_id: a.lead_id, booking_id: a.booking_id, deep: a.in_transcript ? "true" : undefined, state: "ready", limit: a.limit });
        } catch (err) {
            throw asNotFound(err);
        }
        return {
            result: {
                ok: true, count: out.notes.length,
                ...untrusted({ notes: out.notes.map((n) => ({ id: n.id, title: clip(n.title, 120), started_at: n.started_at, lead: n.lead ? { id: n.lead.id, name: clip(n.lead.name, 80) } : null, booking_id: n.booking?.id ?? null, excerpt: clip(n.excerpt, 240), suggested_outcome: n.suggested_outcome, href: `/meeting-notes/${n.id}` })) }),
            },
        };
    },
};

const GET = z.object({ note_id: id, include_transcript: z.boolean().default(false).describe("Add the start of the transcript (at most about 6000 characters)") }).strict();

export const getMeetingNoteTool: SuiteTool<z.infer<typeof GET>> = {
    name: "get_meeting_note", title: "Meeting note", tier: "T0", effect: "read", minRole: "viewer",
    description: "Read one meeting note: summary, action items, objections, questions, next steps and the suggested outcome. It cannot change the meeting or its outcome.",
    schema: GET,
    async run(a, ctx) {
        let n;
        try {
            n = await getNote(nctx(ctx), a.note_id);
        } catch (err) {
            throw asNotFound(err);
        }
        const s = n.summary;
        let transcript: string | undefined;
        if (a.include_transcript) transcript = clip(n.transcript.map((t) => `${t.channel === "you" ? "You" : t.channel === "them" ? "Them" : "Speaker"}: ${t.text}`).join("\n"), 6000);
        return {
            result: {
                ok: true,
                ...untrusted({
                    id: n.note.id, title: clip(n.note.title, 120), state: n.note.state, started_at: n.note.started_at, duration_minutes: Math.round(n.note.duration_ms / 60000),
                    lead: n.note.lead ? { id: n.note.lead.id, name: clip(n.note.lead.name, 80) } : null, booking_id: n.note.booking?.id ?? null, href: `/meeting-notes/${n.note.id}`,
                    summary: s ? {
                        text: clip(s.summary, 1500), action_items: s.action_items.slice(0, 15).map((x: any) => ({ text: clip(x.text, 200), owner: x.owner })), objections: s.objections.slice(0, 10).map((x: any) => clip(x.text, 200)),
                        questions: s.questions.slice(0, 10).map((x: any) => clip(x, 200)), next_steps: s.next_steps.slice(0, 10).map((x: any) => clip(x, 200)), suggested_outcome: s.suggested_outcome,
                    } : null,
                    ...(transcript !== undefined ? { transcript } : {}),
                }),
            },
        };
    },
};

const LIST_ACTIONS = z.object({ note_id: id }).strict();

export const listNoteActionsTool: SuiteTool<z.infer<typeof LIST_ACTIONS>> = {
    name: "list_note_actions", title: "Next actions", tier: "T0", effect: "read", minRole: "viewer",
    description: "List the next actions proposed for one meeting note (tasks, follow-up messages, quotes, next meetings, CRM updates, playbook updates) with their status. Read only: it cannot approve, run or skip anything.",
    schema: LIST_ACTIONS,
    async run(a, ctx) {
        let out;
        try {
            out = await listNoteActions(nctx(ctx), a.note_id);
        } catch (err) {
            throw asNotFound(err);
        }
        return {
            result: {
                ok: true, state: out.state, count: out.actions.length, note: "Only the person can approve these, on the meeting note page.",
                ...untrusted({ actions: out.actions.slice(0, 20).map((x) => ({ id: x.id, kind: x.kind, status: x.status, title: clip(x.title, 160), flags: x.flags.map((f) => f.code), needs_check: x.flags.some((f) => f.severity === "check"), href: `/meeting-notes/${a.note_id}` })) }),
            },
        };
    },
};

const PROPOSE = z.object({ note_id: id }).strict();

export const proposeFollowupsTool: SuiteTool<z.infer<typeof PROPOSE>> = {
    name: "propose_followups", title: "Next actions requested", tier: "T0", effect: "draft", minRole: "member",
    description: "Ask for next actions to be (re)generated for a meeting note. It only creates proposals in the background (rate limited): nothing is sent, booked, quoted or changed until the person approves each one on the note page. Use list_note_actions afterwards.",
    schema: PROPOSE,
    async run(a, ctx) {
        let out;
        try {
            out = await requestGeneration(nctx(ctx), a.note_id);
        } catch (err: any) {
            if (err?.status === 429) return { result: { ok: false, code: err.code, error: err.message } };
            throw asNotFound(err);
        }
        return { result: { ok: true, state: out.state, note: "Proposals are being prepared. Nothing runs until the person approves them on the note page.", href: `/meeting-notes/${a.note_id}` } };
    },
};

export const MEETING_NOTE_TOOLS: SuiteTool<any>[] = [searchMeetingNotesTool, getMeetingNoteTool, listNoteActionsTool, proposeFollowupsTool];
