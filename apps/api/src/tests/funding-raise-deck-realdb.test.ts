/**
 * Raise pitch deck on a real database (migration 115), through the real routes and services with an in-memory stand-in for R2.
 *
 * Skipped unless CRM_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 that has the schema and migrations applied (through 115). Checks:
 *   - migration 115 re-runs without error and keeps the data,
 *   - upload stores one private object under ws/<workspace_id>/, one deck row per workspace; replace swaps it and trashes the old file (never two live decks),
 *   - tenant isolation: another workspace sees no deck, cannot read the bytes, cannot revoke or list the links, cannot make a link for a target that is not its own,
 *   - links: create, expiry (checked by the database clock), revoke, view counting, last viewed, a replaced deck is what a link serves, deleting the deck revokes all links,
 *   - the per-investor link is reused while active and a fresh one is made after it was revoked or expired,
 *   - a viewer can read and cannot write; strict file checks refuse before anything is stored.
 * Never point it at a real database: it deletes the rows of two test workspaces and every vc_funds row.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, it, vi } from "vitest";
import Fastify from "fastify";
import multipart from "@fastify/multipart";

const URL_ = process.env.CRM_TEST_DATABASE_URL;
const WS1 = "ws-deck-a", WS2 = "ws-deck-b";

// the object store: a Map keyed by the R2 key, so the test can see exactly what is stored where
const store = vi.hoisted(() => new Map<string, { bytes: Buffer; type: string }>());
vi.mock("../lib/r2-sign.js", async (orig) => ({
    ...(await orig<typeof import("../lib/r2-sign.js")>()),
    r2PutObject: async (_r2: any, key: string, bytes: Buffer, type: string) => { store.set(key, { bytes, type }); },
    r2DeleteObject: async (_r2: any, key: string) => store.delete(key),
    r2GetObject: async (_r2: any, key: string) => {
        const o = store.get(key);
        return o ? new Response(o.bytes, { status: 200, headers: { "content-type": o.type } }) : new Response("missing", { status: 404 });
    },
}));
vi.mock("../middleware/workspace-guard.js", () => ({
    verifyWorkspaceAccess: async (request: any) => {
        request.workspace = { id: String(request.headers["x-ws"] ?? WS1), role: request.headers["x-test-role"] ?? "owner" };
    },
}));

const pdf = (tag: string) => Buffer.from(`%PDF-1.7\n% ${tag}\n1 0 obj\n<<>>\nendobj\n%%EOF`, "latin1");
const PPTX = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("....[Content_Types].xml....ppt/presentation.xml....", "latin1")]);
const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
function form(filename: string, mime: string, bytes: Buffer) {
    const boundary = "----pdreal";
    const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`);
    return { payload: Buffer.concat([head, bytes, Buffer.from(`\r\n--${boundary}--\r\n`)]), headers: { "content-type": `multipart/form-data; boundary=${boundary}` } };
}

describe.skipIf(!URL_)("Raise pitch deck on a real database", () => {
    let query: any, execute: any, closePool: any, f: any, targets: any;
    const B = "/api/v1/funding/raise", PUB = "/api/v1/public/raise-deck";
    const as = (ws: string, role = "owner") => ({ "x-ws": ws, "x-test-role": role });
    const upload = (ws: string, name: string, mime: string, bytes: Buffer, role = "owner") => { const m = form(name, mime, bytes); return f.inject({ method: "POST", url: `${B}/deck`, payload: m.payload, headers: { ...m.headers, ...as(ws, role) } }); };
    const get = (ws: string) => f.inject({ method: "GET", url: `${B}/deck`, headers: as(ws) }).then((r: any) => r.json().data);
    const mkLink = (ws: string, body: any = {}) => f.inject({ method: "POST", url: `${B}/deck/links`, payload: body, headers: as(ws) }).then((r: any) => ({ status: r.statusCode, link: r.json().data?.link }));
    const cleanup = async () => {
        for (const t of ["raise_decks", "raise_deck_links", "fundraising_stage_log", "fundraising_targets", "files", "search_index", "file_chunks"]) await execute(`DELETE FROM ${t} WHERE workspace_id IN (?, ?)`, [WS1, WS2]);
        await execute("DELETE FROM vc_funds");
        store.clear();
    };
    const liveFiles = async (ws: string) => (await query("SELECT * FROM files WHERE workspace_id = ? AND source_ref = 'raise_deck' ORDER BY created_at, id", [ws])) as any[];

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        process.env.FUNDING_SUITE = "on";
        ({ execute, query, closePool } = (await import("@plutomis/db")) as any);
        targets = await import("../services/funding-raise/targets.service.js");
        const routes = (await import("../routes/funding-raise-deck/index.js")).default;
        f = Fastify();
        f.decorate("authenticate", async (request: any) => { request.auth = { userId: String(request.headers["x-user"] ?? "u-owner") }; });
        f.decorate("r2", { accountId: "a", accessKeyId: "k", secretAccessKey: "s", bucketName: "b" });
        await f.register(multipart);
        await f.register(routes);
        await cleanup();
        await execute("INSERT INTO vc_funds (id, slug, name, fund_type, country, stages, sectors) VALUES (?, ?, ?, 'vc', 'India', 'seed', 'ai')", ["00000000-0000-4f00-8000-000000000001", "deck-fund-1", "Deck Fund One"]);
    });
    afterAll(async () => {
        if (!execute) return;
        await cleanup();
        await closePool?.();
    }, 60_000);

    it("migration 115 re-runs without error and keeps the data", async () => {
        const mysql = (await import("mysql2/promise")) as any;
        const conn = await mysql.createConnection({ uri: URL_, multipleStatements: true });
        try {
            const sql = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../../../infra/database/115-raise-pitch-deck.sql"), "utf8");
            await execute("INSERT INTO raise_decks (workspace_id, file_id) VALUES (?, ?)", ["ws-deck-mig", "11111111-1111-4111-8111-111111111111"]);
            await conn.query(sql);
            await conn.query(sql);
            assert.equal(Number((await query("SELECT COUNT(*) AS n FROM raise_decks WHERE workspace_id = 'ws-deck-mig'"))[0].n), 1);
            await execute("DELETE FROM raise_decks WHERE workspace_id = 'ws-deck-mig'");
            const cols = (await query("SHOW COLUMNS FROM raise_deck_links")).map((c: any) => c.Field);
            for (const c of ["id", "workspace_id", "token", "label", "target_id", "created_by", "created_at", "expires_at", "revoked_at", "view_count", "last_viewed_at"]) assert.ok(cols.includes(c), c);
            const coll = (await query("SELECT TABLE_COLLATION AS c FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('raise_decks','raise_deck_links')")).map((r: any) => r.c);
            assert.deepEqual(coll, ["utf8mb4_unicode_ci", "utf8mb4_unicode_ci"]);
        } finally { await conn.end(); }
    });

    describe("upload, replace, delete", () => {
        it("nothing uploaded yet: no deck", async () => {
            assert.deepEqual((await get(WS1)).deck, null);
        });
        it("a pdf is stored privately under ws/<workspace_id>/ with one deck row", async () => {
            const res = await upload(WS1, "Acme Deck.pdf", "application/pdf", pdf("v1"));
            assert.equal(res.statusCode, 201, res.body);
            const d = res.json().data.deck;
            assert.equal(d.name, "Acme Deck.pdf");
            assert.equal(d.kind, "pdf");
            assert.equal(d.size_bytes, pdf("v1").length);
            assert.ok(d.uploaded_at);
            const files = await liveFiles(WS1);
            assert.equal(files.length, 1);
            assert.ok(String(files[0].storage_key).startsWith(`ws/${WS1}/`));
            assert.equal(files[0].mime, "application/pdf");
            assert.equal(files[0].deleted_at, null);
            assert.ok(store.get(files[0].storage_key)!.bytes.equals(pdf("v1")));
            assert.equal(Number((await query("SELECT COUNT(*) AS n FROM raise_decks WHERE workspace_id = ?", [WS1]))[0].n), 1);
        });
        it("the founder reads the bytes back; the response carries no storage key", async () => {
            const res = await f.inject({ method: "GET", url: `${B}/deck/file?disposition=inline`, headers: as(WS1) });
            assert.equal(res.statusCode, 200);
            assert.ok(res.rawPayload.equals(pdf("v1")));
            assert.equal(res.headers["content-type"], "application/pdf");
            assert.ok(!JSON.stringify((await get(WS1))).includes("ws/"));
        });
        it("replace keeps ONE current deck: the row points at the new file and the old file is in the trash", async () => {
            const before = (await liveFiles(WS1))[0];
            const res = await upload(WS1, "Acme Deck v2.pdf", "application/pdf", pdf("v2"), "member");
            assert.equal(res.statusCode, 201, res.body);
            assert.equal(res.json().data.deck.name, "Acme Deck v2.pdf");
            const files = await liveFiles(WS1);
            assert.equal(files.length, 2);
            const old = files.find((x) => x.id === before.id);
            assert.ok(old.deleted_at, "the replaced file is soft-deleted (purged after 30 days by the Files job)");
            assert.equal(files.filter((x) => !x.deleted_at).length, 1);
            assert.equal(Number((await query("SELECT COUNT(*) AS n FROM raise_decks WHERE workspace_id = ?", [WS1]))[0].n), 1);
            const read = await f.inject({ method: "GET", url: `${B}/deck/file`, headers: as(WS1) });
            assert.ok(read.rawPayload.equals(pdf("v2")));
        });
        it("strict checks refuse before anything is stored", async () => {
            const keys = store.size;
            const rows = (await liveFiles(WS1)).length;
            const bad: Array<[string, string, string, Buffer, number]> = [
                ["d.docx", "application/pdf", "x", pdf("x"), 415],
                ["d.pdf", "application/pdf", "x", Buffer.from("<html></html>"), 415],
                ["d.pdf", "text/html", "x", pdf("x"), 415],
                ["d.pptx", PPTX_MIME, "x", pdf("x"), 415],
                ["d.pdf", "application/pdf", "x", Buffer.alloc(0), 400],
            ];
            for (const [name, mime, , bytes, status] of bad) assert.equal((await upload(WS1, name, mime, bytes)).statusCode, status, name);
            assert.equal(store.size, keys);
            assert.equal((await liveFiles(WS1)).length, rows);
        });
        it("a pptx is accepted and replaces the pdf", async () => {
            const res = await upload(WS2, "Deck.pptx", PPTX_MIME, PPTX);
            assert.equal(res.statusCode, 201, res.body);
            assert.equal(res.json().data.deck.kind, "pptx");
            assert.equal((await liveFiles(WS2))[0].mime, PPTX_MIME);
        });
        it("a viewer reads but cannot upload or delete", async () => {
            assert.equal((await upload(WS1, "d.pdf", "application/pdf", pdf("v"), "viewer")).statusCode, 403);
            assert.equal((await f.inject({ method: "DELETE", url: `${B}/deck`, headers: as(WS1, "viewer") })).statusCode, 403);
            assert.equal((await f.inject({ method: "GET", url: `${B}/deck`, headers: as(WS1, "viewer") })).statusCode, 200);
        });
    });

    describe("tenant isolation", () => {
        it("workspace B sees its own deck only and never reads A's bytes", async () => {
            const a = await get(WS1), b = await get(WS2);
            assert.equal(a.deck.name, "Acme Deck v2.pdf");
            assert.equal(b.deck.name, "Deck.pptx");
            const readB = await f.inject({ method: "GET", url: `${B}/deck/file`, headers: as(WS2) });
            assert.ok(readB.rawPayload.equals(PPTX));
            assert.ok(!readB.rawPayload.equals(pdf("v2")));
        });
        it("a workspace with no deck gets a 404 for the file, not another workspace's", async () => {
            const res = await f.inject({ method: "GET", url: `${B}/deck/file`, headers: as("ws-deck-none") });
            assert.equal(res.statusCode, 404);
        });
        it("links are listed per workspace and cannot be revoked from another one", async () => {
            const { link } = await mkLink(WS1, { label: "iso" });
            assert.equal((await get(WS2)).links.length, 0);
            const res = await f.inject({ method: "POST", url: `${B}/deck/links/${link.id}/revoke`, headers: as(WS2) });
            assert.equal(res.statusCode, 404);
            const still = (await get(WS1)).links.find((l: any) => l.id === link.id);
            assert.equal(still.status, "active");
        });
        it("a target of another workspace is a 404 and no link is made", async () => {
            const t = await targets.addTarget({ workspaceId: WS2, userId: "u-b", role: "owner" }, "00000000-0000-4f00-8000-000000000001", "manual");
            const before = Number((await query("SELECT COUNT(*) AS n FROM raise_deck_links"))[0].n);
            const res = await f.inject({ method: "POST", url: `${B}/targets/${t.target.id}/deck-link`, headers: as(WS1) });
            assert.equal(res.statusCode, 404);
            assert.equal(Number((await query("SELECT COUNT(*) AS n FROM raise_deck_links"))[0].n), before);
        });
    });

    describe("links", () => {
        const view = (token: string, qs = "") => f.inject({ method: "GET", url: `${PUB}/${token}/file${qs}` });
        const row = async (id: string) => (await query("SELECT * FROM raise_deck_links WHERE id = ?", [id]))[0];

        it("an active link serves the current deck without a login, counts views and the last view time", async () => {
            const { status, link } = await mkLink(WS1, { label: "Seed list" });
            assert.equal(status, 201);
            assert.equal(link.status, "active");
            assert.equal(link.view_count, 0);
            assert.equal(link.expires_at, null);
            assert.equal(link.path, `/deck/${link.token}`);
            const meta = await f.inject({ method: "GET", url: `${PUB}/${link.token}` });
            assert.deepEqual(meta.json().data, { name: "Acme Deck v2.pdf", kind: "pdf", size_bytes: pdf("v2").length, previewable: true });
            assert.equal(Number((await row(link.id)).view_count), 0, "reading the meta is not a view");
            const r1 = await view(link.token);
            assert.equal(r1.statusCode, 200);
            assert.ok(r1.rawPayload.equals(pdf("v2")));
            assert.equal(r1.headers["x-content-type-options"], "nosniff");
            await view(link.token, "?download=1");
            const r = await row(link.id);
            assert.equal(Number(r.view_count), 2);
            assert.ok(r.last_viewed_at);
            const listed = (await get(WS1)).links.find((l: any) => l.id === link.id);
            assert.equal(listed.view_count, 2);
            assert.ok(listed.last_viewed_at);
        });
        it("the stored link keeps no visitor data", async () => {
            const cols = (await query("SHOW COLUMNS FROM raise_deck_links")).map((c: any) => c.Field);
            assert.ok(!cols.some((c: string) => /ip|agent|email|referer|viewer/i.test(c)), cols.join(","));
        });
        it("revoke ends the link at once and is idempotent", async () => {
            const { link } = await mkLink(WS1);
            assert.equal((await view(link.token)).statusCode, 200);
            const rev = await f.inject({ method: "POST", url: `${B}/deck/links/${link.id}/revoke`, headers: as(WS1) });
            assert.equal(rev.json().data.link.status, "revoked");
            const again = await f.inject({ method: "POST", url: `${B}/deck/links/${link.id}/revoke`, headers: as(WS1) });
            assert.equal(again.statusCode, 200);
            const dead = await view(link.token);
            assert.equal(dead.statusCode, 404);
            assert.equal((await f.inject({ method: "GET", url: `${PUB}/${link.token}` })).statusCode, 404);
            assert.equal(Number((await row(link.id)).view_count), 1, "a revoked link counts nothing");
        });
        it("expiry uses the database clock: a link past its time is a 404 and shows as expired; one in the future works", async () => {
            const { link } = await mkLink(WS1, { expires_in_days: 7 });
            assert.ok(link.expires_at);
            const days = (new Date(link.expires_at).getTime() - Date.now()) / 86_400_000;
            assert.ok(days > 6.9 && days < 7.1, String(days));
            assert.equal((await view(link.token)).statusCode, 200);
            await execute("UPDATE raise_deck_links SET expires_at = NOW(3) - INTERVAL 1 SECOND WHERE id = ?", [link.id]);
            assert.equal((await view(link.token)).statusCode, 404);
            assert.equal((await get(WS1)).links.find((l: any) => l.id === link.id).status, "expired");
        });
        it("a random token and a token of the wrong shape are the same 404", async () => {
            const a = await f.inject({ method: "GET", url: `${PUB}/${"A".repeat(43)}` });
            const b = await f.inject({ method: "GET", url: `${PUB}/short` });
            assert.equal(a.statusCode, 404);
            assert.deepEqual(a.json(), b.json());
        });
        it("a replaced deck is what an existing link serves next", async () => {
            const { link } = await mkLink(WS1);
            assert.ok((await view(link.token)).rawPayload.equals(pdf("v2")));
            assert.equal((await upload(WS1, "Final.pdf", "application/pdf", pdf("v3"))).statusCode, 201);
            assert.ok((await view(link.token)).rawPayload.equals(pdf("v3")));
        });
        it("the investor link of a pipeline target is reused while active, and renewed after a revoke or an expiry", async () => {
            const t = await targets.addTarget({ workspaceId: WS1, userId: "u-a", role: "owner" }, "00000000-0000-4f00-8000-000000000001", "manual");
            const tid = t.target.id;
            const first = (await f.inject({ method: "POST", url: `${B}/targets/${tid}/deck-link`, headers: as(WS1) })).json().data;
            assert.equal(first.created, true);
            assert.equal(first.link.label, "Deck Fund One");
            assert.equal(first.link.target_id, tid);
            const days = (new Date(first.link.expires_at).getTime() - Date.now()) / 86_400_000;
            assert.ok(days > 29.9 && days < 30.1, String(days));
            const again = (await f.inject({ method: "POST", url: `${B}/targets/${tid}/deck-link`, headers: as(WS1) })).json().data;
            assert.deepEqual({ created: again.created, id: again.link.id }, { created: false, id: first.link.id });
            await f.inject({ method: "POST", url: `${B}/deck/links/${first.link.id}/revoke`, headers: as(WS1) });
            const renewed = (await f.inject({ method: "POST", url: `${B}/targets/${tid}/deck-link`, headers: as(WS1) })).json().data;
            assert.equal(renewed.created, true);
            assert.notEqual(renewed.link.token, first.link.token);
            await execute("UPDATE raise_deck_links SET expires_at = NOW(3) - INTERVAL 1 MINUTE WHERE id = ?", [renewed.link.id]);
            const third = (await f.inject({ method: "POST", url: `${B}/targets/${tid}/deck-link`, headers: as(WS1) })).json().data;
            assert.equal(third.created, true);
        });
        it("no deck, no link: a workspace without one gets 409 no_deck", async () => {
            const res = await f.inject({ method: "POST", url: `${B}/deck/links`, payload: {}, headers: as("ws-deck-none") });
            assert.equal(res.statusCode, 409);
            assert.equal(res.json().error.code, "no_deck");
        });
        it("deleting the deck revokes every link and trashes the file; the links answer 404", async () => {
            const { link } = await mkLink(WS2);
            assert.equal((await view(link.token)).statusCode, 200);
            const res = await f.inject({ method: "DELETE", url: `${B}/deck`, headers: as(WS2) });
            assert.equal(res.statusCode, 200);
            assert.ok(res.json().data.links_revoked >= 1);
            assert.equal((await get(WS2)).deck, null);
            assert.equal((await view(link.token)).statusCode, 404);
            assert.equal(Number((await query("SELECT COUNT(*) AS n FROM raise_deck_links WHERE workspace_id = ? AND revoked_at IS NULL", [WS2]))[0].n), 0);
            assert.ok((await liveFiles(WS2)).every((x) => x.deleted_at));
            assert.equal(Number((await query("SELECT COUNT(*) AS n FROM raise_decks WHERE workspace_id = ?", [WS2]))[0].n), 0);
            assert.equal((await f.inject({ method: "DELETE", url: `${B}/deck`, headers: as(WS2) })).statusCode, 404);
            // workspace A is untouched
            assert.equal((await get(WS1)).deck.name, "Final.pdf");
        });
        it("a deck deleted from the Files page counts as no deck and its links stop", async () => {
            const { link } = await mkLink(WS1);
            const cur = (await liveFiles(WS1)).find((x) => !x.deleted_at);
            await execute("UPDATE files SET deleted_at = NOW(3) WHERE id = ?", [cur.id]);
            assert.equal((await get(WS1)).deck, null);
            assert.equal((await view(link.token)).statusCode, 404);
        });
        it("the suite flag switched off hides every route and the link", async () => {
            await upload(WS1, "Back.pdf", "application/pdf", pdf("v4"));
            const { link } = await mkLink(WS1);
            process.env.FUNDING_SUITE = "off";
            try {
                assert.equal((await f.inject({ method: "GET", url: `${B}/deck`, headers: as(WS1) })).statusCode, 404);
                assert.equal((await view(link.token)).statusCode, 404);
            } finally { process.env.FUNDING_SUITE = "on"; }
            assert.equal((await view(link.token)).statusCode, 200);
        });
    });
});
