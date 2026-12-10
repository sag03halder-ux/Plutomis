/**
 * The checks of the Brain Check that need judgment, so they use the model: pricing against the pricing SOP, the bot's setup against what the SOP says,
 * contradictions between documents, and drafting answers for coverage gaps. They are mostly deterministic around a small judgment:
 *   - candidates are found by lexical rules first (a price already stated in a passage needs no model; pairs are capped)
 *   - one batched call per check, through the meter (run and daily budget)
 *   - every quote the model gives must really appear in the passage it cites, every amount must be stated in the quote; the rest is dropped
 *   - the answer is cached by the hash of its exact inputs (brain_check_cache), so unchanged inputs cost nothing
 * A check that cannot run (budget, no model) is reported as skipped, never as passing.
 */
import { execute, queryOne } from "@plutomis/db";
import type { LlmFn } from "../bot/llm.js";
import { LOCKED_HANDOFF_RULES } from "../../lib/bot-config.js";
import {
    MAX_CONTRADICTION_PAIRS, amountsStated, clip, contentTokens, coverage, extractAmounts, fingerprint, fold, hashOf, minutesIn, selectContradictionCandidates, tokenSet,
    type FindingDraft, type DocChunkRef,
} from "../../lib/brain-check.js";
import { verifySource, type DocForFill } from "../../lib/profile-fill.js";
import type { Inputs } from "./collect.js";
import { coverageGapsOf } from "./checks.js";
import { parseJson } from "./common.js";
import { askJson, ModelUnavailable } from "./model.js";
import {
    PROMPT_VERSION, answerMessages, botFactsMessages, pairMessages, parseAnswers, parseBotFacts, parsePairs, parsePricing, pricingMessages,
    type BotFactsRaw, type PricingVerdict, type PairVerdict,
} from "./prompts.js";
import { BudgetError, type Meter } from "./settings.service.js";
import { docMap } from "./sources.js";

export type Judge = { llm: LlmFn; meter: Meter; workspaceId: string; userId: string; modelName: { value: string | null } };
export type JudgedResult = { findings: FindingDraft[]; ran: string[]; skipped: { check: string; reason: "budget" | "unavailable" | "no_sop" }[]; answers: Map<string, { answer: string | null; quote: string | null }> };

async function cached<T>(j: Judge, kind: string, key: unknown, run: () => Promise<T>): Promise<T> {
    const k = hashOf({ kind, v: PROMPT_VERSION, key });
    const hit = (await queryOne(`SELECT result_json FROM brain_check_cache WHERE workspace_id = ? AND cache_key = ? LIMIT 1`, [j.workspaceId, k])) as any;
    if (hit) return parseJson<T>(hit.result_json, null as any);
    const value = await run();
    await execute(`INSERT INTO brain_check_cache (workspace_id, cache_key, kind, result_json) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE result_json = VALUES(result_json), created_at = NOW(3)`, [j.workspaceId, k, kind, JSON.stringify(value)]);
    return value;
}

const labelled = (docs: Inputs["sopDocs"]): DocForFill[] => docs;

// ---------------------------------------------------------------------------
// pricing
// ---------------------------------------------------------------------------

export async function judgePricing(i: Inputs, j: Judge): Promise<FindingDraft[]> {
    const items = i.bot.items.filter((k) => k.kind === "pricing_item" && k.enabled && k.amount_text);
    if (items.length === 0) return [];
    const priceDocs = i.sopDocs.filter((d) => d.role === "pricing");
    const pool = (priceDocs.length ? priceDocs : i.sopDocs).map((d) => ({ ...d, chunks: d.chunks.filter((c) => extractAmounts(c.text).length > 0).slice(0, 20) })).filter((d) => d.chunks.length > 0);
    const allText = pool.flatMap((d) => d.chunks.map((c) => c.text));
    const out: FindingDraft[] = [];
    const undecided: typeof items = [];
    for (const it of items) {
        if (allText.some((t) => amountsStated(it.amount_text!, t))) continue; // the SOP states this very amount: nothing to judge
        undecided.push(it);
    }
    const notStated = (it: (typeof items)[number]) => {
        if (!it.quote_allowed) return;
        out.push({
            fingerprint: fingerprint("pricing.not_stated", it.id), check_id: "pricing.not_stated", area: "pricing", severity: "medium", title: `The bot may quote "${clip(it.title, 60)}" but no SOP states that price`,
            detail: "Quotable prices should come from a document you control. Add the price to your pricing SOP, or stop the bot quoting it.",
            evidence: { expected: { label: "Pricing SOP", quote: pool.length ? "No passage states this amount" : "No pricing passage found" }, actual: { label: `Bot price item "${clip(it.title, 60)}"`, text: `${it.amount_text} (the bot may quote it)`, href: "/bot" } },
            fix: { kind: "pricing_stop_quoting", label: "Stop the bot quoting it", payload: { item_id: it.id } },
        });
    };
    if (undecided.length === 0) return out;
    if (pool.length === 0) {
        undecided.forEach(notStated);
        return out;
    }
    const labels = undecided.map((it, n) => ({ label: `P${n + 1}`, it }));
    const docs = labelled(pool);
    const verdicts: PricingVerdict[] = await cached(j, "pricing", { items: labels.map((l) => [l.it.title, l.it.amount_text]), docs: docs.map((d) => [d.doc_id, d.version, d.chunks.map((c) => c.chunk_index)]) }, async () => {
        const m = pricingMessages(labels.map((l) => ({ label: l.label, title: l.it.title, amount_text: l.it.amount_text! })), docs);
        const r = await askJson(j.llm, j.meter, { system: m.system, user: m.user, parse: parsePricing, userId: j.userId, maxTokens: 1800 });
        j.modelName.value = r.model;
        return r.value;
    });
    const map = docMap(docs);
    for (const { label, it } of labels) {
        const v = verdicts.find((x) => x.item === label);
        if (!v || v.verdict === "match") continue;
        if (v.verdict === "not_stated") { notStated(it); continue; }
        const src = v.source ? verifySource(v.source, map) : null;
        if (!src || !v.sop_amount || !amountsStated(v.sop_amount, src.quote)) continue; // an amount the quote does not state is not trusted
        out.push({
            fingerprint: fingerprint("pricing.mismatch", it.id, fold(v.sop_amount)), check_id: "pricing.mismatch", area: "pricing", severity: it.quote_allowed ? "high" : "medium",
            title: `The bot's price for "${clip(it.title, 60)}" differs from the SOP`,
            detail: `The bot says ${it.amount_text}; the SOP says ${v.sop_amount}.${it.quote_allowed ? " The bot is allowed to quote this price to leads." : ""}`,
            evidence: { expected: { label: `SOP: ${src.doc_title}`, quote: src.quote, source: { doc_id: src.doc_id, doc_title: src.doc_title, doc_version: src.doc_version, chunk_index: src.chunk_index } }, actual: { label: `Bot price item "${clip(it.title, 60)}"`, text: `${it.amount_text}${it.quote_allowed ? " (the bot may quote it)" : ""}`, href: "/bot" } },
            fix: { kind: "pricing_item_update", label: `Change it to ${v.sop_amount}`, payload: { item_id: it.id, amount_text: v.sop_amount, sop_quote: src.quote } },
        });
    }
    return out;
}

// ---------------------------------------------------------------------------
// bot setup against the SOP
// ---------------------------------------------------------------------------

export async function judgeBotSetup(i: Inputs, j: Judge): Promise<FindingDraft[]> {
    if (i.sopDocs.length === 0) return [];
    const docs = labelled(i.sopDocs);
    const facts: BotFactsRaw = await cached(j, "bot_facts", { docs: docs.map((d) => [d.doc_id, d.version]) }, async () => {
        const m = botFactsMessages(docs);
        const r = await askJson(j.llm, j.meter, { system: m.system, user: m.user, parse: parseBotFacts, userId: j.userId, maxTokens: 1500 });
        j.modelName.value = r.model;
        return r.value;
    });
    const map = docMap(docs);
    const src = (raw: { doc: string; chunk: number; quote: string } | null) => (raw ? verifySource(raw, map) : null);
    const ev = (s: NonNullable<ReturnType<typeof src>>) => ({ label: `SOP: ${s.doc_title}`, quote: s.quote, source: { doc_id: s.doc_id, doc_title: s.doc_title, doc_version: s.doc_version, chunk_index: s.chunk_index } });
    const out: FindingDraft[] = [];
    const st = i.bot.settings;

    const d = src(facts.disclosure.source);
    const mode = st.disclosure_mode ?? "off";
    if (d && facts.disclosure.stance === "required" && mode !== "first_message") {
        out.push({
            fingerprint: fingerprint("bot.disclosure", "required"), check_id: "bot.disclosure", area: "bot", severity: "medium", title: "Your SOP says replies must tell people an AI helps, but the bot does not",
            detail: "The bot's disclosure setting is off. Turning it on adds the disclosure line to the first message of each conversation.",
            evidence: { expected: ev(d), actual: { label: "Bot disclosure setting", text: "Off", href: "/bot" } }, fix: { kind: "bot_disclosure_set", label: "Turn disclosure on", payload: { mode: "first_message" } },
        });
    } else if (d && facts.disclosure.stance === "forbidden" && mode === "first_message") {
        out.push({
            fingerprint: fingerprint("bot.disclosure", "forbidden"), check_id: "bot.disclosure", area: "bot", severity: "medium", title: "Your SOP says replies must not mention an AI, but the bot does",
            detail: "The bot's disclosure setting adds a line saying an AI helps.",
            evidence: { expected: ev(d), actual: { label: "Bot disclosure setting", text: "On: first message", href: "/bot" } }, fix: { kind: "bot_disclosure_set", label: "Turn disclosure off", payload: { mode: "off" } },
        });
    }

    const p = src(facts.persona.source);
    const personaMode = st.persona_mode ?? "me";
    if (p && ((facts.persona.stance === "as_sender" && personaMode !== "me") || (facts.persona.stance === "as_assistant" && personaMode !== "assistant"))) {
        out.push({
            fingerprint: fingerprint("bot.persona", facts.persona.stance), check_id: "bot.persona", area: "bot", severity: "low", title: "The bot speaks in a different voice than your SOP describes",
            detail: facts.persona.stance === "as_sender" ? "The SOP wants replies to read as written by the salesperson; the bot is set to speak as an assistant." : "The SOP wants replies to come from a company assistant; the bot is set to speak as the salesperson.",
            evidence: { expected: ev(p), actual: { label: "Bot persona mode", text: personaMode === "me" ? "Speaks as the sender" : "Speaks as an assistant", href: "/bot" } }, fix: null,
        });
    }

    const have = [...LOCKED_HANDOFF_RULES.map((r) => r.trigger), ...(st.handoff_rules ?? []).map((r) => r.trigger)].map((t) => tokenSet(t));
    for (const h of facts.handoff) {
        const s = src(h.source);
        if (!s) continue;
        const t = tokenSet(h.trigger);
        if (have.some((x) => coverage(t, x) >= 0.6)) continue;
        out.push({
            fingerprint: fingerprint("bot.handoff", fold(h.trigger)), check_id: "bot.handoff", area: "bot", severity: "low", title: `Your SOP says a person should take over when ${clip(h.trigger, 80)}`,
            detail: "No handoff rule of the bot covers it, so the bot may keep replying.",
            evidence: { expected: ev(s), actual: { label: "Bot handoff rules", text: `${(st.handoff_rules ?? []).length} custom rule(s), none about this`, href: "/bot" } }, fix: { kind: "bot_handoff_rule_add", label: "Add this handoff rule", payload: { trigger: clip(h.trigger, 200) } },
        });
    }

    const mm = src(facts.meeting.source);
    if (mm && facts.meeting.minutes && minutesIn(mm.quote) !== null) {
        const def = i.meetingTypes.find((m) => m.is_active && m.is_bot_default) ?? i.meetingTypes.find((m) => m.is_active && !m.link_only_url);
        if (def && def.duration_min !== facts.meeting.minutes) {
            out.push({
                fingerprint: fingerprint("bot.meeting_length", def.id, facts.meeting.minutes), check_id: "bot.meeting_length", area: "bot", severity: "low", title: `Your SOP describes a ${facts.meeting.minutes} minute call but the bot offers ${def.duration_min} minutes`,
                detail: "Change the meeting type's length in Calendar settings, or update the SOP.",
                evidence: { expected: ev(mm), actual: { label: `Meeting type "${def.name}"`, text: `${def.duration_min} minutes`, href: "/calendar?tab=settings" } }, fix: null,
            });
        }
    }
    return out;
}

// ---------------------------------------------------------------------------
// contradictions
// ---------------------------------------------------------------------------

export async function judgeContradictions(i: Inputs, j: Judge, cap = MAX_CONTRADICTION_PAIRS): Promise<FindingDraft[]> {
    const chunks: DocChunkRef[] = i.sopDocs.flatMap((d) => d.chunks.map((c) => ({ doc_id: d.doc_id, doc_title: d.title, doc_version: d.version, chunk_index: c.chunk_index, text: c.text })));
    const cands = selectContradictionCandidates(chunks, cap);
    if (cands.length === 0) return [];
    const labelled2 = cands.map((c, n) => ({ label: `X${n + 1}`, c }));
    const verdicts: PairVerdict[] = await cached(j, "pairs", labelled2.map((l) => [l.c.a.doc_id, l.c.a.doc_version, l.c.a.chunk_index, l.c.b.doc_id, l.c.b.doc_version, l.c.b.chunk_index]), async () => {
        const m = pairMessages(labelled2.map((l) => ({ label: l.label, a: clip(l.c.a.text, 700), b: clip(l.c.b.text, 700) })));
        const r = await askJson(j.llm, j.meter, { system: m.system, user: m.user, parse: parsePairs, userId: j.userId, maxTokens: 1500 });
        j.modelName.value = r.model;
        return r.value;
    });
    const out: FindingDraft[] = [];
    for (const { label, c } of labelled2) {
        const v = verdicts.find((x) => x.pair === label);
        if (!v?.conflict) continue;
        const money = [...c.facts_a, ...c.facts_b].some((f) => f.startsWith("$"));
        const key = [`${c.a.doc_id}:${c.a.chunk_index}`, `${c.b.doc_id}:${c.b.chunk_index}`].sort().join("|");
        const srcOf = (x: DocChunkRef) => ({ doc_id: x.doc_id, doc_title: x.doc_title, doc_version: x.doc_version, chunk_index: x.chunk_index });
        out.push({
            fingerprint: fingerprint("contradiction", key), check_id: "consistency.contradiction", area: "consistency", severity: money ? "high" : "medium",
            title: `Two documents disagree${v.topic ? ` about ${clip(v.topic, 70)}` : ""}`, detail: v.explanation || `"${c.a.doc_title}" and "${c.b.doc_title}" state different facts about the same thing.`,
            evidence: {
                expected: { label: `SOP: ${c.a.doc_title}`, quote: clip(c.a.text, 300), source: srcOf(c.a) },
                other: { label: `SOP: ${c.b.doc_title}`, quote: clip(c.b.text, 300), source: srcOf(c.b) },
            },
            fix: null,
        });
    }
    return out;
}

// ---------------------------------------------------------------------------
// drafting answers for coverage gaps
// ---------------------------------------------------------------------------

export async function draftAnswers(i: Inputs, j: Judge): Promise<Map<string, { answer: string | null; quote: string | null }>> {
    const gaps = coverageGapsOf(i).slice(0, 5);
    const out = new Map<string, { answer: string | null; quote: string | null }>();
    if (gaps.length === 0 || i.sopDocs.length === 0) return out;
    // the passages that share the most words with the questions, so the model reads little
    const qTokens = new Set(gaps.flatMap((g) => contentTokens(g.text)));
    const scored = i.sopDocs.flatMap((d) => d.chunks.map((c) => ({ d, c, s: coverage(qTokens, tokenSet(c.text)) }))).sort((a, b) => b.s - a.s).slice(0, 6);
    const byDoc = new Map<string, { doc: Inputs["sopDocs"][number]; chunks: { chunk_index: number; text: string }[] }>();
    for (const x of scored) {
        const e = byDoc.get(x.d.doc_id) ?? { doc: x.d, chunks: [] };
        e.chunks.push(x.c);
        byDoc.set(x.d.doc_id, e);
    }
    const docs: DocForFill[] = [...byDoc.values()].map((e, n) => ({ ...e.doc, label: `D${n + 1}`, chunks: e.chunks }));
    const qs = gaps.map((g, n) => ({ label: `Q${n + 1}`, text: g.text }));
    const answers = await cached(j, "answers", { q: qs.map((q) => q.text), d: docs.map((d) => [d.doc_id, d.version, d.chunks.map((c) => c.chunk_index)]) }, async () => {
        const m = answerMessages(qs, docs);
        const r = await askJson(j.llm, j.meter, { system: m.system, user: m.user, parse: parseAnswers, userId: j.userId, maxTokens: 1800 });
        j.modelName.value = r.model;
        return r.value;
    });
    const map = docMap(docs);
    for (const q of qs) {
        const a = answers.find((x) => x.q === q.label);
        const s = a?.source ? verifySource(a.source, map) : null;
        if (a?.answer && s) out.set(q.text, { answer: clip(a.answer, 1200), quote: s.quote });
    }
    return out;
}

/** Runs the judged checks that the budget allows. One check failing for budget or availability does not stop the others that still have budget. */
export async function runJudged(i: Inputs, j: Judge): Promise<JudgedResult> {
    const res: JudgedResult = { findings: [], ran: [], skipped: [], answers: new Map() };
    if (i.sopDocs.length === 0) {
        for (const c of ["pricing", "bot_setup", "contradictions"]) res.skipped.push({ check: c, reason: "no_sop" });
        return res;
    }
    const steps: [string, () => Promise<void>][] = [
        ["bot_setup", async () => void res.findings.push(...(await judgeBotSetup(i, j)))],
        ["pricing", async () => void res.findings.push(...(await judgePricing(i, j)))],
        ["contradictions", async () => void res.findings.push(...(await judgeContradictions(i, j)))],
        ["answer_drafts", async () => void (res.answers = await draftAnswers(i, j))],
    ];
    let stop: "budget" | "unavailable" | null = null;
    for (const [name, run] of steps) {
        if (stop) { res.skipped.push({ check: name, reason: stop }); continue; }
        try {
            await run();
            res.ran.push(name);
        } catch (err) {
            if (err instanceof BudgetError) { stop = "budget"; res.skipped.push({ check: name, reason: "budget" }); }
            else if (err instanceof ModelUnavailable) { stop = "unavailable"; res.skipped.push({ check: name, reason: "unavailable" }); }
            else throw err;
        }
    }
    return res;
}
