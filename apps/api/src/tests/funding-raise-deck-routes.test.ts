/**
 * Raise pitch deck routes (mocked database and storage): the flag (off is a 404 as if the routes did not exist, for the public link too), the envelope,
 * validation before any write, a viewer cannot write, strict upload checks answer 4xx and never reach storage, a foreign id is the shared 404, and the
 * public link: a bad, unknown, revoked, expired or deckless token is one and the same 404, a good one serves the file with locked-down headers and counts one view.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import multipart from "@fastify/multipart";
import { Readable } from "node:stream";

const mocks = vi.hoisted(() => ({
    query: vi.fn(), queryOne: vi.fn(), execute: vi.fn(),
    createFile: vi.fn(), deleteFile: vi.fn(), getFile: vi.fn(), openFileStream: vi.fn(),
}));
vi.mock("@plutomis/db", () => ({ query: mocks.query, queryOne: mocks.queryOne, execute: mocks.execute, getPool: () => ({}) }));
vi.mock("../services/files.service.js", async (orig) => ({
    ...(await orig<typeof import("../services/files.service.js")>()),
    createFile: mocks.createFile, deleteFile: mocks.deleteFile, getFile: mocks.getFile, openFileStream: mocks.openFileStream,
}));
vi.mock("../lib/tenant-references.js", () => ({ hideForeignReferencesOnRoutes: () => {}, findForeignReference: async () => null, mismatchedWorkspaceIds: () => [] }));
vi.mock("../middleware/workspace-guard.js", () => ({
    verifyWorkspaceAccess: async (request: any) => {
        request.workspace = { id: String(request.headers["x-ws"] ?? "ws-1"), role: request.headers["x-test-role"] ?? "owner" };
    },
}));

import fundingRaiseDeckRoutes from "../routes/funding-raise-deck/index.js";
import { FilesError } from "../services/files.service.js";
import { newToken } from "../services/funding-raise/deck.service.js";

const B = "/api/v1/funding/raise";
const PUB = "/api/v1/public/raise-deck";
const PDF = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF", "latin1");
const PPTX = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("ppt/presentation.xml", "latin1")]);
const FILE = { id: "f-1", workspace_id: "ws-1", name: "Deck.pdf", mime: "application/pdf", size_bytes: PDF.length, uploaded_by: "u-1", created_at: new Date("2026-11-01T10:00:00Z"), storage_key: "ws/ws-1/f-1" };

async function app() {
    const fastify: any = Fastify();
    fastify.decorate("authenticate", async (request: any) => { request.auth = { userId: "u-1" }; });
    fastify.decorate("r2", { accountId: "a", accessKeyId: "k", secretAccessKey: "s", bucketName: "b" });
    await fastify.register(multipart);
    await fastify.register(fundingRaiseDeckRoutes);
    return fastify;
}
function form(filename: string, mime: string, bytes: Buffer) {
    const boundary = "----pdtest";
    const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`);
    return { payload: Buffer.concat([head, bytes, Buffer.from(`\r\n--${boundary}--\r\n`)]), headers: { "content-type": `multipart/form-data; boundary=${boundary}` } };
}
const linkRow = (over: any = {}) => ({ id: "l-1", workspace_id: "ws-1", token: newToken(), label: null, target_id: null, created_at: new Date("2026-11-01T00:00:00Z"), expires_at: null, revoked_at: null, view_count: 0, last_viewed_at: null, is_expired: 0, ...over });
const sqlOf = (c: any[]) => String(c[0]);

const OLD = { ...process.env };
beforeEach(() => {
    process.env.FUNDING_SUITE = "on";
    delete process.env.FUNDING_SUITE_WORKSPACES;
    for (const m of Object.values(mocks)) m.mockReset();
    mocks.queryOne.mockResolvedValue(null);
    mocks.query.mockResolvedValue([]);
    mocks.execute.mockResolvedValue({ affectedRows: 1 });
    mocks.getFile.mockResolvedValue(FILE);
    mocks.createFile.mockResolvedValue(FILE);
    mocks.deleteFile.mockResolvedValue(undefined);
    mocks.openFileStream.mockImplementation(async () => ({ body: Readable.toWeb(Readable.from([PDF])) }));
});
afterEach(() => { process.env = { ...OLD }; });

describe("flag", () => {
    it("off: every founder route and every public link is a 404 and nothing is written", async () => {
        delete process.env.FUNDING_SUITE;
        const f = await app();
        for (const [method, url] of [["GET", "/deck"], ["POST", "/deck"], ["DELETE", "/deck"], ["GET", "/deck/file"], ["POST", "/deck/links"], ["POST", "/deck/links/x/revoke"], ["POST", "/targets/x/deck-link"]] as const) {
            const res = await f.inject({ method, url: `${B}${url}`, payload: method === "POST" ? {} : undefined });
            expect(res.statusCode, `${method} ${url}`).toBe(404);
            expect(res.json()).toEqual({ success: false, error: { code: "not_found", message: "Not found" } });
        }
        expect(mocks.execute).not.toHaveBeenCalled();
        expect(mocks.createFile).not.toHaveBeenCalled();
    });
    it("a link of a workspace the suite is off for does not exist", async () => {
        process.env.FUNDING_SUITE = "ws-other";
        const f = await app();
        const row = linkRow();
        mocks.queryOne.mockImplementation(async (sql: string) => (/FROM raise_deck_links WHERE token/.test(sql) ? row : /FROM raise_decks/.test(sql) ? { file_id: "f-1" } : null));
        expect((await f.inject({ method: "GET", url: `${PUB}/${row.token}` })).statusCode).toBe(404);
        expect((await f.inject({ method: "GET", url: `${PUB}/${row.token}/file` })).statusCode).toBe(404);
        expect(mocks.execute).not.toHaveBeenCalled();
    });
});

describe("GET /deck", () => {
    it("no deck yet: deck null, no links, the limits", async () => {
        const f = await app();
        const res = await f.inject({ method: "GET", url: `${B}/deck` });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ success: true, data: { deck: null, links: [], limits: { max_upload_mb: 20, kinds: ["pdf", "pptx"] } } });
    });
    it("a deck: name, kind, size and date, never the storage key; every query carries the verified workspace", async () => {
        const f = await app();
        mocks.queryOne.mockResolvedValue({ workspace_id: "ws-7", file_id: "f-1", uploaded_by: "u-1", updated_at: new Date("2026-11-02T08:00:00Z") });
        mocks.query.mockResolvedValue([linkRow({ id: "l-9", workspace_id: "ws-7", view_count: 4 })]);
        const res = await f.inject({ method: "GET", url: `${B}/deck`, headers: { "x-ws": "ws-7" } });
        const d = res.json().data;
        expect(d.deck).toEqual({ name: "Deck.pdf", kind: "pdf", mime: "application/pdf", size_bytes: PDF.length, uploaded_at: "2026-11-02T08:00:00.000Z", uploaded_by: "u-1" });
        expect(JSON.stringify(res.json())).not.toContain("storage_key");
        expect(d.links[0]).toMatchObject({ id: "l-9", status: "active", view_count: 4 });
        expect(mocks.getFile).toHaveBeenCalledWith("ws-7", "f-1");
        expect(mocks.queryOne.mock.calls[0]![1]).toEqual(["ws-7"]);
        expect(mocks.query.mock.calls[0]![1]).toEqual(["ws-7"]);
    });
    it("a deck whose file was deleted from the Files page counts as no deck", async () => {
        const f = await app();
        mocks.queryOne.mockResolvedValue({ workspace_id: "ws-1", file_id: "gone" });
        mocks.getFile.mockResolvedValue(null);
        expect((await f.inject({ method: "GET", url: `${B}/deck` })).json().data.deck).toBeNull();
    });
});

describe("POST /deck (upload)", () => {
    it("a viewer cannot upload and nothing is stored", async () => {
        const f = await app();
        const m = form("d.pdf", "application/pdf", PDF);
        const res = await f.inject({ method: "POST", url: `${B}/deck`, ...m, headers: { ...m.headers, "x-test-role": "viewer" } });
        expect(res.statusCode).toBe(403);
        expect(mocks.createFile).not.toHaveBeenCalled();
    });
    it("not multipart is a 415", async () => {
        const f = await app();
        const res = await f.inject({ method: "POST", url: `${B}/deck`, payload: { a: 1 } });
        expect(res.statusCode).toBe(415);
    });
    it("a pdf is stored through the Files service with the workspace and user from the request, and the row is written", async () => {
        const f = await app();
        mocks.queryOne.mockResolvedValue({ workspace_id: "ws-1", file_id: "f-1", uploaded_by: "u-1", updated_at: new Date("2026-11-02T08:00:00Z") });
        const m = form("My Deck.pdf", "application/pdf", PDF);
        const res = await f.inject({ method: "POST", url: `${B}/deck`, ...m });
        expect(res.statusCode).toBe(201);
        expect(res.json().success).toBe(true);
        expect(res.json().data.deck).toMatchObject({ name: "Deck.pdf", kind: "pdf" });
        const [, input] = mocks.createFile.mock.calls[0]!;
        expect(input).toMatchObject({ workspaceId: "ws-1", userId: "u-1", name: "My Deck.pdf", source: "upload", sourceRef: "raise_deck" });
        expect(Buffer.isBuffer(input.bytes) && input.bytes.equals(PDF)).toBe(true);
        expect(mocks.execute.mock.calls.some((c) => /INSERT INTO raise_decks/.test(sqlOf(c)))).toBe(true);
    });
    it("replacing sends the old file to the trash", async () => {
        const f = await app();
        mocks.queryOne.mockResolvedValue({ workspace_id: "ws-1", file_id: "f-old", uploaded_by: "u-1", updated_at: new Date() });
        const m = form("d.pdf", "application/pdf", PDF);
        expect((await f.inject({ method: "POST", url: `${B}/deck`, ...m })).statusCode).toBe(201);
        expect(mocks.deleteFile).toHaveBeenCalledWith(expect.anything(), "ws-1", "u-1", "owner", "f-old");
    });
    it.each([
        ["wrong extension", "d.docx", "application/pdf", PDF, 415, "unsupported_type"],
        ["html renamed pdf", "d.pdf", "application/pdf", Buffer.from("<script>1</script>"), 415, "content_mismatch"],
        ["wrong content type", "d.pdf", "text/html", PDF, 415, "content_type_mismatch"],
        ["docx renamed pptx", "d.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation", Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("word/document.xml")]), 415, "content_mismatch"],
    ])("refuses %s before storage", async (_n, name, mime, bytes, status, code) => {
        const f = await app();
        const m = form(name as string, mime as string, bytes as Buffer);
        const res = await f.inject({ method: "POST", url: `${B}/deck`, ...m });
        expect(res.statusCode).toBe(status);
        expect(res.json()).toMatchObject({ success: false, error: { code } });
        expect(mocks.createFile).not.toHaveBeenCalled();
        expect(mocks.execute).not.toHaveBeenCalled();
    });
    it("a pptx is accepted", async () => {
        const f = await app();
        mocks.queryOne.mockResolvedValue({ workspace_id: "ws-1", file_id: "f-1", updated_at: new Date() });
        const pptxFile = { ...FILE, name: "Deck.pptx", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation" };
        mocks.getFile.mockResolvedValue(pptxFile);
        mocks.createFile.mockResolvedValue(pptxFile);
        const m = form("Deck.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation", PPTX);
        const res = await f.inject({ method: "POST", url: `${B}/deck`, ...m });
        expect(res.statusCode).toBe(201);
        expect(res.json().data.deck.kind).toBe("pptx");
    });
    it("a storage failure from the Files service is answered with its status and stores no row", async () => {
        const f = await app();
        mocks.createFile.mockRejectedValue(new FilesError(503, "storage_unavailable", "Storage is not configured"));
        const m = form("d.pdf", "application/pdf", PDF);
        const res = await f.inject({ method: "POST", url: `${B}/deck`, ...m });
        expect(res.statusCode).toBe(503);
        expect(res.json().error.code).toBe("storage_unavailable");
        expect(mocks.execute.mock.calls.some((c) => /raise_decks/.test(sqlOf(c)))).toBe(false);
    });
});

describe("DELETE /deck and the founder's own file", () => {
    it("no deck is a 404; a viewer a 403", async () => {
        const f = await app();
        expect((await f.inject({ method: "DELETE", url: `${B}/deck` })).statusCode).toBe(404);
        expect((await f.inject({ method: "DELETE", url: `${B}/deck`, headers: { "x-test-role": "viewer" } })).statusCode).toBe(403);
    });
    it("removes the deck and revokes every link of the workspace", async () => {
        const f = await app();
        mocks.queryOne.mockResolvedValue({ file_id: "f-1" });
        mocks.execute.mockImplementation(async (sql: string) => ({ affectedRows: /UPDATE raise_deck_links/.test(sql) ? 3 : 1 }));
        const res = await f.inject({ method: "DELETE", url: `${B}/deck` });
        expect(res.json()).toEqual({ success: true, data: { deleted: true, links_revoked: 3 } });
        const revoke = mocks.execute.mock.calls.find((c) => /UPDATE raise_deck_links SET revoked_at/.test(sqlOf(c)))!;
        expect(revoke[1]).toEqual(["ws-1"]);
    });
    it("the file route streams the bytes privately with nosniff and no cache", async () => {
        const f = await app();
        mocks.queryOne.mockResolvedValue({ workspace_id: "ws-1", file_id: "f-1" });
        const res = await f.inject({ method: "GET", url: `${B}/deck/file?disposition=inline` });
        expect(res.statusCode).toBe(200);
        expect(res.headers["content-type"]).toBe("application/pdf");
        expect(res.headers["content-disposition"]).toContain("inline;");
        expect(res.headers["x-content-type-options"]).toBe("nosniff");
        expect(res.headers["cache-control"]).toBe("private, no-store");
        expect(res.rawPayload.equals(PDF)).toBe(true);
        expect((await f.inject({ method: "GET", url: `${B}/deck/file?disposition=bogus` })).statusCode).toBe(400);
    });
    it("no deck: the file route is a 404", async () => {
        const f = await app();
        expect((await f.inject({ method: "GET", url: `${B}/deck/file` })).statusCode).toBe(404);
    });
});

describe("links", () => {
    it("validation answers 400 with violations before any write", async () => {
        const f = await app();
        for (const body of [{ bogus: 1 }, { expires_in_days: 0 }, { expires_in_days: 366 }, { expires_in_days: 1.5 }, { expires_in_days: "7" }, { label: "x".repeat(121) }]) {
            const res = await f.inject({ method: "POST", url: `${B}/deck/links`, payload: body });
            expect(res.statusCode, JSON.stringify(body)).toBe(400);
            expect(res.json().violations.length).toBeGreaterThan(0);
        }
        expect(mocks.execute).not.toHaveBeenCalled();
    });
    it("no deck yet: a link cannot be made (409 no_deck)", async () => {
        const f = await app();
        const res = await f.inject({ method: "POST", url: `${B}/deck/links`, payload: {} });
        expect(res.statusCode).toBe(409);
        expect(res.json().error.code).toBe("no_deck");
    });
    it("a viewer cannot make or revoke a link", async () => {
        const f = await app();
        const h = { "x-test-role": "viewer" };
        expect((await f.inject({ method: "POST", url: `${B}/deck/links`, payload: {}, headers: h })).statusCode).toBe(403);
        expect((await f.inject({ method: "POST", url: `${B}/deck/links/l-1/revoke`, headers: h })).statusCode).toBe(403);
        expect((await f.inject({ method: "POST", url: `${B}/targets/t-1/deck-link`, headers: h })).statusCode).toBe(403);
    });
    it("creates a link with an expiry in the database clock and returns its page path", async () => {
        const f = await app();
        const row = linkRow({ expires_at: new Date("2026-12-01T00:00:00Z") });
        mocks.queryOne.mockImplementation(async (sql: string) => (/FROM raise_decks/.test(sql) ? { file_id: "f-1" } : /COUNT/.test(sql) ? { n: 2 } : /FROM raise_deck_links WHERE id/.test(sql) ? row : null));
        const res = await f.inject({ method: "POST", url: `${B}/deck/links`, payload: { label: "  Seed list ", expires_in_days: 30 } });
        expect(res.statusCode).toBe(201);
        expect(res.json().data.link).toMatchObject({ status: "active", path: `/deck/${row.token}`, expires_at: "2026-12-01T00:00:00.000Z" });
        const ins = mocks.execute.mock.calls.find((c) => /INSERT INTO raise_deck_links/.test(sqlOf(c)))!;
        expect(sqlOf(ins)).toContain("NOW(3) + INTERVAL ? DAY");
        expect(ins[1]![1]).toBe("ws-1");
        expect(String(ins[1]![2])).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(ins[1]![3]).toBe("Seed list");
        expect(ins[1]!.at(-1)).toBe(30);
    });
    it("no expiry is stored as NULL", async () => {
        const f = await app();
        mocks.queryOne.mockImplementation(async (sql: string) => (/FROM raise_decks/.test(sql) ? { file_id: "f-1" } : /COUNT/.test(sql) ? { n: 0 } : /FROM raise_deck_links WHERE id/.test(sql) ? linkRow() : null));
        await f.inject({ method: "POST", url: `${B}/deck/links`, payload: {} });
        const ins = mocks.execute.mock.calls.find((c) => /INSERT INTO raise_deck_links/.test(sqlOf(c)))!;
        expect(sqlOf(ins)).toMatch(/\?, NULL\)/);
    });
    it("a workspace at the cap of active links gets a 400 and no new link", async () => {
        const f = await app();
        mocks.queryOne.mockImplementation(async (sql: string) => (/FROM raise_decks/.test(sql) ? { file_id: "f-1" } : /COUNT/.test(sql) ? { n: 1000 } : null));
        const res = await f.inject({ method: "POST", url: `${B}/deck/links`, payload: {} });
        expect(res.statusCode).toBe(400);
        expect(mocks.execute).not.toHaveBeenCalled();
    });
    it("revoke is scoped by workspace; a link of another workspace is the shared 404", async () => {
        const f = await app();
        mocks.execute.mockResolvedValue({ affectedRows: 0 });
        const res = await f.inject({ method: "POST", url: `${B}/deck/links/l-foreign/revoke` });
        expect(res.statusCode).toBe(404);
        expect(mocks.execute.mock.calls[0]![1]).toEqual(["l-foreign", "ws-1"]);
        mocks.execute.mockResolvedValue({ affectedRows: 1 });
        mocks.queryOne.mockResolvedValue(linkRow({ revoked_at: new Date() }));
        const ok = await f.inject({ method: "POST", url: `${B}/deck/links/l-1/revoke` });
        expect(ok.json().data.link.status).toBe("revoked");
    });
    it("a target of another workspace is a 404 and no link is made", async () => {
        const f = await app();
        mocks.queryOne.mockImplementation(async (sql: string) => (/FROM raise_decks/.test(sql) ? { file_id: "f-1" } : null));
        const res = await f.inject({ method: "POST", url: `${B}/targets/t-foreign/deck-link` });
        expect(res.statusCode).toBe(404);
        expect(mocks.execute).not.toHaveBeenCalled();
    });
    it("a target link reuses the active link of that investor, and makes a 30 day one when there is none", async () => {
        const f = await app();
        const existing = linkRow({ id: "l-reuse", target_id: "t-1" });
        mocks.queryOne.mockImplementation(async (sql: string) =>
            /FROM fundraising_targets/.test(sql) ? { id: "t-1", fund_id: "fund-1" } : /FROM raise_decks/.test(sql) ? { file_id: "f-1" } : /target_id = \?/.test(sql) ? existing : null);
        const res = await f.inject({ method: "POST", url: `${B}/targets/t-1/deck-link` });
        expect(res.json().data).toMatchObject({ created: false, link: { id: "l-reuse" } });
        expect(mocks.execute).not.toHaveBeenCalled();

        const fresh = linkRow({ id: "l-new", target_id: "t-1", label: "Acme Ventures" });
        mocks.queryOne.mockImplementation(async (sql: string) =>
            /FROM fundraising_targets/.test(sql) ? { id: "t-1", fund_id: "fund-1" } : /FROM raise_decks/.test(sql) ? { file_id: "f-1" } : /FROM vc_funds/.test(sql) ? { name: "Acme Ventures" }
            : /COUNT/.test(sql) ? { n: 0 } : /target_id = \?/.test(sql) ? null : /FROM raise_deck_links WHERE id/.test(sql) ? fresh : null);
        const res2 = await f.inject({ method: "POST", url: `${B}/targets/t-1/deck-link` });
        expect(res2.json().data).toMatchObject({ created: true, link: { id: "l-new", label: "Acme Ventures" } });
        const ins = mocks.execute.mock.calls.find((c) => /INSERT INTO raise_deck_links/.test(sqlOf(c)))!;
        expect(ins[1]!.at(-1)).toBe(30);
        expect(ins[1]).toContain("t-1");
    });
});

describe("the public link", () => {
    const live = (over: any = {}) => {
        const row = linkRow(over);
        mocks.queryOne.mockImplementation(async (sql: string) => (/FROM raise_deck_links WHERE token/.test(sql) ? row : /FROM raise_decks/.test(sql) ? { file_id: "f-1" } : null));
        return row;
    };
    it("a token that is not 43 url-safe characters is a 404 without touching the database", async () => {
        const f = await app();
        for (const bad of ["abc", "a".repeat(44), "..%2f..%2fetc", `${"a".repeat(42)}$`]) {
            const res = await f.inject({ method: "GET", url: `${PUB}/${bad}` });
            expect(res.statusCode, bad).toBe(404);
            expect(res.json().error.code).toBe("not_found");
        }
        expect(mocks.queryOne).not.toHaveBeenCalled();
    });
    it("unknown, revoked, expired and deckless tokens are the same 404 body", async () => {
        const f = await app();
        const token = newToken();
        const bodies: string[] = [];
        const hit = async () => { const r = await f.inject({ method: "GET", url: `${PUB}/${token}` }); bodies.push(JSON.stringify(r.json())); return r.statusCode; };
        expect(await hit()).toBe(404); // unknown
        live({ token, revoked_at: new Date() });
        expect(await hit()).toBe(404);
        live({ token, is_expired: 1 });
        expect(await hit()).toBe(404);
        live({ token });
        mocks.queryOne.mockImplementation(async (sql: string) => (/FROM raise_deck_links WHERE token/.test(sql) ? linkRow({ token }) : null)); // no deck row
        expect(await hit()).toBe(404);
        expect(new Set(bodies).size).toBe(1);
        expect(mocks.execute).not.toHaveBeenCalled();
    });
    it("the meta of a live link names the file and does not count a view", async () => {
        const f = await app();
        const row = live();
        const res = await f.inject({ method: "GET", url: `${PUB}/${row.token}` });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ success: true, data: { name: "Deck.pdf", kind: "pdf", size_bytes: PDF.length, previewable: true } });
        expect(res.headers["x-robots-tag"]).toContain("noindex");
        expect(mocks.execute).not.toHaveBeenCalled();
    });
    it("the file is served inline with locked-down headers and counts one view", async () => {
        const f = await app();
        const row = live();
        const res = await f.inject({ method: "GET", url: `${PUB}/${row.token}/file` });
        expect(res.statusCode).toBe(200);
        expect(res.headers["content-type"]).toBe("application/pdf");
        expect(res.headers["content-disposition"]).toContain("inline;");
        expect(res.headers["x-content-type-options"]).toBe("nosniff");
        expect(res.headers["cache-control"]).toBe("private, no-store");
        expect(res.rawPayload.equals(PDF)).toBe(true);
        const views = mocks.execute.mock.calls.filter((c) => /view_count = view_count \+ 1/.test(sqlOf(c)));
        expect(views).toHaveLength(1);
        expect(views[0]![1]).toEqual([row.id]);
    });
    it("?download=1 forces a download; a pptx is always a download", async () => {
        const f = await app();
        const row = live();
        const dl = await f.inject({ method: "GET", url: `${PUB}/${row.token}/file?download=1` });
        expect(dl.headers["content-disposition"]).toContain("attachment;");
        mocks.getFile.mockResolvedValue({ ...FILE, name: "Deck.pptx", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation" });
        const pp = await f.inject({ method: "GET", url: `${PUB}/${row.token}/file` });
        expect(pp.headers["content-disposition"]).toContain("attachment;");
        expect((await f.inject({ method: "GET", url: `${PUB}/${row.token}/file?download=maybe` })).statusCode).toBe(404);
    });
    it("a HEAD request does not count a view, and a storage failure does not either", async () => {
        const f = await app();
        const row = live();
        await f.inject({ method: "HEAD", url: `${PUB}/${row.token}/file` });
        expect(mocks.execute).not.toHaveBeenCalled();
        mocks.openFileStream.mockRejectedValue(new FilesError(503, "storage_error", "The file could not be read from storage"));
        const res = await f.inject({ method: "GET", url: `${PUB}/${row.token}/file` });
        expect(res.statusCode).toBe(503);
        expect(JSON.stringify(res.json())).not.toContain("storage");
        expect(mocks.execute).not.toHaveBeenCalled();
    });
    it("needs no login: the public routes never call authenticate", async () => {
        const f: any = Fastify();
        let called = 0;
        f.decorate("authenticate", async () => { called++; throw Object.assign(new Error("no"), { statusCode: 401 }); });
        f.decorate("r2", {});
        await f.register(multipart);
        await f.register(fundingRaiseDeckRoutes);
        const row = linkRow();
        mocks.queryOne.mockImplementation(async (sql: string) => (/FROM raise_deck_links WHERE token/.test(sql) ? row : /FROM raise_decks/.test(sql) ? { file_id: "f-1" } : null));
        expect((await f.inject({ method: "GET", url: `${PUB}/${row.token}` })).statusCode).toBe(200);
        expect(called).toBe(0);
        expect((await f.inject({ method: "GET", url: `${B}/deck` })).statusCode).toBe(401);
    });
});

describe("registered next to the other Raise routes", () => {
  it("the target routes of the pipeline and the deck link of a target answer side by side", async () => {
    const { default: fundingRaiseRoutes } = await import("../routes/funding-raise/index.js");
    const f: any = Fastify();
    f.decorate("authenticate", async (request: any) => { request.auth = { userId: "u-1" }; });
    f.decorate("r2", {});
    await f.register(multipart);
    await f.register(fundingRaiseRoutes);
    await f.register(fundingRaiseDeckRoutes);
    // the pipeline's own route still answers (no such target: its 404), and the new one answers its own 404 for the same id
    const one = await f.inject({ method: "GET", url: `${B}/targets/t-x` });
    expect(one.statusCode).toBe(404);
    expect(one.json().error.message).toContain("Target not found");
    mocks.queryOne.mockImplementation(async (sql: string) => (/FROM raise_decks/.test(sql) ? { file_id: "f-1" } : null));
    const two = await f.inject({ method: "POST", url: `${B}/targets/t-x/deck-link` });
    expect(two.statusCode).toBe(404);
    expect(two.json().error.message).toBe("Target not found");
    expect((await f.inject({ method: "GET", url: `${B}/deck` })).statusCode).toBe(200);
    expect((await f.inject({ method: "GET", url: `${B}/profile` })).statusCode).toBe(200);
  });
});
