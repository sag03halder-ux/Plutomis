/**
 * Company Brain P2 (migration 68): the pure part of "Fill from your SOPs". The model returns candidate fields with quotes; this file decides what
 * becomes a proposal entry:
 *
 *   - the reply must pass a schema; unknown keys (ids included) are stripped and never read
 *   - the model names passages by label (D1 chunk 3), never by id; labels that do not exist are dropped
 *   - every source quote must appear in the cited passage (or another passage of the same doc); a field without one verified source is dropped
 *   - lists only ever ADD to what the profile has; text fields replace and are shown as a diff; nothing equal to the current value is proposed
 *   - each entry has a fingerprint, so a second run shows only what is new and never brings back what a person dismissed or applied
 *   - accepted entries become one ProposedChanges that the profile service applies with its revision check
 */
import { z } from "zod";
import { VOICE_TONES } from "./content-automation-schema.js";
import { PROFILE_LIMITS, normalizeList, proposeChangesSchema, type ProposedChanges, type SegmentRow } from "./business-profile.js";
import { clip, fingerprint, fold, quoteAppears, type EvidenceSource, type FixKind } from "./brain-check.js";

export const FILL_SECTIONS = ["company", "how_we_sell", "segments", "keywords", "voice", "red_lines"] as const;
export type FillSection = (typeof FILL_SECTIONS)[number];
export type ValueKind = "text" | "list" | "enum";

export const FILL_FIELDS: Record<FillSection, Record<string, { kind: ValueKind; label: string; max?: number }>> = {
    company: {
        what_we_do: { kind: "text", label: "What we do", max: PROFILE_LIMITS.text },
        what_we_sell: { kind: "text", label: "What we sell", max: PROFILE_LIMITS.text },
        offer_summary: { kind: "text", label: "Offer", max: PROFILE_LIMITS.text },
        proof_points: { kind: "list", label: "Proof points" },
        competitors: { kind: "list", label: "Competitors" },
    },
    how_we_sell: { how_we_sell: { kind: "text", label: "How we sell", max: PROFILE_LIMITS.text } },
    segments: {
        summary: { kind: "text", label: "Summary", max: PROFILE_LIMITS.summary },
        titles: { kind: "list", label: "Job titles" },
        industries: { kind: "list", label: "Industries" },
        company_sizes: { kind: "list", label: "Company sizes" },
        regions: { kind: "list", label: "Regions" },
        pains: { kind: "list", label: "Pains" },
        exclusions: { kind: "list", label: "Exclusions" },
        angle: { kind: "text", label: "Angle", max: PROFILE_LIMITS.angle },
    },
    keywords: { keywords: { kind: "list", label: "Keywords" } },
    voice: {
        voice_prompt: { kind: "text", label: "Voice description", max: PROFILE_LIMITS.voice_prompt },
        tone: { kind: "enum", label: "Tone" },
    },
    red_lines: {
        forbidden_words: { kind: "list", label: "Red line: words never to use" },
        forbidden_claims: { kind: "list", label: "Red line: claims never to make" },
        forbidden_topics: { kind: "list", label: "Red line: topics never to discuss" },
    },
};

export const SECTION_LABEL: Record<FillSection, string> = {
    company: "Company", how_we_sell: "How we sell", segments: "Audience segments", keywords: "Keywords", voice: "Voice", red_lines: "Red lines",
};

// ---------------------------------------------------------------------------
// What the model may return
// ---------------------------------------------------------------------------

const confidence = z.enum(["high", "medium", "low"]).catch("medium");
const source = z.object({ doc: z.string().trim().min(1).max(8), chunk: z.coerce.number().int().min(0).max(100_000).catch(0), quote: z.string().trim().min(1).max(600) });
const rawField = z.object({
    section: z.enum(FILL_SECTIONS),
    segment_name: z.string().trim().max(PROFILE_LIMITS.segment_name).nullish(),
    field: z.string().trim().min(1).max(40),
    value: z.union([z.string().max(6000), z.array(z.string().max(400)).max(60)]),
    confidence,
    sources: z.array(source).min(1).max(3),
});
/** Unknown keys (an id the model invented, extra commentary) are stripped by zod and never read. A field that does not fit is skipped, the rest are kept. */
export const fillOutputSchema = z.object({ fields: z.array(z.unknown()).max(120) });
export type RawFillField = z.infer<typeof rawField>;

export function parseFillOutput(reply: string): RawFillField[] | null {
    const text = String(reply ?? "");
    const a = text.indexOf("{");
    const b = text.lastIndexOf("}");
    if (a < 0 || b <= a) return null;
    let json: unknown;
    try {
        json = JSON.parse(text.slice(a, b + 1));
    } catch {
        return null;
    }
    const top = fillOutputSchema.safeParse(json);
    if (!top.success) return null;
    const out: RawFillField[] = [];
    for (const f of top.data.fields) {
        const p = rawField.safeParse(f);
        if (p.success) out.push(p.data);
    }
    return out;
}

// ---------------------------------------------------------------------------
// Proposal entries
// ---------------------------------------------------------------------------

export type FillSource = EvidenceSource & { quote: string };
export type Decision = { status: "pending" | "applied" | "dismissed" | "failed"; by?: string | null; at?: string | null; edited?: boolean; note?: string | null; action_id?: string | null };

export type ProposalEntry = {
    id: string;
    fingerprint: string;
    label: string;
    // profile_fill
    section?: FillSection;
    segment_name?: string | null;
    segment_id?: string | null;
    field?: string;
    value_kind?: ValueKind;
    // settings_sync
    area?: "knowledge" | "safety" | "content" | "booking";
    fix_kind?: FixKind;
    payload?: Record<string, any>;
    /** the money the SOP quote states, so the bot may be allowed to quote it only when this is true */
    quote_eligible?: boolean;
    current: unknown;
    proposed: unknown;
    sources: FillSource[];
    confidence: "high" | "medium" | "low";
    decision: Decision;
    /** not in the previous proposal set of this kind: shown with a "new" badge */
    is_new?: boolean;
};

export type DocForFill = { label: string; doc_id: string; title: string; version: number; role: string | null; chunks: { chunk_index: number; text: string }[] };

/** Finds where a quote really is: the cited passage first, then any other passage of the same doc. Null when it appears nowhere. */
export function verifySource(raw: { doc: string; chunk: number; quote: string }, docs: Map<string, DocForFill>): FillSource | null {
    const d = docs.get(raw.doc.toUpperCase());
    if (!d) return null;
    const cited = d.chunks.find((c) => c.chunk_index === raw.chunk);
    const hit = (cited && quoteAppears(raw.quote, cited.text) ? cited : null) ?? d.chunks.find((c) => quoteAppears(raw.quote, c.text));
    if (!hit) return null;
    return { doc_id: d.doc_id, doc_title: d.title, doc_version: d.version, chunk_index: hit.chunk_index, quote: clip(raw.quote, 240) };
}

export const verifySources = (raws: { doc: string; chunk: number; quote: string }[], docs: Map<string, DocForFill>): FillSource[] => {
    const out: FillSource[] = [];
    for (const r of raws) {
        const s = verifySource(r, docs);
        if (s && !out.some((o) => o.doc_id === s.doc_id && o.chunk_index === s.chunk_index)) out.push(s);
    }
    return out;
};

export type CurrentProfile = {
    core: { what_we_do: string; what_we_sell: string; offer_summary: string; proof_points: string[]; competitors: string[]; how_we_sell: string; red_lines: { forbidden_words: string[]; forbidden_claims: string[]; forbidden_topics: string[] } };
    segments: Pick<SegmentRow, "id" | "name" | "summary" | "titles" | "industries" | "company_sizes" | "regions" | "pains" | "exclusions" | "angle">[];
    keywords: string[];
    voice: { voice_prompt: string; tone: string } | null;
};

const listKey = (l: string[]) => l.map((x) => fold(x)).sort().join("|");
const textKey = (s: string) => fold(s);

function currentOf(cur: CurrentProfile, section: FillSection, field: string, segmentName: string | null): { value: string | string[] | null; segment_id: string | null; exists: boolean } {
    switch (section) {
        case "company": return { value: (cur.core as any)[field] ?? "", segment_id: null, exists: true };
        case "how_we_sell": return { value: cur.core.how_we_sell, segment_id: null, exists: true };
        case "keywords": return { value: cur.keywords, segment_id: null, exists: true };
        case "red_lines": return { value: (cur.core.red_lines as any)[field] ?? [], segment_id: null, exists: true };
        case "voice": return { value: field === "tone" ? cur.voice?.tone ?? "" : cur.voice?.voice_prompt ?? "", segment_id: null, exists: true };
        case "segments": {
            const seg = cur.segments.find((s) => fold(s.name) === fold(segmentName ?? ""));
            return seg ? { value: (seg as any)[field] ?? "", segment_id: seg.id, exists: true } : { value: null, segment_id: null, exists: false };
        }
    }
}

export type BuildContext = {
    docs: Map<string, DocForFill>;
    current: CurrentProfile;
    /** fingerprints a person already dismissed or applied (from earlier proposal sets) */
    known: Set<string>;
};

export function buildFillEntries(raw: RawFillField[], ctx: BuildContext): { entries: ProposalEntry[]; dropped: { reason: string; count: number }[] } {
    const dropped = new Map<string, number>();
    const drop = (why: string) => dropped.set(why, (dropped.get(why) ?? 0) + 1);
    const entries: ProposalEntry[] = [];
    const seen = new Set<string>();
    for (const r of raw) {
        const spec = FILL_FIELDS[r.section]?.[r.field];
        if (!spec) { drop("unknown field"); continue; }
        const segName = r.section === "segments" ? (r.segment_name ?? "").trim() : null;
        if (r.section === "segments" && !segName) { drop("segment without a name"); continue; }
        const sources = verifySources(r.sources, ctx.docs);
        if (sources.length === 0) { drop("quote not found in the SOP"); continue; }

        const cur = currentOf(ctx.current, r.section, r.field, segName);
        let proposed: string | string[];
        if (spec.kind === "list") {
            if (!Array.isArray(r.value)) { drop("wrong value type"); continue; }
            const add = normalizeList(r.value, 30, r.section === "segments" && r.field === "pains" ? 300 : PROFILE_LIMITS.list_item_length);
            const base = Array.isArray(cur.value) ? cur.value : [];
            const have = new Set(base.map(fold));
            const fresh = add.filter((x) => !have.has(fold(x)));
            if (fresh.length === 0) { drop("already in the profile"); continue; }
            const cap = r.section === "keywords" ? PROFILE_LIMITS.keywords : r.section === "company" ? (r.field === "proof_points" ? PROFILE_LIMITS.proof_points : PROFILE_LIMITS.competitors) : r.section === "red_lines" ? PROFILE_LIMITS.red_line_items : PROFILE_LIMITS.list_items;
            proposed = [...base, ...fresh].slice(0, cap);
            if (listKey(proposed) === listKey(base)) { drop("already in the profile"); continue; }
        } else if (spec.kind === "enum") {
            if (typeof r.value !== "string" || !(VOICE_TONES as string[]).includes(r.value.trim().toLowerCase())) { drop("invalid tone"); continue; }
            proposed = r.value.trim().toLowerCase();
            if (proposed === String(cur.value ?? "").toLowerCase()) { drop("already in the profile"); continue; }
        } else {
            if (typeof r.value !== "string") { drop("wrong value type"); continue; }
            proposed = clip(r.value, spec.max ?? 2000);
            if (!proposed || textKey(proposed) === textKey(String(cur.value ?? ""))) { drop("already in the profile"); continue; }
        }
        const fp = fingerprint("fill", r.section, fold(segName ?? ""), r.field, Array.isArray(proposed) ? listKey(proposed) : textKey(proposed));
        if (ctx.known.has(fp)) { drop("already decided"); continue; }
        const slot = `${r.section}|${fold(segName ?? "")}|${r.field}`;
        if (seen.has(slot)) { drop("duplicate"); continue; }
        seen.add(slot);
        entries.push({
            id: fp.slice(0, 12), fingerprint: fp,
            label: r.section === "segments" ? `${segName}: ${spec.label}` : spec.label,
            section: r.section, segment_name: segName, segment_id: cur.segment_id, field: r.field, value_kind: spec.kind,
            current: cur.value, proposed, sources, confidence: r.confidence, decision: { status: "pending" },
        });
    }
    const order = (e: ProposalEntry) => FILL_SECTIONS.indexOf(e.section!);
    entries.sort((a, b) => order(a) - order(b) || (a.segment_name ?? "").localeCompare(b.segment_name ?? "") || a.label.localeCompare(b.label));
    return { entries, dropped: [...dropped].map(([reason, count]) => ({ reason, count })) };
}

// ---------------------------------------------------------------------------
// Decisions
// ---------------------------------------------------------------------------

/** Checks an edited value has the right shape for the entry. Returns the cleaned value or an error message. */
export function cleanEditedValue(e: ProposalEntry, value: unknown): { ok: true; value: string | string[] } | { ok: false; message: string } {
    const kind = e.value_kind;
    if (kind === "list") {
        if (!Array.isArray(value) && typeof value !== "string") return { ok: false, message: "Give a list of items" };
        const list = normalizeList(value, 60, 400);
        return { ok: true, value: list };
    }
    if (typeof value !== "string") return { ok: false, message: "Give some text" };
    const t = value.trim();
    if (kind === "enum") {
        if (!(VOICE_TONES as string[]).includes(t.toLowerCase())) return { ok: false, message: `The tone must be one of ${VOICE_TONES.join(", ")}` };
        return { ok: true, value: t.toLowerCase() };
    }
    if (!t) return { ok: false, message: "The text is empty. Dismiss the field instead" };
    const max = FILL_FIELDS[e.section!]?.[e.field!]?.max ?? 2000;
    if (t.length > max) return { ok: false, message: `At most ${max} characters` };
    return { ok: true, value: t };
}

/** The accepted entries (with their final values) as one change the profile service validates and applies. */
export function entriesToChanges(entries: { entry: ProposalEntry; value: string | string[] }[], reason: string): ProposedChanges {
    const c: Record<string, any> = {};
    const segs = new Map<string, Record<string, any>>();
    for (const { entry: e, value } of entries) {
        switch (e.section) {
            case "company": (c.company ??= {})[e.field!] = value; break;
            case "how_we_sell": (c.how_we_sell ??= {}).how_we_sell = value; break;
            case "red_lines": (c.red_lines ??= {})[e.field!] = value; break;
            case "keywords": c.keywords_replace = value; break;
            case "voice": (c.voice ??= {})[e.field === "tone" ? "tone" : "voice_prompt"] = value; break;
            case "segments": {
                const key = e.segment_id ?? `name:${fold(e.segment_name ?? "")}`;
                const s = segs.get(key) ?? (e.segment_id ? { id: e.segment_id } : { name: e.segment_name });
                s[e.field!] = value;
                segs.set(key, s);
                break;
            }
        }
    }
    if (segs.size) c.segments = [...segs.values()];
    c.reason = clip(reason, 300);
    return proposeChangesSchema.parse(c);
}

export const noteFromSources = (entries: ProposalEntry[]): string => {
    const titles = [...new Set(entries.flatMap((e) => e.sources.map((s) => s.doc_title)))].slice(0, 3);
    return clip(`from SOP: ${titles.join(", ") || "SOP"}`, PROFILE_LIMITS.note);
};
