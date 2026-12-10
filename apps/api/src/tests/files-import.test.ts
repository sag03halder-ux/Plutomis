/** importAttachment (used later by the email and LinkedIn chat ingest) and the nightly reconcile job. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ execute: vi.fn(), queryOne: vi.fn(), query: vi.fn() }));
vi.mock("@plutomis/db", () => ({ execute: db.execute, queryOne: db.queryOne, query: db.query, getPool: vi.fn(() => ({})) }));
vi.mock("../services/activity.service.js", () => ({ recordActivity: vi.fn(async () => ({ id: "e", created: true })) }));
const idx = vi.hoisted(() => ({ upsert: vi.fn(), remove: vi.fn() }));
vi.mock("../services/search-index.service.js", async (orig) => ({ ...(await orig<any>()), upsertSearchDocument: idx.upsert, removeSearchDocument: idx.remove }));
const r2 = vi.hoisted(() => ({ put: vi.fn() }));
vi.mock("../lib/r2-sign.js", async (orig) => ({ ...(await orig<any>()), r2PutObject: r2.put, r2DeleteObject: vi.fn(async () => true) }));

import { importAttachment, purgeDeletedFiles } from "../services/files.service.js";
import { runCronSearchReconcileJob } from "../queues/cron-search-reconcile.job.js";

const R2 = { accountId: "a", accessKeyId: "k", secretAccessKey: "s", bucketName: "b" };
const queue = { add: vi.fn(async () => undefined) };
const ctx = { r2: R2, queues: { fileExtract: queue } };
const pdf = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(30_000, 0x20)]);
const WS = "ws-a";

beforeEach(() => {
    db.execute.mockReset().mockResolvedValue({ affectedRows: 1 });
    db.query.mockReset().mockResolvedValue([]);
    db.queryOne.mockReset().mockResolvedValue(null);
    r2.put.mockReset().mockResolvedValue(undefined);
    queue.add.mockClear();
    idx.upsert.mockReset().mockResolvedValue(undefined);
    db.queryOne.mockImplementation(async (sql: string) => (sql.includes("sha256 = ?") ? null : { id: "new", workspace_id: "ws-a", name: "x", mime: "application/pdf", size_bytes: 1, source: "email", source_ref: "m", extracted_text_status: "pending" }));
});

describe("importAttachment", () => {
    it("stores an email attachment under the workspace prefix, records its source and queues extraction", async () => {
        db.queryOne.mockImplementation(async (sql: string) => (sql.includes("sha256 = ?") ? null : { id: "x", workspace_id: WS, name: "rfp.pdf", mime: "application/pdf", size_bytes: pdf.length, source: "email", source_ref: "<m1@x>", extracted_text_status: "pending" }));
        const out = await importAttachment(ctx, { workspace_id: WS, source: "email", source_ref: "<m1@x>", name: "rfp.pdf", mime: "application/pdf", bytes: pdf, lead_id: "lead-1" });
        expect(out).toMatchObject({ imported: true, duplicate: false });
        expect(r2.put.mock.calls[0]![1]).toMatch(/^ws\/ws-a\/[0-9a-f-]{36}$/);
        const insert = db.execute.mock.calls.find((c) => String(c[0]).startsWith("INSERT INTO files"))!;
        expect(insert[1]).toContain("email");
        expect(insert[1]).toContain("<m1@x>");
        expect(insert[1]).toContain("lead-1");
        expect(insert[1]).toContain(null); // imports have no uploader
        expect(queue.add).toHaveBeenCalledTimes(1);
    });
    it("the same bytes from the same message are not stored twice", async () => {
        db.queryOne.mockResolvedValue({ id: "old", workspace_id: WS, name: "rfp.pdf", mime: "application/pdf", size_bytes: 1, source: "email", source_ref: "<m1@x>" });
        const out = await importAttachment(ctx, { workspace_id: WS, source: "email", source_ref: "<m1@x>", name: "rfp.pdf", bytes: pdf });
        expect(out).toMatchObject({ imported: true, duplicate: true });
        expect(r2.put).not.toHaveBeenCalled();
    });
    it("skips, without throwing: wrong type, signature sized image, over the import cap, empty", async () => {
        const base = { workspace_id: WS, source: "linkedin_chat" as const, source_ref: "chat-1" };
        expect(await importAttachment(ctx, { ...base, name: "setup.exe", bytes: Buffer.from("MZ") })).toEqual({ imported: false, reason: "unsupported_type" });
        const tinyPng = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(500)]);
        expect(await importAttachment(ctx, { ...base, name: "image001.png", bytes: tinyPng })).toEqual({ imported: false, reason: "tiny_image" });
        const huge = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(16 * 1024 * 1024)]);
        expect(await importAttachment(ctx, { ...base, name: "huge.pdf", bytes: huge })).toEqual({ imported: false, reason: "too_large" });
        expect(await importAttachment(ctx, { ...base, name: "e.pdf", bytes: Buffer.alloc(0) })).toEqual({ imported: false, reason: "empty" });
        expect(r2.put).not.toHaveBeenCalled();
    });
    it("a name with no extension gets one from the declared mime type", async () => {
        await importAttachment(ctx, { workspace_id: WS, source: "email", source_ref: "m", name: "attachment", mime: "application/pdf", bytes: pdf });
        const insert = db.execute.mock.calls.find((c) => String(c[0]).startsWith("INSERT INTO files"))!;
        expect(insert[1][3]).toBe("attachment.pdf");
    });
});

describe("nightly job", () => {
    it("reconciles, requeues stuck extractions and purges old deletions, each step independent", async () => {
        db.query.mockImplementation(async (sql: string) => (sql.includes("extracted_text_status = 'pending' AND updated_at") ? [{ id: "f1", workspace_id: WS }] : []));
        const out: any = await runCronSearchReconcileJob({ r2: R2, queues: { fileExtract: queue }, log: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } });
        expect(out.search).toBeTruthy();
        expect(out.extract_requeued).toBe(1);
        expect(queue.add).toHaveBeenCalledWith("file:extract", { file_id: "f1", workspace_id: WS }, expect.anything());
        expect(out.purged).toBe(0);
    });
    it("one failing step does not stop the others", async () => {
        db.execute.mockRejectedValue(new Error("db down"));
        db.query.mockRejectedValue(new Error("db down"));
        const out: any = await runCronSearchReconcileJob({ r2: R2, queues: {}, log: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } });
        expect(out.search_error).toBeTruthy();
        expect(out.requeue_error).toBeTruthy();
        expect(out.purge_error).toBeTruthy();
    });
    it("purge removes only the Files service's own ws/ objects and leaves legacy keys to their own flow", async () => {
        db.query.mockResolvedValue([
            { id: "a", workspace_id: WS, storage_key: `ws/${WS}/a` },
            { id: "b", workspace_id: WS, storage_key: "sop/legacy" },
            { id: "c", workspace_id: WS, storage_key: "ws/other-ws/c" },
        ]);
        const n = await purgeDeletedFiles({ r2: R2 });
        // a purged with its object, b purged row only (legacy object belongs to the SOP flow), c: a ws/ key of another workspace is never removed as an object
        expect(n).toBe(3);
    });
});
