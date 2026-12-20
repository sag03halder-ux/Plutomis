import { execute } from "@plutomis/db";
import { sopBucketId, workspaceOwnsStorageObject } from "../../lib/storage-objects.js";

/** An error from the document search service in plain words. The service's own answer stays on `detail` (for the server log), out of the message. */
function searchServiceError(what: string, status: number, detail: string): Error {
    return Object.assign(new Error(`${what} (${status}). Try again in a few minutes.`), { detail: detail.slice(0, 2000) });
}
function getCfConfig() {
    const indexName = process.env.CF_VECTORIZE_INDEX_NAME;
    const accountId = process.env.CF_ACCOUNT_ID;
    const apiToken = process.env.CF_API_TOKEN;
    if (!indexName || !accountId || !apiToken) {
        throw new Error("CF_VECTORIZE_INDEX_NAME, CF_ACCOUNT_ID, and CF_API_TOKEN are required for SOP RAG");
    }
    return { indexName, accountId, apiToken };
}
export async function generateEmbedding(text) {
    const { accountId, apiToken } = getCfConfig();
    const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/@cf/baai/bge-small-en-v1.5`;
    const response = await fetch(url, {
        method: "POST",
        headers: {
            Authorization: `Bearer ${apiToken}`,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({ text: [text] }),
    });
    if (!response.ok) {
        throw searchServiceError("The document search service could not read the text", response.status, await response.text());
    }
    const result = (await response.json());
    if (!result.success) {
        throw searchServiceError("The document search service could not read the text", 200, JSON.stringify(result.errors));
    }
    const embedding = result.result?.data?.[0];
    if (!embedding) {
        throw new Error("The document search service answered in an unexpected form.");
    }
    return embedding;
}
export async function extractTextFromPDF(pdfBuffer) {
    const pdfParse = await import("pdf-parse");
    const pdf = pdfParse.default ?? pdfParse;
    const data = await pdf(pdfBuffer);
    return data.text ?? "";
}
export function chunkText(text, chunkSize = 1000, overlap = 200) {
    const chunks = [];
    let start = 0;
    while (start < text.length) {
        const end = Math.min(start + chunkSize, text.length);
        const chunk = text.slice(start, end).trim();
        if (chunk.length > 0) {
            chunks.push({ text: chunk, start, end });
        }
        start += chunkSize - overlap;
    }
    return chunks;
}
export async function storeVectorsInVectorize(vectors) {
    const { indexName, accountId, apiToken } = getCfConfig();
    const ndjsonBody = vectors.map((v) => JSON.stringify(v)).join("\n");
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/vectorize/v2/indexes/${indexName}/insert`, {
        method: "POST",
        headers: {
            Authorization: `Bearer ${apiToken}`,
            "Content-Type": "application/x-ndjson",
        },
        body: ndjsonBody,
    });
    if (!response.ok) {
        throw searchServiceError("The document search service could not save the document", response.status, await response.text());
    }
    return response.json();
}
export async function searchVectorize(queryEmbedding, topK = 5, options = {}) {
    const { indexName, accountId, apiToken } = getCfConfig();
    // Cloudflare Vectorize caps topK at 50 when returnMetadata is "all".
    // Our caller in getSOPContext() asks for topK*3 to filter later — that's
    // what blew past the limit. We clamp here so callers can pass any number
    // and we still respect the API contract.
    const safeTopK = Math.min(Math.max(1, topK), 50);
    const requestBody = {
        vector: queryEmbedding,
        topK: safeTopK,
        returnMetadata: "all",
    };
    // The tenant filter runs inside the Vectorize query, so a small workspace is not crowded out of the global top 50 by
    // other customers' vectors. Needs metadata indexes on `workspaceId` and `document_id` (see getSOPContext).
    const filter: Record<string, unknown> = {};
    if (options.document_ids?.length) filter.document_id = { $in: options.document_ids };
    if (options.workspace_id) filter.workspaceId = { $eq: options.workspace_id };
    if (Object.keys(filter).length > 0) requestBody.filter = filter;
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/vectorize/v2/indexes/${indexName}/query`, {
        method: "POST",
        headers: {
            Authorization: `Bearer ${apiToken}`,
            "Content-Type": "application/json",
        },
        body: JSON.stringify(requestBody),
    });
    if (!response.ok) {
        throw searchServiceError("The document search service could not run the search", response.status, await response.text());
    }
    const result = (await response.json());
    return result.result?.matches ?? [];
}
export async function deleteDocumentVectors(fileId, totalChunks, log) {
    const { indexName, accountId, apiToken } = getCfConfig();
    const vectorIds = Array.from({ length: totalChunks }, (_, i) => `${fileId}_${i}`);
    const MAX_IDS = 1000;
    let totalDeleted = 0;
    for (let i = 0; i < vectorIds.length; i += MAX_IDS) {
        const batch = vectorIds.slice(i, i + MAX_IDS);
        const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/vectorize/v2/indexes/${indexName}/delete_by_ids`, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${apiToken}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({ ids: batch }),
        });
        if (!response.ok) {
            throw searchServiceError("The document search service could not remove the document", response.status, await response.text());
        }
        const result = (await response.json());
        totalDeleted += result.result?.deleted ?? batch.length;
        log?.info({ batch: i / MAX_IDS + 1, deleted: batch.length }, "[RAG] Deleted vector batch");
    }
    return { success: true, deleted_count: totalDeleted, total_requested: totalChunks };
}
export async function deleteDocumentVectorsBySearch(fileId, log) {
    // Cloudflare Vectorize caps topK at 50 with returnMetadata="all".
    // We can't bulk-find all vectors for a document in one call, but we can
    // page through results by using a unique metadata filter and smaller topK.
    // 50 is the practical max per query.
    const dummyVector = new Array(384).fill(0);
    const matches = await searchVectorize(dummyVector, 50, { document_ids: [fileId] });
    if (matches.length === 0) {
        return { success: true, deleted_count: 0, total_found: 0, warning: "No vectors found to delete" };
    }
    const { indexName, accountId, apiToken } = getCfConfig();
    const vectorIds = matches.map((m) => m.id);
    let totalDeleted = 0;
    for (let i = 0; i < vectorIds.length; i += 1000) {
        const batch = vectorIds.slice(i, i + 1000);
        const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/vectorize/v2/indexes/${indexName}/delete_by_ids`, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${apiToken}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({ ids: batch }),
        });
        if (!response.ok) {
            throw searchServiceError("The document search service could not remove the document", response.status, await response.text());
        }
        const result = (await response.json());
        totalDeleted += result.result?.deleted ?? batch.length;
    }
    log?.info({ fileId, totalDeleted }, "[RAG] Search-based vector deletion complete");
    return {
        success: true,
        deleted_count: totalDeleted,
        total_found: vectorIds.length,
        warning: matches.length >= 50 ? "Search hit 50 result limit; some vectors may remain" : undefined,
    };
}
export async function getSOPContext(conversationHistory, currentMessage, documentIds, log, userId, campaignId, workspaceId) {
    if (!documentIds.length)
        return null;
    try {
        const recentMessages = conversationHistory
            .slice(-3)
            .map((msg) => msg.text || msg.content || "")
            .join(" ");
        const queryText = `${recentMessages} ${currentMessage || ""}`.trim();
        if (queryText.length < 10) {
            log?.info("[RAG] Query text too short, skipping");
            return null;
        }
        const queryEmbedding = await generateEmbedding(queryText);
        // Cloudflare Vectorize caps topK at 50 with returnMetadata="all".
        const targetTopK = Math.min(Math.max(parseInt(process.env.RAG_TOP_K || "5", 10) || 5, 1), 50);
        let relevant = [];
        if (workspaceId) {
            // 1. The tenant (and document) filter inside the query. This is the normal path.
            try {
                relevant = await searchVectorize(queryEmbedding, targetTopK, { document_ids: documentIds, workspace_id: workspaceId });
            }
            catch (err) {
                log?.warn?.({ error: err instanceof Error ? err.message : String(err) }, "[RAG] Filtered query failed, using the fallback");
            }
        }
        if (!relevant.length) {
            // 2. Fallback for vectors the filter cannot see (stored before `workspaceId` had a metadata index, or stored
            // without it): over-fetch the global top 50 and keep only this campaign's documents, and only vectors that are
            // provably this workspace's: the vector says so, or the legacy ownership record does. Cross-tenant vectors
            // are fetched here but never used. Recall is limited to what the global top 50 holds.
            const allMatches = await searchVectorize(queryEmbedding, 50);
            const owned = new Map();
            const isMine = async (match) => {
                const meta = match.metadata ?? {};
                if (!workspaceId) return true; // callers without a workspace (none today) keep the old behaviour
                if (meta.workspaceId) return meta.workspaceId === workspaceId;
                const docId = String(meta.document_id ?? "");
                if (!owned.has(docId)) owned.set(docId, await workspaceOwnsStorageObject(sopBucketId(), docId, workspaceId));
                return owned.get(docId);
            };
            const candidates = allMatches.filter((match) => documentIds.includes(String(match.metadata?.document_id ?? "")));
            relevant = [];
            for (const match of candidates) {
                if (await isMine(match)) relevant.push(match);
                if (relevant.length >= targetTopK) break;
            }
        }
        if (!relevant.length) {
            log?.info({ userId, campaignId, workspaceId }, "[RAG] No matching SOP chunks after filter");
            return null;
        }
        return relevant
            .map((match, idx) => {
            const text = String(match.metadata?.text ?? "");
            const docName = String(match.metadata?.document_name ?? "Unknown");
            return `[SOP Reference ${idx + 1} from ${docName}]\n${text}`;
        })
            .join("\n\n");
    }
    catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        log?.warn({ error: msg }, "[RAG] Failed to retrieve SOP context");
        return null;
    }
}
export async function buildAndStoreSOPVectors(input, log, _db) {
    const chunkSize = parseInt(process.env.CHUNK_SIZE || "1000", 10);
    const chunkOverlap = parseInt(process.env.CHUNK_OVERLAP || "200", 10);
    let fullText = input.plainText ?? "";
    if (!fullText) {
        if (!input.pdfBuffer) {
            throw new Error("Either pdfBuffer or plainText is required");
        }
        fullText = await extractTextFromPDF(input.pdfBuffer);
    }
    if (!fullText.trim()) {
        throw new Error("No text extracted from document");
    }
    const chunks = chunkText(fullText, chunkSize, chunkOverlap);
    const vectors = [];
    // how many chunks reached sop_chunks (the text of record); the indexer only drops the stored PDF when all of them did
    let chunksStored = 0;
    for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        const embedding = await generateEmbedding(chunk.text);
        vectors.push({
            id: `${input.fileId}_${i}`,
            values: embedding,
            metadata: {
                ...(input.userId && { userId: input.userId }),
                ...(input.campaignId && { campaignId: input.campaignId }),
                ...(input.workspaceId && { workspaceId: input.workspaceId }),
                document_id: input.fileId,
                document_name: input.fileName,
                chunk_index: i,
                chunk_size: chunk.text.length,
                text: chunk.text.substring(0, 500),
                uploaded_at: new Date().toISOString(),
            },
        });
        // The mirror in sop_chunks (the delete flow counts chunks from it). It used to run only when a db argument was
        // passed, and the indexer never passed one, so the table stayed empty. A failure here must not fail the index.
        try {
            await execute(`INSERT INTO sop_chunks (id, document_id, document_name, chunk_index, text, embedding, metadata, workspace_id, created_at, updated_at)
         VALUES (UUID(), ?, ?, ?, ?, ?, ?, ?, NOW(3), NOW(3))`, [
                input.fileId,
                input.fileName,
                i,
                chunk.text,
                JSON.stringify(embedding),
                JSON.stringify({
                    userId: input.userId ?? null,
                    campaignId: input.campaignId ?? null,
                    workspaceId: input.workspaceId ?? null,
                    vector_id: `${input.fileId}_${i}`,
                }),
                input.workspaceId ?? null,
            ]);
            chunksStored++;
        }
        catch (err) {
            log?.warn?.({ error: err instanceof Error ? err.message : String(err) }, "[RAG] sop_chunks insert failed");
        }
        if ((i + 1) % 10 === 0) {
            log.info({ processed: i + 1, total: chunks.length }, "[RAG] Embedding progress");
        }
    }
    await storeVectorsInVectorize(vectors);
    log.info({ fileId: input.fileId, vectors: vectors.length }, "[RAG] Vectors stored in Vectorize");
    return {
        chunks: vectors.length,
        chunks_stored: chunksStored,
        total_chunks: chunks.length,
        document_id: input.fileId,
        document_name: input.fileName,
    };
}
