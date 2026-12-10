/**
 * Bot knowledge retrieval (stage B1a): the ONE function the conversation pipeline will call to get passages for a reply.
 *
 *   retrieveKnowledge({ workspaceId, campaignId, query, topK })
 *
 * 1. The campaign's effective source set is resolved (inherit, extend, restrict or replace) from the opt-in rows.
 * 2. SOP documents go through Cloudflare, as before (Workers AI embeddings `bge-small-en-v1.5`, then the Vectorize index
 *    over its REST API, see services/sop/rag.ts), but hardened:
 *      - the query filters on workspaceId AND document_id in the campaign's selected ids;
 *      - the over-fetch fallback (only when the filtered query finds nothing) keeps a vector only if it carries this
 *        workspace's tag and a selected document id; vectors without a workspace tag (legacy) are dropped;
 *      - the vector index only supplies ids and scores. The text comes from `sop_chunks` read WITH the workspace, never
 *        from the 500 character copy in the vector metadata, so a polluted index cannot leak another tenant's text;
 *      - if the filtered query fails the SOP part is skipped (a warning is returned); there is never a global search.
 * 3. Docs, Files and the editable items (FAQ, product facts, pricing, objections) are read from the database, scoped by
 *    workspace and by the selected ids, and scored lexically. Only opted-in, enabled sources are read.
 * 4. Nothing below its threshold is returned. If nothing clears a threshold `unknown` is true and the pipeline takes its
 *    "I don't know, hand off" path instead of guessing.
 *
 * Hard rules: a file that came from a lead is never read; an internal source is returned with quotable = false; the
 * amount of a pricing item is only in the text when the item and the effective pricing policy both allow quoting.
 *
 * No Worker code lives in this repo and none is added: Cloudflare is called over its web API only.
 */
import { query } from "@plutomis/db";
import type { Classification, SourceType } from "../../lib/bot-config.js";
import { sopBucketId } from "../../lib/storage-objects.js";
import { splitMarkdownSections } from "../../lib/markdown-sections.js";
import { generateEmbedding, searchVectorize } from "../sop/rag.js";
import { loadEffective, type ConfigState } from "./config.service.js";
import { ELIGIBLE_FILE_SOURCES } from "./knowledge.service.js";
import { passagesForJob } from "../docs-brain/chunks.service.js";
import { recordDocUsage } from "../docs-brain/ai-use.service.js";
import { BOT_JOBS, isAiJob, type AiJob } from "../../lib/doc-ai.js";

export type KnowledgeChunk = {
    source_type: SourceType;
    source_id: string;
    title: string;
    text: string;
    score: number;
    classification: Classification;
    /** may be stated or paraphrased to a lead (false for internal sources) */
    quotable: boolean;
    /** which passage inside the source (chunk index, section number or item id) */
    ref: string;
    /** a Doc's version when the passage was read (docs only), recorded on the bot turn */
    version?: number;
};

export type RetrieveResult = {
    chunks: KnowledgeChunk[];
    unknown: boolean;
    /** things the caller or an operator should know: degraded retrieval, dropped legacy vectors, a missing index */
    warnings: string[];
    diagnostics: {
        knowledge_mode: string;
        sources_considered: number;
        considered_by_type: Record<string, number>;
        candidates: number;
        thresholds: { vector: number; lexical: number };
    };
};

export type RetrieveInput = {
    workspaceId: string;
    campaignId?: string | null;
    query: string;
    topK?: number;
    /** 'published' for live conversations (default), 'draft' for the editor preview */
    use?: ConfigState;
    minVectorScore?: number;
    minLexicalScore?: number;
    /** live conversations note which doc each job read ("Where this is used"); sandbox and previews do not */
    recordUsage?: boolean;
};

const MAX_TOP_K = 10;
const MAX_TOTAL_CHARS = 8000;
const MAX_CHUNK_CHARS = 2000;
const VECTOR_CANDIDATES = 20;
const num = (v: string | undefined, fallback: number) => (v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Number(v) : fallback);
/** Cosine scores of bge-small for a relevant passage sit around 0.6 or more; tune with the replay set. */
const DEFAULT_MIN_VECTOR = () => num(process.env.BOT_RETRIEVAL_MIN_VECTOR_SCORE, 0.55);
const DEFAULT_MIN_LEXICAL = () => num(process.env.BOT_RETRIEVAL_MIN_LEXICAL_SCORE, 0.5);
const mark = (n: number) => Array(n).fill("?").join(",");

// ---------------------------------------------------------------------------
// Lexical scoring (pure)
// ---------------------------------------------------------------------------

const STOP = new Set([
    "a", "an", "the", "and", "or", "of", "to", "in", "on", "at", "for", "with", "from", "by", "is", "are", "was", "were", "be", "been", "it", "its",
    "this", "that", "these", "those", "do", "does", "did", "can", "could", "would", "should", "will", "you", "your", "we", "our", "i", "me", "my",
    "what", "how", "when", "where", "who", "which", "why", "about", "any", "some", "there", "have", "has", "had", "if", "so", "as", "not", "no", "yes", "please", "tell",
]);

const rawTokens = (s: string): string[] => String(s ?? "").normalize("NFC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const stem = (t: string) => (t.length > 4 && t.endsWith("s") && !t.endsWith("ss") ? t.slice(0, -1) : t);

export function queryTerms(q: string): string[] {
    const out: string[] = [];
    for (const t of rawTokens(q)) {
        if (t.length < 2 || STOP.has(t)) continue;
        const s = stem(t);
        if (!out.includes(s)) out.push(s);
    }
    return out.slice(0, 12);
}

function termsIn(text: string): Set<string> {
    return new Set(rawTokens(text.slice(0, 6000)).map(stem));
}
function hasTerm(set: Set<string>, term: string): boolean {
    if (set.has(term)) return true;
    if (term.length < 5) return false;
    for (const w of set) if ((w.length >= 5 && (w.startsWith(term) || term.startsWith(w)))) return true;
    return false;
}

/** 0 to 1: how many of the query's terms the passage covers, with extra weight for the title (question, heading, name). */
export function lexicalScore(terms: string[], title: string, text: string): number {
    if (terms.length === 0) return 0;
    const all = termsIn(`${title} ${text}`);
    const head = termsIn(title);
    const cover = terms.filter((t) => hasTerm(all, t)).length / terms.length;
    const headCover = terms.filter((t) => hasTerm(head, t)).length / terms.length;
    return Math.round(Math.min(1, 0.7 * cover + 0.3 * headCover) * 1000) / 1000;
}

export { splitMarkdownSections };

// ---------------------------------------------------------------------------
// SOP documents over Cloudflare
// ---------------------------------------------------------------------------

type Candidate = KnowledgeChunk;
type Ctx = { workspaceId: string; query: string; terms: string[]; warnings: string[]; classes: Map<string, Classification>; minVector: number; minLexical: number };

const classOf = (ctx: Ctx, type: string, id: string): Classification => ctx.classes.get(`${type}:${id}`) ?? "internal";

async function retrieveSop(ctx: Ctx, selectedIds: string[]): Promise<Candidate[]> {
    if (selectedIds.length === 0) return [];
    // The selected ids must still be this workspace's documents.
    const owned = (await query(`SELECT file_id FROM storage_objects WHERE workspace_id = ? AND bucket_id = ? AND file_id IN (${mark(selectedIds.length)})`, [ctx.workspaceId, sopBucketId(), ...selectedIds])) as any[];
    const ids = owned.map((r) => String(r.file_id));
    if (ids.length === 0) return [];
    const idSet = new Set(ids);

    let embedding: number[];
    try {
        embedding = await generateEmbedding(ctx.query);
    } catch (err: any) {
        ctx.warnings.push(/required for SOP RAG/.test(String(err?.message)) ? "cloudflare_not_configured" : "embedding_failed");
        return [];
    }

    type Match = { id?: string; score?: number; metadata?: Record<string, unknown> };
    let matches: Match[] = [];
    let filteredFailed = false;
    try {
        matches = (await searchVectorize(embedding, VECTOR_CANDIDATES, { document_ids: ids, workspace_id: ctx.workspaceId })) as Match[];
    } catch {
        // A failed filtered query means no SOP passages for this turn, never a global search.
        filteredFailed = true;
        ctx.warnings.push("vector_query_failed");
    }
    if (!filteredFailed) {
        const proven = (m: Match) => m.metadata?.workspaceId === ctx.workspaceId && idSet.has(String(m.metadata?.document_id ?? ""));
        const kept = matches.filter(proven);
        if (kept.length < matches.length) ctx.warnings.push("vector_filter_not_applied");
        matches = kept;
        if (matches.length === 0) {
            // The filter can come back empty when the metadata indexes are missing or the vectors predate them. Over-fetch the
            // global top 50 and keep only vectors that are provably this workspace's and in the selected documents.
            let legacyDropped = 0;
            try {
                const all = (await searchVectorize(embedding, 50)) as Match[];
                for (const m of all) {
                    const doc = String(m.metadata?.document_id ?? "");
                    if (!idSet.has(doc)) continue;
                    if (!m.metadata?.workspaceId) {
                        legacyDropped++;
                        continue;
                    }
                    if (m.metadata.workspaceId === ctx.workspaceId) matches.push(m);
                }
            } catch {
                ctx.warnings.push("vector_fallback_failed");
            }
            if (legacyDropped > 0) ctx.warnings.push("legacy_vectors_dropped");
        }
    }
    matches = matches.filter((m) => typeof m.score === "number" && (m.score as number) >= ctx.minVector);
    if (matches.length === 0) return [];

    // Text of record: sop_chunks, read with the workspace. A vector with no matching row is dropped.
    const refs = matches.map((m) => {
        const doc = String(m.metadata!.document_id);
        const idx = Number.isFinite(Number(m.metadata!.chunk_index)) ? Number(m.metadata!.chunk_index) : Number(String(m.id ?? "").split("_").pop());
        return { m, doc, idx };
    }).filter((r) => Number.isInteger(r.idx));
    if (refs.length === 0) return [];
    const docs = [...new Set(refs.map((r) => r.doc))];
    const idxs = [...new Set(refs.map((r) => r.idx))];
    const rows = (await query(
        `SELECT document_id, chunk_index, text, document_name FROM sop_chunks
          WHERE workspace_id = ? AND document_id IN (${mark(docs.length)}) AND chunk_index IN (${mark(idxs.length)})`,
        [ctx.workspaceId, ...docs, ...idxs],
    )) as any[];
    const by = new Map(rows.map((r) => [`${r.document_id}#${Number(r.chunk_index)}`, r]));
    const out: Candidate[] = [];
    const seen = new Set<string>();
    for (const { m, doc, idx } of refs) {
        const row = by.get(`${doc}#${idx}`);
        const k = `${doc}#${idx}`;
        if (!row || seen.has(k)) continue;
        seen.add(k);
        const classification = classOf(ctx, "sop_document", doc);
        out.push({
            source_type: "sop_document", source_id: doc, title: String(row.document_name ?? "SOP document"), text: String(row.text).slice(0, MAX_CHUNK_CHARS),
            score: Math.round((m.score as number) * 1000) / 1000, classification, quotable: classification === "shareable", ref: String(idx),
        });
    }
    return out;
}

// ---------------------------------------------------------------------------
// Docs, Files and items from the database
// ---------------------------------------------------------------------------

/**
 * Docs come from the chunk table (cut when the doc was saved; see docs-brain/chunks.service.ts). Two kinds of doc sources:
 *   - opt-in sources a member attached (B1a): read as before, whatever the doc's AI job tags are;
 *   - docs that joined by tags (origin "tags"): only docs tagged for a bot job are read, checked again here against doc_ai_jobs.
 * Either way the doc must be live, visible to the workspace and not hidden from AI. The passage carries the doc version.
 */
async function retrieveDocs(ctx: Ctx, explicitIds: string[], taggedIds: string[], jobs: readonly AiJob[]): Promise<Candidate[]> {
    const found = new Map<string, Awaited<ReturnType<typeof passagesForJob>>[number]>();
    if (explicitIds.length) for (const d of await passagesForJob(ctx.workspaceId, null, explicitIds)) found.set(d.doc_id, d);
    if (taggedIds.length) for (const job of jobs) for (const d of await passagesForJob(ctx.workspaceId, job, taggedIds)) if (!found.has(d.doc_id)) found.set(d.doc_id, d);
    const out: Candidate[] = [];
    for (const doc of found.values()) {
        for (const c of doc.chunks) {
            const title = [doc.title || "Untitled", c.heading_path].filter(Boolean).join(" > ");
            const score = lexicalScore(ctx.terms, c.heading_path || doc.title, c.text);
            if (score < ctx.minLexical) continue;
            const classification = classOf(ctx, "doc", doc.doc_id);
            out.push({ source_type: "doc", source_id: doc.doc_id, title, text: c.text.slice(0, MAX_CHUNK_CHARS), score, classification, quotable: classification === "shareable", ref: String(c.chunk_index), version: doc.version });
        }
    }
    return out;
}

async function retrieveFiles(ctx: Ctx, ids: string[]): Promise<Candidate[]> {
    if (ids.length === 0) return [];
    // Files that came from a lead are excluded here as well as at attach time: the rule holds even if a row slipped in.
    const rows = (await query(
        `SELECT fc.file_id, fc.chunk_index, fc.text, f.name
           FROM file_chunks fc JOIN files f ON f.id = fc.file_id AND f.workspace_id = fc.workspace_id
          WHERE fc.workspace_id = ? AND f.deleted_at IS NULL AND f.lead_id IS NULL AND f.source IN (${mark(ELIGIBLE_FILE_SOURCES.length)})
            AND fc.file_id IN (${mark(ids.length)}) LIMIT 4000`,
        [ctx.workspaceId, ...ELIGIBLE_FILE_SOURCES, ...ids],
    )) as any[];
    const out: Candidate[] = [];
    for (const r of rows) {
        const score = lexicalScore(ctx.terms, String(r.name ?? ""), String(r.text));
        if (score < ctx.minLexical) continue;
        const classification = classOf(ctx, "file", String(r.file_id));
        out.push({ source_type: "file", source_id: String(r.file_id), title: String(r.name), text: String(r.text).slice(0, MAX_CHUNK_CHARS), score, classification, quotable: classification === "shareable", ref: String(r.chunk_index) });
    }
    return out;
}

async function retrieveItems(ctx: Ctx, sources: { source_type: SourceType; source_id: string }[], pricingPolicy: string): Promise<Candidate[]> {
    if (sources.length === 0) return [];
    const ids = sources.map((s) => s.source_id);
    const rows = (await query(`SELECT * FROM bot_knowledge_items WHERE workspace_id = ? AND id IN (${mark(ids.length)})`, [ctx.workspaceId, ...ids])) as any[];
    const kindOf = new Map(sources.map((s) => [s.source_id, s.source_type]));
    const out: Candidate[] = [];
    for (const r of rows) {
        if (kindOf.get(String(r.id)) !== r.kind) continue;
        const title = String(r.title);
        const score = lexicalScore(ctx.terms, title, String(r.body));
        if (score < ctx.minLexical) continue;
        const classification = classOf(ctx, r.kind, String(r.id));
        let text: string;
        if (r.kind === "faq") text = `Q: ${title}\nA: ${r.body}`;
        else if (r.kind === "objection") text = `Objection: ${title}\nGuidance: ${r.body}`;
        else text = `${title}: ${r.body}`;
        if (r.kind === "pricing_item" && r.amount_text && r.quote_allowed && classification === "shareable" && pricingPolicy === "quote_allowed") {
            text += `\nAmount: ${r.amount_text}`;
        }
        out.push({ source_type: r.kind, source_id: String(r.id), title, text: text.slice(0, MAX_CHUNK_CHARS), score, classification, quotable: classification === "shareable", ref: String(r.id) });
    }
    return out;
}

// ---------------------------------------------------------------------------
// The one entry point
// ---------------------------------------------------------------------------

const PRIORITY: Record<string, number> = { faq: 0, product_fact: 1, pricing_item: 2, objection: 3, doc: 4, file: 5, sop_document: 6 };

export async function retrieveKnowledge(input: RetrieveInput): Promise<RetrieveResult> {
    const topK = Math.min(Math.max(Math.floor(input.topK ?? 5), 1), MAX_TOP_K);
    const minVector = input.minVectorScore ?? DEFAULT_MIN_VECTOR();
    const minLexical = input.minLexicalScore ?? DEFAULT_MIN_LEXICAL();
    const loaded = await loadEffective(input.workspaceId, input.campaignId ?? null, input.use ?? "published");
    const sources = loaded.sources;
    const consideredByType: Record<string, number> = {};
    for (const s of sources) consideredByType[s.source_type] = (consideredByType[s.source_type] ?? 0) + 1;
    const base = {
        knowledge_mode: loaded.fields.knowledge_mode.value,
        sources_considered: sources.length,
        considered_by_type: consideredByType,
        thresholds: { vector: minVector, lexical: minLexical },
    };

    const queryText = String(input.query ?? "").trim().slice(0, 1000);
    const terms = queryTerms(queryText);
    const warnings: string[] = [];
    if (sources.length === 0) return { chunks: [], unknown: true, warnings: ["no_knowledge_sources"], diagnostics: { ...base, candidates: 0 } };
    if (terms.length === 0) return { chunks: [], unknown: true, warnings, diagnostics: { ...base, candidates: 0 } };

    const ctx: Ctx = {
        workspaceId: input.workspaceId, query: queryText, terms, warnings, minVector, minLexical,
        classes: new Map(sources.map((s) => [`${s.source_type}:${s.source_id}`, s.classification])),
    };
    const ofType = (t: SourceType) => sources.filter((s) => s.source_type === t);
    const itemSources = sources.filter((s) => ["faq", "product_fact", "pricing_item", "objection"].includes(s.source_type));

    const results = await Promise.all([
        retrieveSop(ctx, ofType("sop_document").map((s) => s.source_id)),
        retrieveDocs(ctx, sources.filter((s) => s.source_type === "doc" && s.origin !== "tags").map((s) => s.source_id), sources.filter((s) => s.source_type === "doc" && s.origin === "tags").map((s) => s.source_id), BOT_JOBS),
        retrieveFiles(ctx, ofType("file").map((s) => s.source_id)),
        retrieveItems(ctx, itemSources, loaded.fields.pricing_policy.value),
    ]);
    const candidates = results.flat();
    candidates.sort((a, b) => b.score - a.score || PRIORITY[a.source_type]! - PRIORITY[b.source_type]!);

    const chunks: KnowledgeChunk[] = [];
    let budget = MAX_TOTAL_CHARS;
    for (const c of candidates) {
        if (chunks.length >= topK) break;
        if (c.text.length > budget && chunks.length > 0) continue;
        budget -= c.text.length;
        // internal text is never flagged quotable, whatever a producer set
        chunks.push(c.classification === "internal" ? { ...c, quotable: false } : c);
    }
    if (input.recordUsage) {
        const docIds = [...new Set(chunks.filter((c) => c.source_type === "doc").map((c) => c.source_id))];
        if (docIds.length) await noteDocUsage(input.workspaceId, docIds, chunks);
    }
    return { chunks, unknown: chunks.length === 0, warnings: [...new Set(warnings)], diagnostics: { ...base, candidates: candidates.length } };
}

/** "Where this is used": each doc read this turn is noted for the bot jobs it is tagged with (the reply job when it was attached by hand). */
async function noteDocUsage(workspaceId: string, docIds: string[], chunks: KnowledgeChunk[]): Promise<void> {
    try {
        const rows = (await query(`SELECT doc_id, job FROM doc_ai_jobs WHERE workspace_id = ? AND doc_id IN (${mark(docIds.length)})`, [workspaceId, ...docIds])) as { doc_id: string; job: string }[];
        const jobsOf = new Map<string, AiJob[]>();
        for (const r of rows) if (isAiJob(r.job) && (BOT_JOBS as readonly string[]).includes(r.job)) jobsOf.set(r.doc_id, [...(jobsOf.get(r.doc_id) ?? []), r.job]);
        const uses: { doc_id: string; job: AiJob; version: number }[] = [];
        for (const id of docIds) {
            const version = chunks.find((c) => c.source_id === id && c.version != null)?.version ?? 0;
            for (const job of jobsOf.get(id) ?? ["outreach_replies" as AiJob]) uses.push({ doc_id: id, job, version });
        }
        await recordDocUsage(workspaceId, uses);
    } catch { /* usage notes never get in the way of a reply */ }
}

// ---------------------------------------------------------------------------
// Read-only check of the Vectorize metadata indexes
// ---------------------------------------------------------------------------

/** workspaceId and document_id are needed by the bot's filter; campaignId and userId are kept for the legacy filters. */
export const VECTORIZE_METADATA_INDEXES = [
    { property: "workspaceId", required: true },
    { property: "document_id", required: true },
    { property: "campaignId", required: false },
    { property: "userId", required: false },
] as const;

export type VectorizeCheck = {
    configured: boolean;
    ok: boolean;
    indexes: Record<string, "present" | "missing" | "unknown">;
    missing_required: string[];
    probe: { accepted: boolean | null; matches: number | null; filter_applied: boolean | null };
    errors: string[];
    note: string;
};

/**
 * Reports whether the Vectorize filter the bot depends on works. It only reads: one GET that lists the metadata indexes
 * and one query with a probe filter that no vector can match (so the answer must be zero matches; a non-zero count means
 * the filter is being ignored). Nothing is ever written, created or deleted. Cloudflare only indexes vectors inserted AFTER
 * a metadata index exists, so documents indexed earlier must be re-indexed (see scripts/cloudflare-vectorize-setup.md).
 */
export async function checkVectorizeMetadataIndexes(fetchImpl: typeof fetch = fetch): Promise<VectorizeCheck> {
    const indexName = process.env.CF_VECTORIZE_INDEX_NAME;
    const accountId = process.env.CF_ACCOUNT_ID;
    const apiToken = process.env.CF_API_TOKEN;
    const note = "Vectors stored before a metadata index existed are not covered by it and must be re-indexed.";
    const indexes: VectorizeCheck["indexes"] = Object.fromEntries(VECTORIZE_METADATA_INDEXES.map((i) => [i.property, "unknown" as const]));
    if (!indexName || !accountId || !apiToken) {
        return { configured: false, ok: false, indexes, missing_required: [], probe: { accepted: null, matches: null, filter_applied: null }, errors: ["CF_VECTORIZE_INDEX_NAME, CF_ACCOUNT_ID and CF_API_TOKEN are not all set"], note };
    }
    const base = `https://api.cloudflare.com/client/v4/accounts/${accountId}/vectorize/v2/indexes/${indexName}`;
    const headers = { Authorization: `Bearer ${apiToken}`, "Content-Type": "application/json" };
    const errors: string[] = [];
    const probe: VectorizeCheck["probe"] = { accepted: null, matches: null, filter_applied: null };

    try {
        const res = await fetchImpl(`${base}/metadata_index/list`, { method: "GET", headers });
        const json: any = await res.json().catch(() => null);
        if (!res.ok || json?.success === false) errors.push(`metadata index list failed: ${res.status}`);
        else {
            const listed = new Set<string>((json?.result?.metadataIndexes ?? []).map((m: any) => String(m.propertyName)));
            for (const i of VECTORIZE_METADATA_INDEXES) indexes[i.property] = listed.has(i.property) ? "present" : "missing";
        }
    } catch (err: any) {
        errors.push(`metadata index list failed: ${err?.message ?? "network error"}`);
    }
    try {
        const res = await fetchImpl(`${base}/query`, {
            method: "POST",
            headers,
            body: JSON.stringify({
                vector: new Array(384).fill(0.01),
                topK: 1,
                returnMetadata: "none",
                filter: { workspaceId: { $eq: "__plutomis_probe__" }, document_id: { $in: ["__plutomis_probe__"] } },
            }),
        });
        const json: any = await res.json().catch(() => null);
        probe.accepted = res.ok && json?.success !== false;
        if (probe.accepted) {
            probe.matches = Array.isArray(json?.result?.matches) ? json.result.matches.length : Number(json?.result?.count ?? 0);
            probe.filter_applied = probe.matches === 0;
        } else errors.push(`probe query rejected: ${res.status}`);
    } catch (err: any) {
        probe.accepted = false;
        errors.push(`probe query failed: ${err?.message ?? "network error"}`);
    }
    const missingRequired = VECTORIZE_METADATA_INDEXES.filter((i) => i.required && indexes[i.property] !== "present").map((i) => i.property as string);
    const ok = errors.length === 0 && missingRequired.length === 0 && probe.accepted === true && probe.filter_applied === true;
    return { configured: true, ok, indexes, missing_required: missingRequired, probe, errors, note };
}
