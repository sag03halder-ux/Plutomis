/**
 * Where learning signals come from: data the app already has. Each collector reads one source for a window of days, redacts what it keeps (lib/learning.ts:
 * redactSignalText, with the names of the people the record is about) and returns drafts of signals: a short redacted paraphrase, a count, first and last seen
 * and the ids of the internal records as evidence. Nothing is written here and no model is called.
 *
 *   meeting_notes   objections (with a redacted sample of the answer) and questions the other side asked, from meeting summaries
 *   bot_turns       what leads asked or objected to in conversations the reply bot handled (the lead's last message of the turn, redacted)
 *   draft_edits     drafts a person edited heavily before sending: the phrases removed and added are "what the SOP did not know"
 *   handoffs        why the bot handed conversations to a person
 *   lost_deals      the reasons deals were lost
 *   outcomes        which conversation outcomes followed which kind of lead message (statistics, context only)
 *   coverage        questions that no SOP passage or knowledge item answers
 */
import { query } from "@plutomis/db";
import { jaccard, rankCoverageGaps, tokenSet, type AskedQuestion } from "../../lib/brain-check.js";
import {
    LEARNING_DEFAULTS, contentFingerprint, idFingerprint, isHeavyEdit, leaksPersonalData, redactSignalText, usablePhrases, wordDiff, type SignalKind,
} from "../../lib/learning.js";
import { HANDOFF_REASONS } from "../bot/handoffs.service.js";
import { loadSopDocs } from "../brain-check/sources.js";
import { dbTime, iso, parseJson } from "./common.js";

export type SignalDraft = {
    kind: SignalKind;
    fingerprint: string;
    summary: string;
    count: number;
    first_seen_at: string;
    last_seen_at: string;
    evidence: string[];
    meta: Record<string, unknown>;
};

type Acc = { kind: SignalKind; fingerprint: string; summary: string; refs: Set<string>; first: number; last: number; meta: Record<string, unknown> };
const asMs = (v: unknown, fallback: number) => {
    const t = iso(v);
    return t ? Date.parse(t) : fallback;
};

/** Collects drafts by fingerprint: the same idea seen in several records is one signal with several evidence refs. */
class Bucket {
    private m = new Map<string, Acc>();
    add(kind: SignalKind, fp: string, summary: string, ref: string, at: number, meta: Record<string, unknown> = {}) {
        if (!summary || leaksPersonalData(summary)) return;
        const cur = this.m.get(fp);
        if (!cur) this.m.set(fp, { kind, fingerprint: fp, summary, refs: new Set([ref]), first: at, last: at, meta });
        else {
            cur.refs.add(ref);
            cur.first = Math.min(cur.first, at);
            cur.last = Math.max(cur.last, at);
            if (summary.length > cur.summary.length && summary.length <= 300) cur.summary = summary;
            for (const [k, v] of Object.entries(meta)) if (Array.isArray(v) && Array.isArray(cur.meta[k])) cur.meta[k] = [...new Set([...(cur.meta[k] as unknown[]), ...v])].slice(0, 3); else if (!(k in cur.meta)) cur.meta[k] = v;
        }
    }
    drafts(): SignalDraft[] {
        return [...this.m.values()].map((a) => ({
            kind: a.kind, fingerprint: a.fingerprint, summary: a.summary, count: a.refs.size,
            first_seen_at: new Date(a.first).toISOString(), last_seen_at: new Date(a.last).toISOString(),
            evidence: [...a.refs].slice(0, LEARNING_DEFAULTS.max_evidence_refs), meta: a.meta,
        }));
    }
}

const namesOf = (r: { lead_name?: unknown; lead_first?: unknown; lead_last?: unknown; person_name?: unknown }) =>
    [r.lead_name, r.lead_first, r.lead_last, r.person_name].map((x) => (x ? String(x) : "")).filter(Boolean);

export type CollectOpts = { now?: number; windowDays?: number };
const since = (o: CollectOpts) => dbTime((o.now ?? Date.now()) - (o.windowDays ?? LEARNING_DEFAULTS.window_days) * 86_400_000);

/** Objections and questions, from meeting summaries and from the lead messages of bot turns. Grouped by similar wording. */
export async function collectAsked(ws: string, o: CollectOpts = {}): Promise<{ drafts: SignalDraft[]; questions: AskedQuestion[] }> {
    const from = since(o);
    const now = o.now ?? Date.now();
    const items: { kind: "objection" | "question"; text: string; ref: string; at: number; answer: string | null }[] = [];

    const meetings = (await query(
        `SELECT s.recording_id, s.objections_json, s.questions_json, s.generated_at, l.name AS lead_name, l.first_name AS lead_first, l.last_name AS lead_last, p.full_name AS person_name
           FROM meeting_summaries s
           JOIN meeting_recordings r ON r.workspace_id = s.workspace_id AND r.id = s.recording_id AND r.state = 'ready'
           LEFT JOIN leads l ON l.workspace_id = r.workspace_id AND l.id = r.lead_id
           LEFT JOIN people p ON p.workspace_id = r.workspace_id AND p.id = r.person_id
          WHERE s.workspace_id = ? AND s.generated_at >= ? ORDER BY s.generated_at DESC LIMIT 300`,
        [ws, from],
    ).catch(() => [])) as any[];
    for (const r of meetings) {
        const names = namesOf(r);
        const at = asMs(r.generated_at, now);
        for (const x of parseJson<any[]>(r.objections_json, []).slice(0, 12)) {
            const text = redactSignalText(typeof x === "string" ? x : x?.text, { names, max: 240 });
            if (text.length >= 8) items.push({ kind: "objection", text, ref: `meeting:${r.recording_id}`, at, answer: x?.response ? redactSignalText(x.response, { names, max: 240 }) : null });
        }
        for (const x of parseJson<any[]>(r.questions_json, []).slice(0, 15)) {
            const text = redactSignalText(typeof x === "string" ? x : x?.text, { names, max: 240 });
            if (text.length >= 8) items.push({ kind: "question", text, ref: `meeting:${r.recording_id}`, at, answer: null });
        }
    }

    const turns = (await query(
        `SELECT t.id, t.intent, t.created_at, d.context_json, l.name AS lead_name, l.first_name AS lead_first, l.last_name AS lead_last
           FROM bot_turns t
           JOIN bot_drafts d ON d.workspace_id = t.workspace_id AND d.id = t.draft_id
           LEFT JOIN leads l ON l.workspace_id = t.workspace_id AND l.id = t.lead_id
          WHERE t.workspace_id = ? AND t.intent IN ('question','price','objection') AND t.created_at >= ? ORDER BY t.created_at DESC LIMIT 600`,
        [ws, from],
    ).catch(() => [])) as any[];
    for (const r of turns) {
        const last = parseJson<any[]>(r.context_json, []).filter((m) => m?.from === "lead").pop();
        const text = redactSignalText(last?.text, { names: namesOf(r), max: 240 });
        if (text.length < 8) continue;
        const kind = r.intent === "objection" ? "objection" : "question";
        if (kind === "question" && !/\?|^(how|what|when|where|why|who|can|do|does|is|are|will|which|could|would)\b/i.test(text)) continue;
        items.push({ kind, text, ref: `turn:${r.id}`, at: asMs(r.created_at, now), answer: null });
    }

    const drafts: SignalDraft[] = [];
    const questions: AskedQuestion[] = [];
    for (const kind of ["objection", "question"] as const) {
        // group similar wording so "how much is it" and "what does it cost" count together; the longest wording represents the group
        const groups: { text: string; tokens: Set<string>; members: typeof items }[] = [];
        // a group is compared by the words of its first member, so a growing group does not drift away from the wording that started it
        for (const i of items.filter((x) => x.kind === kind)) {
            // the markers redaction leaves ([name], [email]) say nothing about the topic, so they are not compared
            const tokens = tokenSet(i.text.replace(/\[[a-z]+\]/g, " "));
            if (tokens.size < 2) continue;
            const g = groups.find((x) => jaccard(x.tokens, tokens) >= 0.5);
            if (g) {
                g.members.push(i);
                if (i.text.length > g.text.length) g.text = i.text;
            } else groups.push({ text: i.text, tokens, members: [i] });
        }
        const bucket = new Bucket();
        for (const g of groups) {
            const fp = contentFingerprint(kind, g.text);
            for (const m of g.members) bucket.add(kind, fp, g.text, m.ref, m.at, m.answer ? { answers: [m.answer] } : {});
        }
        drafts.push(...bucket.drafts());
    }
    for (const i of items.filter((x) => x.kind === "question")) questions.push({ text: i.text, source: i.ref.startsWith("meeting:") ? "meeting" : "bot", at: new Date(i.at).toISOString() });
    return { drafts, questions };
}

/** Drafts a person edited heavily before sending: what they removed and what they added. */
export async function collectDraftEdits(ws: string, o: CollectOpts = {}): Promise<SignalDraft[]> {
    const rows = (await query(
        `SELECT d.id, d.draft_text, d.final_text, d.decided_at, l.name AS lead_name, l.first_name AS lead_first, l.last_name AS lead_last
           FROM bot_drafts d LEFT JOIN leads l ON l.workspace_id = d.workspace_id AND l.id = d.lead_id
          WHERE d.workspace_id = ? AND d.status = 'edited_sent' AND d.final_text IS NOT NULL AND d.decided_at >= ? ORDER BY d.decided_at DESC LIMIT 500`,
        [ws, since(o)],
    ).catch(() => [])) as any[];
    const bucket = new Bucket();
    for (const r of rows) {
        const names = namesOf(r);
        const before = redactSignalText(r.draft_text, { names, max: 1500 });
        const after = redactSignalText(r.final_text, { names, max: 1500 });
        const diff = wordDiff(before, after);
        if (!isHeavyEdit(diff)) continue;
        const at = asMs(r.decided_at, o.now ?? Date.now());
        for (const phrase of usablePhrases(diff.removed).slice(0, 4)) bucket.add("draft_removed", contentFingerprint("draft_removed", phrase), `People removed: "${phrase}"`, `draft:${r.id}`, at, { phrases: [phrase] });
        for (const phrase of usablePhrases(diff.added).slice(0, 4)) bucket.add("draft_added", contentFingerprint("draft_added", phrase), `People added: "${phrase}"`, `draft:${r.id}`, at, { phrases: [phrase] });
    }
    return bucket.drafts();
}

export async function collectHandoffs(ws: string, o: CollectOpts = {}): Promise<SignalDraft[]> {
    const rows = (await query(`SELECT id, reason, created_at FROM bot_handoffs WHERE workspace_id = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 1000`, [ws, since(o)]).catch(() => [])) as any[];
    const bucket = new Bucket();
    for (const r of rows) {
        const label = HANDOFF_REASONS[String(r.reason)] ?? String(r.reason).replace(/_/g, " ");
        bucket.add("handoff_reason", idFingerprint("handoff", r.reason), `The bot handed over: ${label}`, `handoff:${r.id}`, asMs(r.created_at, o.now ?? Date.now()), { reason: String(r.reason) });
    }
    return bucket.drafts();
}

export async function collectLostDeals(ws: string, o: CollectOpts = {}): Promise<SignalDraft[]> {
    const rows = (await query(
        `SELECT d.id, d.lost_reason, d.closed_at, p.full_name AS person_name, p.first_name AS lead_first
           FROM deals d LEFT JOIN people p ON p.workspace_id = d.workspace_id AND p.id = d.person_id
          WHERE d.workspace_id = ? AND d.status = 'lost' AND d.lost_reason IS NOT NULL AND d.lost_reason <> '' AND d.closed_at >= ? ORDER BY d.closed_at DESC LIMIT 500`,
        [ws, since(o)],
    ).catch(() => [])) as any[];
    const bucket = new Bucket();
    for (const r of rows) {
        const text = redactSignalText(r.lost_reason, { names: namesOf(r), max: 200 });
        if (text.length >= 4) bucket.add("lost_reason", contentFingerprint("lost_reason", text), `Deal lost: ${text}`, `deal:${r.id}`, asMs(r.closed_at, o.now ?? Date.now()));
    }
    return bucket.drafts();
}

const END_LABEL: Record<string, string> = { booked: "a booked meeting", do_not_contact: "a stop request", handed_off: "a handoff to a person", closed_won: "a won deal", closed_lost: "a lost deal" };
export async function collectOutcomes(ws: string, o: CollectOpts = {}): Promise<SignalDraft[]> {
    const rows = (await query(
        `SELECT t.intent, s.state, COUNT(DISTINCT t.lead_id) AS n, MIN(t.created_at) AS first_at, MAX(t.created_at) AS last_at
           FROM bot_turns t JOIN bot_conversation_state s ON s.workspace_id = t.workspace_id AND s.lead_id = t.lead_id
          WHERE t.workspace_id = ? AND t.created_at >= ? AND t.intent IS NOT NULL AND s.state IN ('booked','do_not_contact','handed_off','closed_won','closed_lost')
          GROUP BY t.intent, s.state`,
        [ws, since(o)],
    ).catch(() => [])) as any[];
    const out: SignalDraft[] = [];
    for (const r of rows) {
        const n = Number(r.n);
        if (!n) continue;
        out.push({
            kind: "outcome_pattern", fingerprint: idFingerprint("outcome", r.intent, r.state), count: n,
            summary: `${n} conversation${n === 1 ? "" : "s"} with a "${r.intent}" message ended as ${END_LABEL[String(r.state)] ?? r.state}`,
            first_seen_at: iso(r.first_at) ?? new Date().toISOString(), last_seen_at: iso(r.last_at) ?? new Date().toISOString(), evidence: [], meta: { intent: String(r.intent), state: String(r.state) },
        });
    }
    return out;
}

/** Questions that no SOP passage and no enabled knowledge item answers. */
export async function collectCoverage(ws: string, questions: AskedQuestion[]): Promise<SignalDraft[]> {
    if (questions.length === 0) return [];
    const passages: { key: string; text: string }[] = [];
    try {
        for (const d of await loadSopDocs(ws, 12, ["copilot", "outreach_replies", "booking"])) for (const c of d.chunks) passages.push({ key: `${d.doc_id}:${c.chunk_index}`, text: c.text });
    } catch { /* no docs yet: every question is a gap */ }
    const items = (await query(`SELECT title, body FROM bot_knowledge_items WHERE workspace_id = ? LIMIT 500`, [ws]).catch(() => [])) as any[];
    for (const it of items) passages.push({ key: "item", text: `${it.title} ${it.body}` });
    return rankCoverageGaps(questions, passages, { limit: 12 }).map((g) => ({
        kind: "coverage_gap", fingerprint: contentFingerprint("coverage_gap", g.text), summary: g.text, count: g.count,
        first_seen_at: g.last_at ?? new Date().toISOString(), last_seen_at: g.last_at ?? new Date().toISOString(), evidence: [], meta: { sources: g.sources, best_score: g.best_score },
    }));
}

export async function collectAll(ws: string, o: CollectOpts = {}): Promise<{ drafts: SignalDraft[]; failed: string[] }> {
    const failed: string[] = [];
    const run = async <T>(name: string, fn: () => Promise<T>, fallback: T): Promise<T> => {
        try { return await fn(); } catch (err: any) { failed.push(name); return fallback; }
    };
    const asked = await run("questions", () => collectAsked(ws, o), { drafts: [] as SignalDraft[], questions: [] as AskedQuestion[] });
    const [edits, handoffs, lost, outcomes, coverage] = await Promise.all([
        run("draft_edits", () => collectDraftEdits(ws, o), [] as SignalDraft[]),
        run("handoffs", () => collectHandoffs(ws, o), [] as SignalDraft[]),
        run("lost_deals", () => collectLostDeals(ws, o), [] as SignalDraft[]),
        run("outcomes", () => collectOutcomes(ws, o), [] as SignalDraft[]),
        run("coverage", () => collectCoverage(ws, asked.questions), [] as SignalDraft[]),
    ]);
    return { drafts: [...asked.drafts, ...edits, ...handoffs, ...lost, ...outcomes, ...coverage], failed };
}
