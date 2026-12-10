/**
 * /api/v1/files: real routes, real workspace guard, real files service, a fake database with two workspaces, a fake R2.
 * Covers: foreign and missing ids answer the same 404, size and type limits, signed URL expiry, role rules, folders.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import multipart from "@fastify/multipart";

const WS_A = "aaaaaaaa-0000-4000-8000-00000000000a";
const WS_B = "bbbbbbbb-0000-4000-8000-00000000000b";
const ROLES: Record<string, string> = { "u-up": "member", "u-other": "member", "u-admin": "admin", "u-view": "viewer" };

type Row = Record<string, any>;
const store = vi.hoisted(() => ({ files: [] as Row[], folders: [] as Row[], seq: 0 }));

const live = (r: Row) => r.deleted_at == null;
vi.mock("@plutomis/db", () => ({
    getPool: vi.fn(() => ({})),
    queryOne: vi.fn(async (sql: string, p: any[]) => {
        if (sql.includes("FROM files WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL")) return store.files.find((f) => f.id === p[0] && f.workspace_id === p[1] && live(f)) ?? null;
        if (sql.includes("FROM file_folders WHERE id = ? AND workspace_id = ?")) return store.folders.find((f) => f.id === p[0] && f.workspace_id === p[1]) ?? null;
        if (sql.includes("FROM search_index")) return null;
        return null;
    }),
    query: vi.fn(async (sql: string, p: any[]) => {
        if (sql.startsWith("SELECT COUNT(*) AS n FROM files")) return [{ n: store.files.filter((f) => f.workspace_id === p[0] && live(f)).length }];
        if (sql.startsWith("SELECT * FROM files WHERE workspace_id = ?")) {
            let rows = store.files.filter((f) => f.workspace_id === p[0] && live(f));
            if (sql.includes("folder_id IS NULL")) rows = rows.filter((f) => f.folder_id == null);
            if (sql.includes("source = ?")) rows = rows.filter((f) => f.source === p[p.length - (sql.includes("name LIKE") ? 2 : 1)]);
            return rows;
        }
        if (sql.startsWith("SELECT COUNT(*) AS n FROM file_folders")) return [{ n: store.folders.filter((f) => f.workspace_id === p[0]).length }];
        if (sql.includes("(SELECT COUNT(*) FROM file_folders WHERE workspace_id = ? AND parent_id = ?)")) {
            const n = store.folders.filter((f) => f.workspace_id === p[0] && f.parent_id === p[1]).length + store.files.filter((f) => f.workspace_id === p[2] && f.folder_id === p[3] && live(f)).length;
            return [{ n }];
        }
        if (sql.includes("FROM file_folders WHERE workspace_id = ? AND")) return store.folders.filter((f) => f.workspace_id === p[0] && (sql.includes("parent_id IS NULL") ? f.parent_id == null : f.parent_id === p[1]) && f.name === p[p.length - 1]);
        if (sql.includes("FROM file_folders d")) return store.folders.filter((f) => f.workspace_id === p[0]).map((f) => ({ ...f, file_count: 0 }));
        return [];
    }),
    execute: vi.fn(async (sql: string, p: any[]) => {
        if (sql.startsWith("INSERT INTO files")) {
            const [id, workspace_id, folder_id, name, mime, size_bytes, sha256, storage_key, source, source_ref, lead_id, uploaded_by, extracted_text_status] = p;
            store.files.push({ id, workspace_id, folder_id, name, mime, size_bytes, sha256, storage_key, source, source_ref, lead_id, uploaded_by, extracted_text_status, text_chars: null, extract_error: null, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", deleted_at: null });
        } else if (sql.startsWith("UPDATE files SET name = ?")) {
            const f = store.files.find((x) => x.id === p[1] && x.workspace_id === p[2]);
            if (f) f.name = p[0];
        } else if (sql.startsWith("UPDATE files SET folder_id = ? ,") || sql.startsWith("UPDATE files SET folder_id = ?, updated_at")) {
            const f = store.files.find((x) => x.id === p[1] && x.workspace_id === p[2]);
            if (f) f.folder_id = p[0];
        } else if (sql.startsWith("UPDATE files SET deleted_at = NOW(3), deleted_by = ?")) {
            const f = store.files.find((x) => x.id === p[1] && x.workspace_id === p[2]);
            if (f) f.deleted_at = "now";
        } else if (sql.startsWith("INSERT INTO file_folders")) {
            store.folders.push({ id: p[0], workspace_id: p[1], parent_id: p[2], name: p[3], created_by: p[4] });
        } else if (sql.startsWith("DELETE FROM file_folders")) {
            store.folders = store.folders.filter((f) => !(f.id === p[0] && f.workspace_id === p[1]));
        } else if (sql.startsWith("UPDATE file_folders SET name")) {
            const f = store.folders.find((x) => x.id === p[3] && x.workspace_id === p[4]);
            if (f) { f.name = p[0]; f.parent_id = p[1]; }
        }
        return { affectedRows: 1 };
    }),
}));

vi.mock("../lib/workspace-role.js", async (orig) => ({
    ...(await orig<any>()),
    // u-* users are members of workspace A only
    resolveWorkspaceAccess: vi.fn(async (userId: string, workspaceId: string) => (workspaceId === WS_A && ROLES[userId] ? { role: ROLES[userId], source: "table" } : null)),
}));
vi.mock("../services/activity.service.js", () => ({ recordActivity: vi.fn(async () => ({ id: "ev", created: true })) }));
vi.mock("../services/search-index.service.js", async (orig) => ({ ...(await orig<any>()), upsertSearchDocument: vi.fn(async () => undefined), removeSearchDocument: vi.fn(async () => undefined) }));

import { LIMITS } from "@plutomis/shared-constants";

const PDF = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(200, 0x20)]);
const boundary = "----testboundary";
function multipartBody(name: string, bytes: Buffer, type = "application/octet-stream") {
    return Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: ${type}\r\n\r\n`),
        bytes,
        Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
}

describe("/api/v1/files", () => {
    let app: any;
    const queued: any[] = [];
    const r2Puts: { url: string; len: number }[] = [];
    const realFetch = globalThis.fetch;

    beforeAll(async () => {
        globalThis.fetch = vi.fn(async (url: any, init: any) => {
            if (String(url).includes("r2.cloudflarestorage.com")) {
                if (init?.method === "PUT") { r2Puts.push({ url: String(url), len: init.body.length }); return new Response("", { status: 200 }); }
                if (init?.method === "GET") return new Response("file-bytes", { status: 200 });
                if (init?.method === "DELETE") return new Response(null, { status: 204 });
            }
            return realFetch(url, init);
        }) as any;
        app = Fastify({ bodyLimit: 60 * 1024 * 1024 });
        await app.register(multipart);
        app.decorateRequest("auth", null);
        app.decorateRequest("workspace", null);
        app.decorate("db", {});
        app.decorate("r2", { accountId: "acct", accessKeyId: "AK", secretAccessKey: "SK", bucketName: "bkt", publicUrl: "" });
        app.decorate("queues", { fileExtract: { add: async (...a: any[]) => { queued.push(a); } } });
        app.decorate("authenticate", async (request: any) => { request.auth = { userId: String(request.headers["x-user"] ?? "u-up") }; });
        await app.register((await import("../routes/files/index.js")).default);
        await app.ready();
    });
    afterAll(async () => { globalThis.fetch = realFetch; if (app) await app.close(); });
    beforeEach(() => { store.files = []; store.folders = []; queued.length = 0; r2Puts.length = 0; });

    const call = (method: string, url: string, opts: { user?: string; ws?: string; payload?: any; headers?: Record<string, string> } = {}) =>
        app.inject({ method, url, payload: opts.payload, headers: { "x-workspace-id": opts.ws ?? WS_A, "x-user": opts.user ?? "u-up", ...(opts.headers ?? {}) } });
    const upload = (name: string, bytes: Buffer, opts: { user?: string; query?: string } = {}) =>
        call("POST", `/api/v1/files${opts.query ?? ""}`, { user: opts.user, payload: multipartBody(name, bytes), headers: { "content-type": `multipart/form-data; boundary=${boundary}` } });
    const seed = async (user = "u-up") => (await upload("deck.pdf", PDF, { user })).json().file;

    describe("upload", () => {
        it("stores the file under ws/<workspace>/<uuid>, records the row and queues text extraction", async () => {
            const res = await upload("Deck.pdf", PDF);
            expect(res.statusCode).toBe(201);
            const { file } = res.json();
            expect(file).toMatchObject({ name: "Deck.pdf", mime: "application/pdf", size_bytes: PDF.length, source: "upload", extracted_text_status: "pending", uploaded_by: "u-up" });
            expect(file).not.toHaveProperty("storage_key");
            expect(file).not.toHaveProperty("sha256");
            expect(r2Puts).toHaveLength(1);
            expect(r2Puts[0]!.url).toMatch(new RegExp(`/bkt/ws/${WS_A}/[0-9a-f-]{36}$`));
            expect(store.files[0]!.storage_key).toMatch(new RegExp(`^ws/${WS_A}/`));
            expect(queued[0]![0]).toBe("file:extract");
            expect(queued[0]![1]).toEqual({ file_id: file.id, workspace_id: WS_A });
        });
        it("an image is stored but has no extraction", async () => {
            const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(50)]);
            const res = await upload("a.png", png);
            expect(res.json().file.extracted_text_status).toBe("unsupported");
            expect(queued).toHaveLength(0);
        });
        it("size limit: a file over the registry maximum answers 413 and nothing is stored", async () => {
            const big = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(LIMITS["files.max_upload_mb"].max * 1024 * 1024)]);
            const res = await upload("big.pdf", big);
            expect(res.statusCode).toBe(413);
            expect(res.json().error.code).toBe("too_large");
            expect(r2Puts).toHaveLength(0);
            expect(store.files).toHaveLength(0);
        });
        it("type limit: executables and archives answer 415, a lying extension answers 415", async () => {
            for (const n of ["a.exe", "a.zip", "a.html", "a.svg"]) {
                const res = await upload(n, Buffer.from("MZ....data"));
                expect(res.statusCode, n).toBe(415);
            }
            const liar = await upload("a.pdf", Buffer.from("PK\u0003\u0004zip inside"));
            expect(liar.statusCode).toBe(415);
            expect(liar.json().error.code).toBe("content_mismatch");
            expect(store.files).toHaveLength(0);
        });
        it("an empty file answers 400", async () => {
            expect((await upload("a.pdf", Buffer.alloc(0))).statusCode).toBe(400);
        });
        it("a folder from another workspace answers 404 and nothing is stored", async () => {
            store.folders.push({ id: "fold-b", workspace_id: WS_B, parent_id: null, name: "B", created_by: "x" });
            const res = await upload("a.pdf", PDF, { query: "?folder_id=fold-b" });
            expect(res.statusCode).toBe(404);
            expect(r2Puts).toHaveLength(0);
        });
        it("a viewer cannot upload", async () => {
            const res = await upload("a.pdf", PDF, { user: "u-view" });
            expect(res.statusCode).toBe(403);
            expect(r2Puts).toHaveLength(0);
        });
        it("a user with no access to the workspace is refused by the guard", async () => {
            const res = await call("GET", "/api/v1/files", { user: "stranger" });
            expect(res.statusCode).toBe(403);
        });
    });

    describe("ownership: foreign ids", () => {
        beforeEach(() => {
            store.files.push({ id: "file-b", workspace_id: WS_B, folder_id: null, name: "secret.pdf", mime: "application/pdf", size_bytes: 10, sha256: "x", storage_key: `ws/${WS_B}/file-b`, source: "upload", source_ref: null, lead_id: null, uploaded_by: "someone", extracted_text_status: "done", text_chars: 5, extract_error: null, created_at: "t", updated_at: "t", deleted_at: null });
        });
        const routes: [string, string, any?][] = [
            ["GET", "/api/v1/files/ID"],
            ["GET", "/api/v1/files/ID/url"],
            ["GET", "/api/v1/files/ID/content"],
            ["GET", "/api/v1/files/ID/text"],
            ["PATCH", "/api/v1/files/ID", { name: "x.pdf" }],
            ["DELETE", "/api/v1/files/ID"],
            ["POST", "/api/v1/files/ID/reindex"],
        ];
        it.each(routes)("%s %s: another workspace's id answers the same 404 as a missing id", async (method, url, payload) => {
            const foreign = await call(method, url.replace("ID", "file-b"), { payload, user: "u-admin" });
            const missing = await call(method, url.replace("ID", "no-such-file"), { payload, user: "u-admin" });
            expect(foreign.statusCode).toBe(404);
            expect(missing.statusCode).toBe(404);
            expect(foreign.json()).toEqual(missing.json());
        });
        it("the list never includes another workspace's files", async () => {
            await seed();
            const res = await call("GET", "/api/v1/files");
            expect(res.json().files.map((f: any) => f.name)).toEqual(["deck.pdf"]);
            expect(res.json().total).toBe(1);
        });
        it("moving a file into another workspace's folder answers 404 and the file stays put", async () => {
            const file = await seed();
            store.folders.push({ id: "fold-b", workspace_id: WS_B, parent_id: null, name: "B", created_by: "x" });
            const res = await call("PATCH", `/api/v1/files/${file.id}`, { payload: { folder_id: "fold-b" } });
            expect(res.statusCode).toBe(404);
            expect(store.files.find((f) => f.id === file.id)!.folder_id).toBeNull();
        });
        it("nothing was deleted from storage or the table by the failed foreign delete", async () => {
            await call("DELETE", "/api/v1/files/file-b", { user: "u-admin" });
            expect(store.files.find((f) => f.id === "file-b")!.deleted_at).toBeNull();
        });
    });

    describe("download", () => {
        it("url: a signed link that expires within 5 minutes, for the file's own key, with the requested disposition", async () => {
            const file = await seed();
            const before = Date.now();
            const res = await call("GET", `/api/v1/files/${file.id}/url?disposition=inline`);
            expect(res.statusCode).toBe(200);
            const { url, expires_at } = res.json();
            expect(url).toContain(`/bkt/ws/${WS_A}/`);
            expect(url).toContain("X-Amz-Expires=300");
            expect(url).toContain("X-Amz-Signature=");
            expect(decodeURIComponent(url)).toContain("response-content-disposition=inline;");
            const ttl = new Date(expires_at).getTime() - before;
            expect(ttl).toBeGreaterThan(290_000);
            expect(ttl).toBeLessThanOrEqual(301_000);
        });
        it("url: a bad disposition is a 400", async () => {
            const file = await seed();
            expect((await call("GET", `/api/v1/files/${file.id}/url?disposition=evil`)).statusCode).toBe(400);
        });
        it("content: the authenticated proxy streams the bytes with safe headers", async () => {
            const file = await seed();
            const res = await call("GET", `/api/v1/files/${file.id}/content`);
            expect(res.statusCode).toBe(200);
            expect(res.body).toBe("file-bytes");
            expect(res.headers["content-type"]).toContain("application/pdf");
            expect(res.headers["content-disposition"]).toContain('attachment; filename="deck.pdf"');
            expect(res.headers["x-content-type-options"]).toBe("nosniff");
            expect(res.headers["cache-control"]).toContain("no-store");
        });
    });

    describe("change", () => {
        it("rename keeps the extension; changing it is refused", async () => {
            const file = await seed();
            const ok = await call("PATCH", `/api/v1/files/${file.id}`, { payload: { name: "Q4 deck.pdf" } });
            expect(ok.statusCode).toBe(200);
            expect(ok.json().file.name).toBe("Q4 deck.pdf");
            const bad = await call("PATCH", `/api/v1/files/${file.id}`, { payload: { name: "Q4 deck.exe" } });
            expect(bad.statusCode).toBe(400);
        });
        it("unknown fields are rejected", async () => {
            const file = await seed();
            const res = await call("PATCH", `/api/v1/files/${file.id}`, { payload: { name: "a.pdf", storage_key: "x" } });
            expect(res.statusCode).toBe(400);
            // a body that names another workspace is stopped by the guard before the handler
            const other = await call("PATCH", `/api/v1/files/${file.id}`, { payload: { name: "a.pdf", workspace_id: WS_B } });
            expect(other.statusCode).toBe(403);
        });
        it("delete: the uploader and an admin may; another member and a viewer may not", async () => {
            const mine = await seed("u-up");
            expect((await call("DELETE", `/api/v1/files/${mine.id}`, { user: "u-other" })).statusCode).toBe(403);
            expect((await call("DELETE", `/api/v1/files/${mine.id}`, { user: "u-view" })).statusCode).toBe(403);
            expect((await call("GET", `/api/v1/files/${mine.id}`)).statusCode).toBe(200);
            expect((await call("DELETE", `/api/v1/files/${mine.id}`, { user: "u-up" })).statusCode).toBe(200);
            expect((await call("GET", `/api/v1/files/${mine.id}`)).statusCode).toBe(404);
            const other = await seed("u-up");
            expect((await call("DELETE", `/api/v1/files/${other.id}`, { user: "u-admin" })).statusCode).toBe(200);
        });
        it("an imported file (no uploader) can only be deleted by an admin", async () => {
            store.files.push({ id: "imp", workspace_id: WS_A, folder_id: null, name: "rfp.pdf", mime: "application/pdf", size_bytes: 1, sha256: "x", storage_key: `ws/${WS_A}/imp`, source: "email", source_ref: "m1", lead_id: null, uploaded_by: null, extracted_text_status: "done", text_chars: 1, extract_error: null, created_at: "t", updated_at: "t", deleted_at: null });
            expect((await call("DELETE", "/api/v1/files/imp", { user: "u-up" })).statusCode).toBe(403);
            expect((await call("DELETE", "/api/v1/files/imp", { user: "u-admin" })).statusCode).toBe(200);
        });
    });

    describe("folders", () => {
        it("create, nest, refuse duplicates, refuse a foreign parent, refuse deleting a non-empty folder", async () => {
            const a = await call("POST", "/api/v1/files/folders", { payload: { name: "Sales" } });
            expect(a.statusCode).toBe(201);
            const sales = a.json().folder;
            const b = await call("POST", "/api/v1/files/folders", { payload: { name: "Decks", parent_id: sales.id } });
            expect(b.statusCode).toBe(201);
            expect((await call("POST", "/api/v1/files/folders", { payload: { name: "Sales" } })).statusCode).toBe(409);
            store.folders.push({ id: "fold-b", workspace_id: WS_B, parent_id: null, name: "B", created_by: "x" });
            expect((await call("POST", "/api/v1/files/folders", { payload: { name: "X", parent_id: "fold-b" } })).statusCode).toBe(404);
            expect((await call("DELETE", `/api/v1/files/folders/${sales.id}`, { user: "u-admin" })).statusCode).toBe(409);
            expect((await call("DELETE", `/api/v1/files/folders/${b.json().folder.id}`, { user: "u-admin" })).statusCode).toBe(200);
            expect((await call("DELETE", `/api/v1/files/folders/${sales.id}`, { user: "u-admin" })).statusCode).toBe(200);
        });
        it("another workspace's folder id answers 404 on rename and delete", async () => {
            store.folders.push({ id: "fold-b", workspace_id: WS_B, parent_id: null, name: "B", created_by: "x" });
            expect((await call("PATCH", "/api/v1/files/folders/fold-b", { payload: { name: "mine now" } })).statusCode).toBe(404);
            expect((await call("DELETE", "/api/v1/files/folders/fold-b", { user: "u-admin" })).statusCode).toBe(404);
        });
        it("a folder cannot be moved into itself", async () => {
            const sales = (await call("POST", "/api/v1/files/folders", { payload: { name: "Sales" } })).json().folder;
            expect((await call("PATCH", `/api/v1/files/folders/${sales.id}`, { payload: { parent_id: sales.id } })).statusCode).toBe(400);
        });
    });

    it("config: tells the UI the size cap from the registry", async () => {
        const res = await call("GET", "/api/v1/files/config");
        expect(res.json().max_upload_mb).toBe(LIMITS["files.max_upload_mb"].max);
        expect(res.json().allowed_extensions).toContain("pdf");
        expect(res.json().allowed_extensions).not.toContain("exe");
    });
});
