/**
 * Integration test: SOP RAG workflow
 *
 * Tests the full SOP upload → index → retrieval chain:
 *   1. indexSOPDocument() — extracts chunks, embeds via CF AI, stores in Vectorize
 *   2. deleteSOPDocument() — purges vectors + optional R2 object
 *   3. getSOPContext() — retrieves relevant chunks for a query
 *
 * Pure unit/integration: no live DB, no real R2, no real Cloudflare APIs.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// Set Cloudflare env vars before importing anything that reads them
process.env.CF_ACCOUNT_ID = "test-account";
process.env.CF_API_TOKEN = "test-token";
process.env.CF_VECTORIZE_INDEX_NAME = "test-index";

// --- Fixtures --------------------------------------------------------------
const FILE_ID = "doc-1234-abcd";
const WORKSPACE_ID = "workspace-001";
const CAMPAIGN_ID = "22222222-2222-2222-2222-222222222222";

const SAMPLE_PDF_TEXT = `
  Welcome to the Sales SOP. First, greet the prospect warmly.
  Ask about their current challenges. Listen actively.
  Present solutions that match their needs. Handle objections with empathy.
  Close with a clear call to action. Follow up within 24 hours.
`;

// --- Module-level mocks ----------------------------------------------------
const executeMock = vi.hoisted(() => vi.fn().mockResolvedValue([]));
const queryMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const queryOneMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const logMock = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@plutomis/db", () => ({
  queryOne: queryOneMock,
  query: queryMock,
  execute: executeMock,
  getPool: vi.fn(() => ({})),
}));

// Mock r2-storage — deleteR2Object is called by deleteSOPDocument
vi.mock("../services/sop/r2-storage.js", () => ({
  deleteR2Object: vi.fn().mockResolvedValue(true),
  downloadR2Object: vi.fn().mockResolvedValue(Buffer.from("fake-pdf")),
}));

// pdf-parse on the fake bytes: the indexer reads the text from the "PDF"
vi.mock("pdf-parse", () => ({ default: vi.fn(async () => ({ text: "Greet the prospect warmly. Ask about their current challenges. Close with a clear call to action." })) }));

// --- Mock fetch for Cloudflare Vectorize / AI + R2 ---------------------------
const originalFetch = globalThis.fetch;

beforeEach(() => {
  vi.clearAllMocks();

  globalThis.fetch = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url.includes("/ai/run/@cf/")) {
      // Cloudflare AI embed → return 384-dim vector
      return {
        ok: true,
        json: () =>
          Promise.resolve({
            success: true,
            result: { data: [Array(384).fill(0.01)] },
          }),
      } as Response;
    }

    if (url.includes("/vectorize/v2/indexes/")) {
      if (url.includes("/insert")) {
        return {
          ok: true,
          json: () => Promise.resolve({}),
        } as Response;
      }
      if (url.includes("/query")) {
        return {
          ok: true,
          json: () =>
            Promise.resolve({
              result: {
                matches: [
                  {
                    id: `${FILE_ID}_0`,
                    score: 0.95,
                    metadata: {
                      document_id: FILE_ID,
                      document_name: "Sales SOP",
                      text: "Greet the prospect warmly.",
                    },
                  },
                  {
                    id: `${FILE_ID}_1`,
                    score: 0.88,
                    metadata: {
                      document_id: FILE_ID,
                      document_name: "Sales SOP",
                      text: "Ask about their current challenges.",
                    },
                  },
                ],
              },
            }),
        } as Response;
      }
      if (url.includes("/delete_by_ids")) {
        return {
          ok: true,
          json: () => Promise.resolve({ result: { deleted: 5 } }),
        } as Response;
      }
    }

    if (url.includes(".r2.cloudflarestorage.com")) {
      return { ok: true, status: 204 } as Response;
    }

    return originalFetch(url, _init);
  });
});

afterAll(() => {
  globalThis.fetch = originalFetch;
});

// --- Imports under test ----------------------------------------------------
import { indexSOPDocument } from "../services/sop/index-sop-document.service.js";
import { deleteSOPDocument } from "../services/sop/delete-sop-document.service.js";
import { getSOPContext, generateEmbedding, chunkText } from "../services/sop/rag.js";

// --- Tests ----------------------------------------------------------------
describe("chunkText", () => {
  it("splits text into overlapping chunks", () => {
    const chunks = chunkText("ABCDEFGHIJ", 4, 2);
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    expect(chunks[0].text).toBe("ABCD");
    expect(chunks[1].text).toBe("CDEF");
  });

  it("handles text shorter than chunk size", () => {
    const chunks = chunkText("Short", 1000, 200);
    expect(chunks.length).toBe(1);
    expect(chunks[0].text).toBe("Short");
  });

  it("trims empty chunks", () => {
    const chunks = chunkText("   \n\n  ", 100, 20);
    expect(chunks.length).toBe(0);
  });
});

describe("generateEmbedding", () => {
  it("calls Cloudflare AI embed and returns vector", async () => {
    const embedding = await generateEmbedding("Hello world");
    expect(globalThis.fetch).toHaveBeenCalledWith(
      expect.stringContaining("/ai/run/@cf/baai/bge-small-en-v1.5"),
      expect.objectContaining({ method: "POST" })
    );
    expect(embedding).toHaveLength(384);
  });

  it("throws when CF AI returns non-success", async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ success: false, errors: ["model not found"] }),
      } as Response)
    );
    await expect(generateEmbedding("test")).rejects.toThrow("The document search service could not read the text");
  });
});

describe("indexSOPDocument", () => {
  it("indexes plain-text content and stores vectors", async () => {
    const result = await indexSOPDocument(
      {},
      null, // no R2 — using plainText
      {
        content: SAMPLE_PDF_TEXT,
        fileId: FILE_ID,
        fileName: "sales-sop.txt",
        workspaceId: WORKSPACE_ID,
        campaignId: CAMPAIGN_ID,
      },
      logMock
    );

    expect(result.success).toBe(true);
    expect(result.chunks_indexed).toBeGreaterThan(0);
    expect(result.document_id).toBe(FILE_ID);
    // sop_chunks table inserts
    expect(executeMock).toHaveBeenCalled();
    // Vectorize insert called
    expect(globalThis.fetch).toHaveBeenCalledWith(
      expect.stringContaining("/vectorize/v2/indexes/"),
      expect.objectContaining({ method: "POST" })
    );
  });

  it("test_mode skips RAG indexing entirely", async () => {
    const result = await indexSOPDocument(
      {},
      null,
      {
        content: SAMPLE_PDF_TEXT,
        fileId: FILE_ID,
        fileName: "test.txt",
        test_mode: true,
      },
      logMock
    );

    expect(result.success).toBe(true);
    expect(result.test_mode).toBe(true);
    // No Vectorize insert in test mode
    expect(globalThis.fetch).not.toHaveBeenCalledWith(
      expect.stringContaining("/vectorize/v2/indexes/"),
      expect.anything()
    );
  });

  it("throws when neither pdfBuffer nor content is provided", async () => {
    // Code checks R2 download path first when fileId is present but no content
    await expect(
      indexSOPDocument({}, null, { fileId: FILE_ID }, logMock)
    ).rejects.toThrow("File storage is not configured");
  });

  it("deletes existing sop_chunks before re-indexing", async () => {
    await indexSOPDocument(
      {},
      null,
      { content: "New content", fileId: FILE_ID, fileName: "v2.txt" },
      logMock
    );

    // First call should be DELETE of old chunks
    const deleteCall = executeMock.mock.calls.find(([sql]) =>
      sql.includes("DELETE FROM sop_chunks")
    );
    expect(deleteCall).toBeDefined();
    expect(deleteCall![1]).toContain(FILE_ID);
  });
});

describe("indexSOPDocument removes the PDF once it is indexed", () => {
  const r2 = { accountId: "a", accessKeyId: "k", secretAccessKey: "s", bucketName: "b", publicUrl: "https://x.r2.dev" };

  it("after chunks and vectors are stored it deletes the R2 object and says so; the database is not asked to drop the ownership row", async () => {
    const { deleteR2Object, downloadR2Object } = await import("../services/sop/r2-storage.js");
    const result: any = await indexSOPDocument({}, r2, { fileId: FILE_ID, fileName: "sop.pdf", bucketId: "sop", workspaceId: WORKSPACE_ID }, logMock);
    expect(result.success).toBe(true);
    expect(downloadR2Object).toHaveBeenCalledWith(r2, "sop", FILE_ID);
    expect(deleteR2Object).toHaveBeenCalledWith(r2, "sop", FILE_ID);
    expect(result.original_file_removed).toBe(true);
    expect(result.warnings).toEqual([]);
    // the chunks were stored before the object went (storage_objects is never touched by the indexer)
    expect(executeMock.mock.calls.some(([sql]) => String(sql).includes("INSERT INTO sop_chunks"))).toBe(true);
    expect(executeMock.mock.calls.some(([sql]) => String(sql).includes("storage_objects"))).toBe(false);
  });

  it("a failed delete never fails the index: it is a warning and the log says why", async () => {
    const { deleteR2Object } = await import("../services/sop/r2-storage.js");
    (deleteR2Object as any).mockRejectedValueOnce(new Error("network down"));
    const result: any = await indexSOPDocument({}, r2, { fileId: FILE_ID, fileName: "sop.pdf", workspaceId: WORKSPACE_ID }, logMock);
    expect(result.success).toBe(true);
    expect(result.original_file_removed).toBe(false);
    expect(result.warnings).toEqual([expect.stringMatching(/could not be removed/)]);
    expect(logMock.warn).toHaveBeenCalledWith(expect.objectContaining({ error: "network down" }), expect.stringContaining("R2 delete after indexing failed"));
    // a refusal (not ok, not 404) is a warning too
    (deleteR2Object as any).mockResolvedValueOnce(false);
    const refused: any = await indexSOPDocument({}, r2, { fileId: FILE_ID, fileName: "sop.pdf", workspaceId: WORKSPACE_ID }, logMock);
    expect(refused.success).toBe(true);
    expect(refused.warnings).toHaveLength(1);
  });

  it("never deletes when indexing failed (no text, embedding or vector store error)", async () => {
    const { deleteR2Object } = await import("../services/sop/r2-storage.js");
    const pdfParse: any = (await import("pdf-parse")).default;
    pdfParse.mockResolvedValueOnce({ text: "   " });
    await expect(indexSOPDocument({}, r2, { fileId: FILE_ID, fileName: "sop.pdf" }, logMock)).rejects.toThrow("No text extracted");
    expect(deleteR2Object).not.toHaveBeenCalled();

    const okFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url: string) => {
      if (url.includes("/ai/run/@cf/")) return { ok: true, json: async () => ({ success: true, result: { data: [Array(384).fill(0.01)] } }) } as Response;
      if (url.includes("/vectorize/v2/indexes/")) return { ok: false, status: 500, text: async () => "boom", json: async () => ({ success: false }) } as unknown as Response;
      return { ok: true, status: 204 } as Response;
    }) as any;
    await expect(indexSOPDocument({}, r2, { fileId: FILE_ID, fileName: "sop.pdf" }, logMock)).rejects.toThrow();
    expect(deleteR2Object).not.toHaveBeenCalled();
    globalThis.fetch = okFetch;
  });

  it("keeps the PDF when the chunk rows could not all be saved", async () => {
    const { deleteR2Object } = await import("../services/sop/r2-storage.js");
    executeMock.mockImplementation(async (sql: string) => {
      if (String(sql).includes("INSERT INTO sop_chunks")) throw new Error("db down");
      return [];
    });
    const result: any = await indexSOPDocument({}, r2, { fileId: FILE_ID, fileName: "sop.pdf" }, logMock);
    executeMock.mockReset().mockResolvedValue([]);
    expect(result.success).toBe(true);
    expect(deleteR2Object).not.toHaveBeenCalled();
    expect(result.original_file_removed).toBe(false);
    expect(result.warnings).toEqual([expect.stringMatching(/kept in storage/)]);
  });

  it("text indexed from pasted content has no stored PDF and never touches R2", async () => {
    const { deleteR2Object } = await import("../services/sop/r2-storage.js");
    const result: any = await indexSOPDocument({}, r2, { content: SAMPLE_PDF_TEXT, fileId: FILE_ID, fileName: "x.txt" }, logMock);
    expect(deleteR2Object).not.toHaveBeenCalled();
    expect(result.original_file_removed).toBe(false);
  });

  it("indexing an id whose PDF is already gone says so plainly and keeps the chunks it has", async () => {
    const { downloadR2Object } = await import("../services/sop/r2-storage.js");
    (downloadR2Object as any).mockRejectedValueOnce(new Error("File storage download failed (404)"));
    await expect(indexSOPDocument({}, r2, { fileId: FILE_ID, fileName: "sop.pdf", workspaceId: WORKSPACE_ID }, logMock)).rejects.toThrow(/no longer stored/);
    expect(executeMock.mock.calls.some(([sql]) => String(sql).includes("DELETE FROM sop_chunks"))).toBe(false);
  });
});

describe("getSopDocumentInfo (the campaign card, after the PDF is gone)", () => {
  it("reads name, size and chunk count from the database only", async () => {
    const { getSopDocumentInfo } = await import("../services/sop/sop-document-info.service.js");
    queryOneMock.mockReset()
      .mockResolvedValueOnce({ size_bytes: "2048" })
      .mockResolvedValueOnce({ name: "Sales SOP.pdf", cnt: 12 })
      .mockResolvedValueOnce(null);
    const info = await getSopDocumentInfo(WORKSPACE_ID, "sop", FILE_ID);
    expect(info).toEqual({ id: FILE_ID, name: "Sales SOP.pdf", size_bytes: 2048, chunk_count: 12 });
    expect(globalThis.fetch).not.toHaveBeenCalledWith(expect.stringContaining("r2.cloudflarestorage.com"), expect.anything());
  });
});

describe("getSOPContext", () => {
  it("returns null when no document IDs provided", async () => {
    const result = await getSOPContext([], "Hello", [], logMock, null, null, null);
    expect(result).toBeNull();
  });

  it("returns null when query text is too short", async () => {
    const result = await getSOPContext([], "Hi", [FILE_ID], logMock, null, null, null);
    expect(result).toBeNull();
  });

  it("embeds query and returns formatted SOP references", async () => {
    const history = [{ content: "How are you?" }];
    const result = await getSOPContext(
      history,
      "What is the first step?",
      [FILE_ID],
      logMock,
      null,
      CAMPAIGN_ID,
      WORKSPACE_ID
    );

    // CF AI embed was called for the query
    expect(globalThis.fetch).toHaveBeenCalledWith(
      expect.stringContaining("/ai/run/@cf/"),
      expect.anything()
    );
    // Vectorize query was called
    expect(globalThis.fetch).toHaveBeenCalledWith(
      expect.stringContaining("/vectorize/v2/indexes/"),
      expect.objectContaining({ method: "POST" })
    );
    expect(result).toContain("[SOP Reference 1 from Sales SOP]");
    expect(result).toContain("Greet the prospect warmly");
  });

  it("returns null when no matches pass document_id filter", async () => {
    // Override Vectorize to return a different document_id
    globalThis.fetch = vi.fn(async (url: string) => {
      if (url.includes("/vectorize/v2/indexes/") && url.includes("/query")) {
        return {
          ok: true,
          json: () =>
            Promise.resolve({
              result: {
                matches: [
                  {
                    id: "other-doc_0",
                    metadata: { document_id: "other-doc", text: "Unrelated" },
                  },
                ],
              },
            }),
        } as Response;
      }
      return originalFetch(url);
    });

    const result = await getSOPContext(
      [{ content: "Hello" }],
      "What is the first step?",
      [FILE_ID],
      logMock,
      null,
      CAMPAIGN_ID,
      WORKSPACE_ID
    );

    expect(result).toBeNull();
  });
});

describe("deleteSOPDocument", () => {
  it("deletes vectors by ID batch and removes DB records", async () => {
    queryOneMock.mockResolvedValue({ cnt: 5 });

    const result = await deleteSOPDocument(
      {},
      null,
      { file_id: FILE_ID, total_chunks: 5 },
      logMock
    );

    expect(result.success).toBe(true);
    expect(result.vectors_deleted).toBe(5);
    expect(executeMock).toHaveBeenCalledWith(
      expect.stringContaining("DELETE FROM sop_chunks"),
      [FILE_ID, null]
    );
  });

  it("falls back to search-based deletion when total_chunks not provided", async () => {
    queryOneMock.mockResolvedValue({ cnt: 0 });

    const result = await deleteSOPDocument({}, null, { file_id: FILE_ID }, logMock);

    expect(result.success).toBe(true);
    // Vectorize query + delete_by_ids called
    expect(globalThis.fetch).toHaveBeenCalledWith(
      expect.stringContaining("/vectorize/v2/indexes/"),
      expect.objectContaining({ method: "POST" })
    );
  });

  it("a document whose PDF is already gone deletes cleanly: vectors and chunks go, a missing object counts as removed", async () => {
    const { deleteR2Object } = await import("../services/sop/r2-storage.js");
    // the real deleteR2Object answers true for a 404; the mock stands for that
    (deleteR2Object as any).mockResolvedValueOnce(true);
    queryOneMock.mockResolvedValue({ cnt: 3 });
    const r2 = { accountId: "a", accessKeyId: "k", secretAccessKey: "s", bucketName: "b" };
    const result: any = await deleteSOPDocument({}, r2, { file_id: FILE_ID, total_chunks: 3, workspace_id: WORKSPACE_ID }, logMock);
    expect(result.success).toBe(true);
    expect(result.storage_deleted).toBe(true);
    expect(result.warnings).toEqual([]);
    expect(executeMock).toHaveBeenCalledWith(expect.stringContaining("DELETE FROM sop_chunks"), [FILE_ID, WORKSPACE_ID]);
  });

  it("deletes R2 storage when delete_storage is true", async () => {
    const r2 = {
      accountId: "test-account",
      accessKeyId: "test-key",
      secretAccessKey: "test-secret",
      publicUrl: "https://test.r2.dev",
    };

    await deleteSOPDocument(
      {},
      r2,
      { file_id: FILE_ID, delete_storage: true },
      logMock
    );

    // r2-storage mock should have been called
    const { deleteR2Object } = await import("../services/sop/r2-storage.js");
    expect(deleteR2Object).toHaveBeenCalled();
  });
});
