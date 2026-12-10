/**
 * The legacy storage and SOP routes now check who owns an object. Real routes and guard, fake registry (storage_objects)
 * with two workspaces, fake R2. Before this change download and delete accepted any bucket/file id from any member.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import multipart from "@fastify/multipart";

const WS_A = "aaaaaaaa-0000-4000-8000-00000000000a";
const WS_B = "bbbbbbbb-0000-4000-8000-00000000000b";

const state = vi.hoisted(() => ({ objects: [] as { bucket_id: string; file_id: string; workspace_id: string }[], executed: [] as string[] }));
const sop = vi.hoisted(() => ({ index: vi.fn(), del: vi.fn() }));
const sopInfo = vi.hoisted(() => ({ get: vi.fn() }));
const filesSvc = vi.hoisted(() => ({ createFile: vi.fn(), forget: vi.fn(), name: vi.fn() }));

vi.mock("@plutomis/db", () => ({
    getPool: vi.fn(() => ({})),
    queryOne: vi.fn(async (sql: string, p: any[]) => {
        if (sql.includes("FROM storage_objects")) return state.objects.find((o) => o.bucket_id === p[0] && o.file_id === p[1]) ?? null;
        return null;
    }),
    query: vi.fn(async () => []),
    execute: vi.fn(async (sql: string, p: any[]) => {
        state.executed.push(sql);
        if (sql.startsWith("INSERT IGNORE INTO storage_objects")) {
            if (state.objects.some((o) => o.bucket_id === p[0] && o.file_id === p[1])) return { affectedRows: 0 };
            state.objects.push({ bucket_id: p[0], file_id: p[1], workspace_id: p[2] });
            return { affectedRows: 1 };
        }
        if (sql.startsWith("DELETE FROM storage_objects")) {
            state.objects = state.objects.filter((o) => !(o.bucket_id === p[0] && o.file_id === p[1] && o.workspace_id === p[2]));
        }
        return { affectedRows: 1 };
    }),
}));
vi.mock("../lib/workspace-role.js", async (orig) => ({
    ...(await orig<any>()),
    resolveWorkspaceAccess: vi.fn(async (_u: string, ws: string) => (ws === WS_A || ws === WS_B ? { role: "member", source: "table" } : null)),
}));
vi.mock("../services/sop/index.js", () => ({ indexSOPDocument: sop.index, deleteSOPDocument: sop.del, getSOPContext: vi.fn() }));
vi.mock("../services/sop/sop-document-info.service.js", () => ({ getSopDocumentInfo: sopInfo.get }));
vi.mock("../services/files.service.js", () => ({ createFile: filesSvc.createFile, forgetLegacySopFile: filesSvc.forget, nameLegacySopFile: filesSvc.name }));
vi.mock("../lib/posthog-capture.js", () => ({ captureStorageUploaded: vi.fn(), captureSopPublished: vi.fn() }));

const own = (bucket: string, file: string, ws = WS_A) => state.objects.push({ bucket_id: bucket, file_id: file, workspace_id: ws });

describe("legacy storage and SOP routes check ownership", () => {
    let app: any;
    const fetched: { method: string; url: string }[] = [];
    const realFetch = globalThis.fetch;

    beforeAll(async () => {
        globalThis.fetch = vi.fn(async (url: any, init: any) => {
            if (String(url).includes("r2.cloudflarestorage.com")) {
                fetched.push({ method: init?.method, url: String(url) });
                return new Response(null, { status: init?.method === "DELETE" ? 204 : 200 });
            }
            return realFetch(url, init);
        }) as any;
        app = Fastify();
        await app.register(multipart);
        app.addContentTypeParser("application/pdf", { parseAs: "buffer" }, (_r: any, body: any, done: any) => done(null, body));
        app.decorateRequest("auth", null);
        app.decorateRequest("workspace", null);
        app.decorate("db", {});
        app.decorate("queues", {});
        app.decorate("r2", { accountId: "acct", accessKeyId: "AK", secretAccessKey: "SK", bucketName: "bkt", publicUrl: "https://pub.example.com" });
        app.decorate("authenticate", async (request: any) => { request.auth = { userId: "user-1" }; });
        await app.register((await import("../routes/storage/index.js")).default);
        await app.register((await import("../routes/sop/index.js")).default);
        await app.ready();
    });
    afterAll(async () => { globalThis.fetch = realFetch; if (app) await app.close(); });
    beforeEach(() => {
        state.objects = [];
        state.executed = [];
        fetched.length = 0;
        sop.index.mockReset().mockResolvedValue({ success: true, document_id: "d" });
        sop.del.mockReset().mockResolvedValue({ success: true, storage_deleted: true });
        filesSvc.createFile.mockReset().mockResolvedValue({});
        filesSvc.forget.mockReset().mockResolvedValue(undefined);
        filesSvc.name.mockReset().mockResolvedValue(undefined);
    });

    const as = (ws: string) => ({ "x-workspace-id": ws });

    describe("download", () => {
        it("an object registered to the workspace redirects to the file", async () => {
            own("sop", "doc-a");
            const res = await app.inject({ method: "GET", url: "/api/v1/storage/sop/files/doc-a/download", headers: as(WS_A) });
            expect(res.statusCode).toBe(302);
            // The bucket is private: a short-lived signed link on the account host, never the bare public URL.
            const loc = String(res.headers.location);
            expect(loc.startsWith("https://acct.r2.cloudflarestorage.com/bkt/sop/doc-a?")).toBe(true);
            expect(loc).toContain("X-Amz-Expires=300");
            expect(loc).toContain("X-Amz-Signature=");
            expect(loc).toContain("response-content-disposition=attachment");
        });
        it("another workspace's object and an unknown object both answer 404", async () => {
            own("sop", "doc-b", WS_B);
            const foreign = await app.inject({ method: "GET", url: "/api/v1/storage/sop/files/doc-b/download", headers: as(WS_A) });
            const missing = await app.inject({ method: "GET", url: "/api/v1/storage/sop/files/nobody/download", headers: as(WS_A) });
            expect(foreign.statusCode).toBe(404);
            expect(missing.statusCode).toBe(404);
            expect(foreign.json()).toEqual(missing.json());
            expect(foreign.headers.location).toBeUndefined();
        });
        it("brand assets stay readable by any member (they are public through /view anyway)", async () => {
            const res = await app.inject({ method: "GET", url: "/api/v1/storage/brand/files/logo-1/download", headers: as(WS_A) });
            expect(res.statusCode).toBe(302);
        });
    });

    describe("delete", () => {
        it("deletes an object the workspace owns and forgets its registration", async () => {
            own("post-attachments", "img-1");
            const res = await app.inject({ method: "POST", url: "/api/v1/storage/post-attachments/files/img-1/delete", headers: as(WS_A) });
            expect(res.statusCode).toBe(200);
            expect(fetched.some((f) => f.method === "DELETE" && f.url.endsWith("/bkt/post-attachments/img-1"))).toBe(true);
            expect(state.objects).toHaveLength(0);
        });
        it("another workspace's object answers 404 and R2 is never called", async () => {
            own("post-attachments", "img-b", WS_B);
            const res = await app.inject({ method: "POST", url: "/api/v1/storage/post-attachments/files/img-b/delete", headers: as(WS_A) });
            expect(res.statusCode).toBe(404);
            expect(fetched).toHaveLength(0);
            expect(state.objects).toHaveLength(1);
        });
        it("an unregistered legacy object cannot be deleted through the API", async () => {
            const res = await app.inject({ method: "POST", url: "/api/v1/storage/brand/files/old-logo/delete", headers: as(WS_A) });
            expect(res.statusCode).toBe(404);
            expect(fetched).toHaveLength(0);
        });
    });

    describe("upload", () => {
        const boundary = "bnd";
        const form = (filename: string) => Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: image/png\r\n\r\n`), Buffer.from("PNGDATA"), Buffer.from(`\r\n--${boundary}--\r\n`)]);
        const upload = (bucket: string, filename: string, ws = WS_A) =>
            app.inject({ method: "POST", url: `/api/v1/storage/${bucket}/upload`, payload: form(filename), headers: { ...as(ws), "content-type": `multipart/form-data; boundary=${boundary}` } });

        it("registers the object to the uploader's workspace", async () => {
            const res = await upload("post-attachments", "u1-photo.png");
            expect(res.statusCode).toBe(200);
            expect(res.json().data.$id).toBe("u1-photo.png");
            expect(state.objects).toEqual([{ bucket_id: "post-attachments", file_id: "u1-photo.png", workspace_id: WS_A }]);
        });
        it("a client-chosen id cannot climb out of its bucket or reach the ws/ prefix", async () => {
            const res = await upload("post-attachments", "../../ws/x/evil.png");
            expect(res.statusCode).toBe(200);
            const id = res.json().data.$id;
            expect(id).not.toMatch(/\.\.|\//);
            expect(fetched[0]!.url).toBe(`https://acct.r2.cloudflarestorage.com/bkt/post-attachments/${id}`);
        });
        it("the reserved ws bucket and malformed buckets are not uploadable", async () => {
            expect((await upload("ws", "a.png")).statusCode).toBe(404);
            expect((await upload("Bad_Bucket", "a.png")).statusCode).toBe(404);
            expect(fetched).toHaveLength(0);
        });
        it("an id already owned by another workspace is refused and nothing is overwritten", async () => {
            own("post-attachments", "taken.png", WS_B);
            const res = await upload("post-attachments", "taken.png");
            expect(res.statusCode).toBe(409);
            expect(fetched).toHaveLength(0);
            expect(state.objects[0]!.workspace_id).toBe(WS_B);
        });
        it("a SOP upload is also listed as a file (source sop, legacy key)", async () => {
            const res = await upload("sop", "policy.pdf");
            expect(res.statusCode).toBe(200);
            expect(filesSvc.createFile).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ workspaceId: WS_A, source: "sop", existingKey: "sop/policy.pdf" }));
        });
    });

    describe("SOP routes", () => {
        it("index: a document id from another workspace answers 404 and nothing is indexed", async () => {
            own("sop", "doc-b", WS_B);
            const res = await app.inject({ method: "POST", url: "/api/v1/sop/index", headers: as(WS_A), payload: { file_id: "doc-b", file_name: "x.pdf" } });
            expect(res.statusCode).toBe(404);
            expect(sop.index).not.toHaveBeenCalled();
        });
        it("index: the workspace written into the vectors is the verified one, whatever the body says", async () => {
            own("sop", "doc-a");
            const res = await app.inject({ method: "POST", url: "/api/v1/sop/index", headers: as(WS_A), payload: { file_id: "doc-a", file_name: "Policy", workspace_id: WS_A } });
            expect(res.statusCode).toBe(200);
            expect(sop.index.mock.calls[0]![2]).toMatchObject({ workspace_id: WS_A, workspaceId: WS_A, bucket_id: "sop" });
            expect(filesSvc.name).toHaveBeenCalledWith(WS_A, "sop", "doc-a", "Policy");
        });
        it("index: a body naming another workspace is stopped by the guard", async () => {
            own("sop", "doc-a");
            const res = await app.inject({ method: "POST", url: "/api/v1/sop/index", headers: as(WS_A), payload: { file_id: "doc-a", workspace_id: WS_B } });
            expect(res.statusCode).toBe(403);
            expect(sop.index).not.toHaveBeenCalled();
        });
        it("index of pasted text needs no object", async () => {
            const res = await app.inject({ method: "POST", url: "/api/v1/sop/index", headers: as(WS_A), payload: { content: "some sop text", title: "t" } });
            expect(res.statusCode).toBe(200);
        });
        it("index: when the PDF was removed after indexing, its Files page entry is taken off instead of renamed; the registration stays", async () => {
            own("sop", "doc-a");
            sop.index.mockResolvedValueOnce({ success: true, document_id: "doc-a", original_file_removed: true, warnings: [] });
            const res = await app.inject({ method: "POST", url: "/api/v1/sop/index", headers: as(WS_A), payload: { file_id: "doc-a", file_name: "Policy" } });
            expect(res.statusCode).toBe(200);
            expect(res.json().original_file_removed).toBe(true);
            expect(filesSvc.forget).toHaveBeenCalledWith(WS_A, "sop", "doc-a");
            expect(filesSvc.name).not.toHaveBeenCalled();
            expect(state.objects).toHaveLength(1);
        });
        it("index: when the PDF could not be removed it is still named on the Files page", async () => {
            own("sop", "doc-a");
            sop.index.mockResolvedValueOnce({ success: true, document_id: "doc-a", original_file_removed: false, warnings: ["The PDF was indexed but could not be removed from storage."] });
            const res = await app.inject({ method: "POST", url: "/api/v1/sop/index", headers: as(WS_A), payload: { file_id: "doc-a", file_name: "Policy" } });
            expect(res.statusCode).toBe(200);
            expect(filesSvc.forget).not.toHaveBeenCalled();
            expect(filesSvc.name).toHaveBeenCalledWith(WS_A, "sop", "doc-a", "Policy");
        });
        it("info: an owned document answers from the database (no R2 call); a foreign or unknown one is 404", async () => {
            own("sop", "doc-a");
            own("sop", "doc-b", WS_B);
            sopInfo.get.mockResolvedValue({ id: "doc-a", name: "Policy.pdf", size_bytes: 1234, chunk_count: 7 });
            const ok = await app.inject({ method: "GET", url: "/api/v1/sop/doc-a/info", headers: as(WS_A) });
            expect(ok.statusCode).toBe(200);
            expect(ok.json()).toEqual({ success: true, data: { id: "doc-a", name: "Policy.pdf", size_bytes: 1234, chunk_count: 7 } });
            expect(sopInfo.get).toHaveBeenCalledWith(WS_A, "sop", "doc-a");
            expect(fetched).toHaveLength(0);
            const foreign = await app.inject({ method: "GET", url: "/api/v1/sop/doc-b/info", headers: as(WS_A) });
            const missing = await app.inject({ method: "GET", url: "/api/v1/sop/nobody/info", headers: as(WS_A) });
            expect(foreign.statusCode).toBe(404);
            expect(missing.statusCode).toBe(404);
        });
        it("delete (body and :id forms): foreign ids answer 404 and nothing is deleted", async () => {
            own("sop", "doc-b", WS_B);
            const a = await app.inject({ method: "POST", url: "/api/v1/sop/delete", headers: as(WS_A), payload: { file_id: "doc-b" } });
            const b = await app.inject({ method: "DELETE", url: "/api/v1/sop/doc-b", headers: as(WS_A) });
            expect(a.statusCode).toBe(404);
            expect(b.statusCode).toBe(404);
            expect(sop.del).not.toHaveBeenCalled();
        });
        it("delete: an owned document is deleted, then its registration and Files entry go", async () => {
            own("sop", "doc-a");
            const res = await app.inject({ method: "DELETE", url: "/api/v1/sop/doc-a", headers: as(WS_A) });
            expect(res.statusCode).toBe(200);
            expect(sop.del.mock.calls[0]![2]).toMatchObject({ file_id: "doc-a", workspace_id: WS_A });
            expect(state.objects).toHaveLength(0);
            expect(filesSvc.forget).toHaveBeenCalledWith(WS_A, "sop", "doc-a");
        });
    });
});
