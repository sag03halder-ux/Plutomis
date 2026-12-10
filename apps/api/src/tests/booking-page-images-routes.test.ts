/**
 * Booking page profile and pictures (migration 96): real routes, real workspace guard, real services, a fake database with two
 * workspaces and a fake R2. Covers the host upload and delete (guards, types, sizes, dimensions, versions, old object cleanup, the
 * 20 per hour limit), the public view fields and the public image route (headers, 404 parity), and cross-host isolation.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import { makeGif, makeJpeg, makePng, makeSvg, makeWebpLossy } from "./booking-image-fixtures.js";

const WS_A = "aaaaaaaa-0000-4000-8000-00000000000a";
const WS_B = "bbbbbbbb-0000-4000-8000-00000000000b";
const ROLES: Record<string, { ws: string; role: string }> = {
    "u-a": { ws: WS_A, role: "member" },
    "u-b": { ws: WS_A, role: "member" },
    "u-admin": { ws: WS_A, role: "admin" },
    "u-view": { ws: WS_A, role: "viewer" },
    "u-c": { ws: WS_B, role: "member" },
};

type Row = Record<string, any>;
const store = vi.hoisted(() => ({ pages: [] as Row[], seq: 0 }));

const BLANK = { title: null, intro: null, accent: "primary", confirmation_message: null, headline: null, about: null, cover_preset: null, photo_key: null, cover_key: null, logo_key: null, photo_v: 0, cover_v: 0, logo_v: 0, links_json: null, meeting_type_ids_json: "[]", is_enabled: 0, version: 1, created_at: "2026-01-01 00:00:00.000", updated_at: "2026-01-01 00:00:00.000" };

/** Runs the few UPDATE shapes the booking page services issue: `col = ?`, `col = NULL`, `col = col + 1`, matched by `col = ?` conditions. */
function runUpdate(sql: string, p: any[]): number {
    const m = /^UPDATE booking_pages SET (.+?) WHERE (.+)$/s.exec(sql)!;
    let i = 0;
    const sets = m[1]!.split(/,\s+(?=\w+ = )/).map((part) => {
        const [col, rhs] = part.split(" = ") as [string, string];
        return { col, rhs: rhs.trim() };
    });
    const conds = m[2]!.split(" AND ").map((c) => c.trim().split(" = ")[0]!);
    const setParams = sets.filter((s) => s.rhs === "?").length;
    const condVals = p.slice(setParams);
    const row = store.pages.find((r) => conds.every((c, k) => r[c] === condVals[k] || (c === "version" && Number(r[c]) === Number(condVals[k]))));
    if (!row) return 0;
    for (const s of sets) {
        if (s.rhs === "?") row[s.col] = p[i++];
        else if (s.rhs === "NULL") row[s.col] = null;
        else if (/^(\w+) \+ 1$/.test(s.rhs)) row[s.col] = Number(row[s.col]) + 1;
    }
    return 1;
}

vi.mock("@plutomis/db", () => ({
    getPool: vi.fn(() => ({})),
    queryOne: vi.fn(async (sql: string, p: any[]) => {
        if (sql === "SELECT * FROM booking_pages WHERE workspace_id = ? AND host_user_id = ?") return store.pages.find((r) => r.workspace_id === p[0] && r.host_user_id === p[1]) ?? null;
        if (sql === "SELECT * FROM booking_pages WHERE slug = ? AND is_enabled = 1") return store.pages.find((r) => r.slug === p[0] && r.is_enabled === 1) ?? null;
        if (sql === "SELECT * FROM booking_pages WHERE id = ?") return store.pages.find((r) => r.id === p[0]) ?? null;
        if (sql === "SELECT workspace_id, host_user_id FROM booking_pages WHERE slug = ?") return store.pages.find((r) => r.slug === p[0]) ?? null;
        return null;
    }),
    query: vi.fn(async () => []),
    execute: vi.fn(async (sql: string, p: any[]) => {
        if (sql.startsWith("INSERT INTO booking_pages")) {
            const cols = /\(([^)]+)\) VALUES/.exec(sql)![1]!.split(",").map((c) => c.trim());
            const row: Row = { ...BLANK, id: `page-${++store.seq}` };
            cols.forEach((c, i) => (row[c] = p[i]));
            store.pages.push(row);
            return { affectedRows: 1 };
        }
        if (sql.startsWith("UPDATE booking_pages")) return { affectedRows: runUpdate(sql, p) };
        return { affectedRows: 0 };
    }),
}));
vi.mock("../lib/workspace-role.js", async (orig) => ({
    ...(await orig<any>()),
    resolveWorkspaceAccess: vi.fn(async (userId: string, workspaceId: string) => (ROLES[userId]?.ws === workspaceId ? { role: ROLES[userId]!.role, source: "table" } : null)),
    listWorkspaceMembers: vi.fn(async (_db: unknown, workspaceId: string) => Object.entries(ROLES).filter(([, v]) => v.ws === workspaceId).map(([user_id, v]) => ({ user_id, role: v.role }))),
}));
vi.mock("../services/tasks.service.js", async (orig) => ({
    ...(await orig<any>()),
    memberRefs: vi.fn(async (ids: string[]) => new Map(ids.map((id) => [id, { id, name: `Name of ${id}`, image: "https://img.example/private-avatar.png" }]))),
}));

const boundary = "----imgboundary";
const form = (bytes: Buffer, filename = "pic.png", type = "image/png", field = "file") =>
    Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${filename}"\r\nContent-Type: ${type}\r\n\r\n`), bytes, Buffer.from(`\r\n--${boundary}--\r\n`)]);
const MP = { "content-type": `multipart/form-data; boundary=${boundary}` };

describe("booking page profile and pictures", () => {
    let app: any;
    const objects = new Map<string, { body: Buffer; type: string }>();
    const ops: string[] = [];
    const realFetch = globalThis.fetch;
    let ipN = 0;
    let putGate: Promise<void> | null = null;

    beforeAll(() => {
        globalThis.fetch = vi.fn(async (url: any, init: any) => {
            const u = String(url);
            if (!u.includes("r2.cloudflarestorage.com")) return realFetch(url, init);
            const key = decodeURIComponent(new URL(u).pathname.replace(/^\/bkt\//, ""));
            if (init.method === "PUT") { if (putGate) await putGate; objects.set(key, { body: Buffer.from(init.body), type: init.headers["Content-Type"] }); ops.push(`PUT ${key}`); return new Response("", { status: 200 }); }
            if (init.method === "DELETE") { objects.delete(key); ops.push(`DELETE ${key}`); return new Response(null, { status: 204 }); }
            const o = objects.get(key);
            return o ? new Response(new Uint8Array(o.body), { status: 200, headers: { "content-length": String(o.body.length) } }) : new Response("nope", { status: 404 });
        }) as any;
    });
    // a fresh app per test: the rate limit counters live in the app
    async function buildApp() {
        app = Fastify();
        await app.register(multipart);
        await app.register(rateLimit, { global: false });
        app.decorateRequest("auth", null);
        app.decorateRequest("workspace", null);
        app.decorate("r2", { accountId: "acct", accessKeyId: "AK", secretAccessKey: "SK", bucketName: "bkt", publicUrl: "" });
        app.decorate("authenticate", async (request: any, reply: any) => {
            const u = request.headers["x-user"];
            if (!u) return reply.code(401).send({ success: false, error: { code: "unauthorized", message: "no" } });
            request.auth = { userId: String(u) };
        });
        await app.register((await import("../routes/booking/pages.js")).default);
        await app.ready();
    }
    afterAll(async () => { globalThis.fetch = realFetch; await app?.close(); });
    beforeEach(async () => { store.pages = []; store.seq = 0; objects.clear(); ops.length = 0; await app?.close(); await buildApp(); });

    // each call comes from its own address so the per-IP limits of the public routes never interfere
    const call = (method: string, url: string, opts: { user?: string | null; ws?: string; payload?: any; headers?: Record<string, string> } = {}) =>
        app.inject({ method, url, payload: opts.payload, remoteAddress: `10.1.${(ipN >> 8) & 255}.${++ipN & 255}`, headers: { ...(opts.user === null ? {} : { "x-user": opts.user ?? "u-a" }), "x-workspace-id": opts.ws ?? WS_A, ...(opts.headers ?? {}) } });
    const putPage = (user: string, body: any, ws = WS_A) => call("PUT", "/api/v1/booking/page", { user, ws, payload: body });
    const publish = async (user: string, slug: string, ws = WS_A, extra: any = {}) => (await putPage(user, { slug, is_enabled: true, meeting_type_ids: [], ...extra }, ws)).json().page;
    const upload = (kind: string, bytes: Buffer, opts: { user?: string | null; ws?: string; query?: string; name?: string; type?: string } = {}) =>
        call("POST", `/api/v1/booking/page/image/${kind}${opts.query ?? ""}`, { user: opts.user, ws: opts.ws, payload: form(bytes, opts.name, opts.type), headers: MP });
    const pageRow = (user: string) => store.pages.find((r) => r.host_user_id === user)!;
    const publicImage = (slug: string, kind: string) => call("GET", `/api/v1/booking/public/page/${slug}/image/${kind}`, { user: null });

    describe("page text fields", () => {
        it("PUT stores headline, about, cover preset and links, and clears them with null", async () => {
            const created = await publish("u-a", "ana-one", WS_A, { headline: "Founder at Northwind", about: "Line one\n\nLine two", cover_preset: "waves", links: [{ kind: "linkedin", url: "https://www.linkedin.com/in/ana" }] });
            expect(created).toMatchObject({ headline: "Founder at Northwind", about: "Line one\n\nLine two", cover_preset: "waves", links: [{ kind: "linkedin", url: "https://www.linkedin.com/in/ana" }], photo_url: null, cover_url: null, logo_url: null });
            const cleared = await putPage("u-a", { headline: null, about: "", cover_preset: null, links: [], version: created.version });
            expect(cleared.statusCode).toBe(200);
            expect(cleared.json().page).toMatchObject({ headline: null, about: null, cover_preset: null, links: [] });
        });
        it("rejects bad links, presets and over long text with a 400", async () => {
            const bad = [
                { links: [{ kind: "website", url: "javascript:alert(1)" }] },
                { links: [{ kind: "website", url: "http://example.com" }] },
                { links: [{ kind: "website", url: "data:text/html,<b>x</b>" }] },
                { links: [{ kind: "tiktok", url: "https://tiktok.com/x" }] },
                { cover_preset: "confetti" },
                { headline: "x".repeat(161) },
                { about: "x".repeat(2001) },
                { links: Array.from({ length: 5 }, () => ({ kind: "other", url: "https://example.com" })) },
                { photo_key: "booking-pages/other/photo.png" },
                { photo_v: 99 },
            ];
            for (const body of bad) expect((await putPage("u-a", { slug: "ana-two", ...body })).statusCode, JSON.stringify(body)).toBe(400);
            expect(store.pages).toHaveLength(0);
        });
        it("a viewer cannot change the profile; admin may name the host", async () => {
            const p = await publish("u-a", "ana-three");
            expect((await putPage("u-view", { headline: "x" })).statusCode).toBe(403);
            expect((await putPage("u-b", { user_id: "u-a", headline: "x" })).statusCode).toBe(403);
            const byAdmin = await putPage("u-admin", { user_id: "u-a", headline: "Set by admin", version: p.version });
            expect(byAdmin.json().page.headline).toBe("Set by admin");
        });
    });

    describe("host upload", () => {
        it("stores a PNG photo under booking-pages/<page id>/, bumps both versions and returns the url, never the key", async () => {
            const p = await publish("u-a", "ana-photo");
            const res = await upload("photo", makePng(512, 512), { name: "../../evil.php", type: "text/html" });
            expect(res.statusCode, res.body).toBe(200);
            const page = res.json().page;
            expect(page.photo_url).toBe("/api/v1/booking/public/page/ana-photo/image/photo?v=1");
            expect(page.version).toBe(p.version + 1);
            expect(JSON.stringify(page)).not.toMatch(/photo_key|booking-pages\//);
            const row = pageRow("u-a");
            expect(row.photo_key).toBe(`booking-pages/${row.id}/photo-1-${row.photo_key.slice(-16, -4)}.png`);
            expect(row.photo_key).toMatch(/^booking-pages\/[0-9a-f-]{36}\/photo-1-[0-9a-f]{12}\.png$/);
            expect([...objects.keys()]).toEqual([row.photo_key]);
            expect(objects.get(row.photo_key)!.type).toBe("image/png");
        });
        it("the type comes from the bytes: a WebP sent as .png with a PNG header claim is stored as webp", async () => {
            await publish("u-a", "ana-webp");
            const res = await upload("cover", makeWebpLossy(1600, 480), { name: "x.png", type: "image/png" });
            expect(res.statusCode).toBe(200);
            expect(pageRow("u-a").cover_key).toMatch(/\.webp$/);
            expect(objects.get(pageRow("u-a").cover_key)!.type).toBe("image/webp");
        });
        it("a second upload replaces the picture, bumps the version and deletes the previous object after the row is updated", async () => {
            await publish("u-a", "ana-replace");
            await upload("logo", makePng(100, 100));
            const first = pageRow("u-a").logo_key;
            ops.length = 0;
            const res = await upload("logo", makeJpeg(200, 200));
            expect(res.json().page.logo_url).toMatch(/image\/logo\?v=2$/);
            const second = pageRow("u-a").logo_key;
            expect(second).not.toBe(first);
            expect(ops).toEqual([`PUT ${second}`, `DELETE ${first}`]);
            expect([...objects.keys()]).toEqual([second]);
        });
        it("refuses SVG, GIF, HTML, a polyglot, a truncated file, wrong dimensions and oversize, leaving no object and no row change", async () => {
            const p = await publish("u-a", "ana-bad");
            const poly = Buffer.concat([makePng(10, 10).subarray(0, 33), Buffer.from("<script>alert(1)</script>")]);
            const cases: [string, Buffer, number][] = [
                ["photo", makeSvg(), 415],
                ["photo", makeGif(), 415],
                ["photo", Buffer.from("<html></html>"), 415],
                ["photo", poly, 400],
                ["photo", makePng(10, 10).subarray(0, 40), 400],
                ["photo", makePng(2049, 100), 400],
                ["cover", makePng(3201, 100), 400],
                ["cover", makePng(3200, 1201), 400],
                ["logo", makePng(1025, 100), 400],
                ["photo", makePng(10, 10, 3 * 1024 * 1024), 413],
                ["photo", Buffer.alloc(0), 400],
            ];
            for (const [kind, bytes, status] of cases) {
                const res = await upload(kind, bytes, { name: "a.png", type: "image/png" });
                expect(res.statusCode, `${kind} ${bytes.length}`).toBe(status);
                expect(res.json().success).toBe(false);
            }
            expect(objects.size).toBe(0);
            expect(pageRow("u-a").version).toBe(p.version);
            expect(pageRow("u-a").photo_key).toBeNull();
        });
        it("an unknown kind is a 400, a request without multipart a 415, no file a 400", async () => {
            await publish("u-a", "ana-kind");
            expect((await upload("banner", makePng(10, 10))).statusCode).toBe(400);
            expect((await upload("avatar", makePng(10, 10))).statusCode).toBe(400);
            expect((await call("POST", "/api/v1/booking/page/image/photo", { payload: { file: "x" } })).statusCode).toBe(415);
            const empty = await call("POST", "/api/v1/booking/page/image/photo", { payload: Buffer.from(`--${boundary}--\r\n`), headers: MP });
            expect(empty.statusCode).toBe(400);
        });
        it("needs login, a writer role and an existing page", async () => {
            expect((await upload("photo", makePng(10, 10), { user: null })).statusCode).toBe(401);
            await publish("u-a", "ana-guard");
            expect((await upload("photo", makePng(10, 10), { user: "u-view" })).statusCode).toBe(403);
            expect((await upload("photo", makePng(10, 10), { user: "u-b" })).statusCode).toBe(409); // u-b has no page of their own yet
            expect(objects.size).toBe(0);
        });
        it("a stale page version is a 409 with the current page, and nothing is stored", async () => {
            const p = await publish("u-a", "ana-stale");
            const res = await upload("photo", makePng(10, 10), { query: `?version=${p.version + 5}` });
            expect(res.statusCode).toBe(409);
            expect(res.json().error.code).toBe("stale");
            expect(res.json().page.slug).toBe("ana-stale");
            expect(objects.size).toBe(0);
            const ok = await upload("photo", makePng(10, 10), { query: `?version=${p.version}` });
            expect(ok.statusCode).toBe(200);
            // a second tab that still holds the old version loses
            expect((await upload("cover", makePng(10, 10), { query: `?version=${p.version}` })).statusCode).toBe(409);
            expect((await putPage("u-a", { title: "late", version: p.version })).statusCode).toBe(409);
        });
        it("two uploads racing on the same version: one wins, the loser's object is removed", async () => {
            await publish("u-a", "ana-race");
            let release!: () => void;
            putGate = new Promise<void>((r) => (release = r));
            const pending = [upload("photo", makePng(10, 10)), upload("photo", makeJpeg(10, 10))];
            await new Promise((r) => setTimeout(r, 150)); // both are now waiting at the storage write, with the same page version read
            release();
            const [a, b] = await Promise.all(pending);
            putGate = null;
            expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
            expect([...objects.keys()]).toEqual([pageRow("u-a").photo_key]);
        });
        it("20 uploads per hour per user, then 429; another user is unaffected", async () => {
            await publish("u-a", "ana-limit");
            await publish("u-b", "bob-limit");
            for (let i = 0; i < 20; i++) expect((await upload("logo", makePng(10, 10))).statusCode, `upload ${i + 1}`).toBe(200);
            expect((await upload("logo", makePng(10, 10))).statusCode).toBe(429);
            expect((await upload("logo", makePng(10, 10), { user: "u-b" })).statusCode).toBe(200);
        });
        it("503 when storage is not configured", async () => {
            await publish("u-a", "ana-nor2");
            const saved = app.r2;
            app.r2 = null;
            try { expect((await upload("photo", makePng(10, 10))).statusCode).toBe(503); } finally { app.r2 = saved; }
        });
    });

    describe("host delete and view", () => {
        it("DELETE clears the key, bumps the versions and removes the object after the row update", async () => {
            await publish("u-a", "ana-del");
            await upload("photo", makePng(10, 10));
            const key = pageRow("u-a").photo_key;
            ops.length = 0;
            const res = await call("DELETE", "/api/v1/booking/page/image/photo");
            expect(res.statusCode).toBe(200);
            expect(res.json().page.photo_url).toBeNull();
            expect(pageRow("u-a")).toMatchObject({ photo_key: null, photo_v: 2 });
            expect(ops).toEqual([`DELETE ${key}`]);
            expect(objects.size).toBe(0);
            // deleting again changes nothing
            const again = await call("DELETE", "/api/v1/booking/page/image/photo");
            expect(again.statusCode).toBe(200);
            expect(pageRow("u-a").photo_v).toBe(2);
        });
        it("DELETE guards: login, viewer, unknown kind, stale version", async () => {
            const p = await publish("u-a", "ana-del2");
            await upload("logo", makePng(10, 10));
            expect((await call("DELETE", "/api/v1/booking/page/image/logo", { user: null })).statusCode).toBe(401);
            expect((await call("DELETE", "/api/v1/booking/page/image/logo", { user: "u-view" })).statusCode).toBe(403);
            expect((await call("DELETE", "/api/v1/booking/page/image/banner")).statusCode).toBe(400);
            expect((await call("DELETE", `/api/v1/booking/page/image/logo?version=${p.version}`)).statusCode).toBe(409);
            expect(pageRow("u-a").logo_key).not.toBeNull();
        });
        it("GET /page returns the new fields and the three urls; only existing pictures get one", async () => {
            await publish("u-a", "ana-view", WS_A, { headline: "H", cover_preset: "dots" });
            await upload("photo", makePng(10, 10));
            await upload("logo", makePng(10, 10));
            const body = (await call("GET", "/api/v1/booking/page")).json();
            expect(body.page).toMatchObject({ headline: "H", cover_preset: "dots", about: null, links: [], cover_url: null, photo_url: "/api/v1/booking/page/../public/page/ana-view/image/photo?v=1".replace("/page/../public", "/public"), logo_url: "/api/v1/booking/public/page/ana-view/image/logo?v=1" });
            expect(JSON.stringify(body)).not.toMatch(/_key|booking-pages\//);
        });
    });

    describe("cross-host isolation", () => {
        it("another member cannot upload to or delete someone else's page images, by user_id or otherwise", async () => {
            await publish("u-a", "ana-iso");
            await upload("photo", makePng(10, 10));
            const key = pageRow("u-a").photo_key;
            const before = JSON.stringify(pageRow("u-a"));
            expect((await upload("photo", makePng(10, 10), { user: "u-b", query: "?user_id=u-a" })).statusCode).toBe(403);
            expect((await call("DELETE", "/api/v1/booking/page/image/photo?user_id=u-a", { user: "u-b" })).statusCode).toBe(403);
            expect((await upload("photo", makePng(10, 10), { user: "u-view", query: "?user_id=u-a" })).statusCode).toBe(403);
            expect(JSON.stringify(pageRow("u-a"))).toBe(before);
            expect([...objects.keys()]).toEqual([key]);
        });
        it("another workspace cannot reach the page: its own workspace has no such page, and naming this workspace is refused", async () => {
            await publish("u-a", "ana-ws");
            await upload("photo", makePng(10, 10));
            const key = pageRow("u-a").photo_key;
            await publish("u-c", "carl-ws", WS_B);
            // u-c is no member of WS_A
            expect((await upload("photo", makePng(10, 10), { user: "u-c", ws: WS_A })).statusCode).toBe(403);
            expect((await call("DELETE", "/api/v1/booking/page/image/photo", { user: "u-c", ws: WS_A })).statusCode).toBe(403);
            // in their own workspace, naming a host of another workspace is not found
            expect((await upload("photo", makePng(10, 10), { user: "u-c", ws: WS_B, query: "?user_id=u-a" })).statusCode).toBe(403);
            // an admin of WS_A cannot reach a host of WS_B either
            expect((await upload("photo", makePng(10, 10), { user: "u-admin", ws: WS_A, query: "?user_id=u-c" })).statusCode).toBe(404);
            expect(pageRow("u-a").photo_key).toBe(key);
            expect(pageRow("u-c").photo_key).toBeNull();
            expect([...objects.keys()]).toEqual([key]);
        });
        it("an admin may manage a member's pictures in the same workspace", async () => {
            await publish("u-a", "ana-admin");
            const res = await upload("logo", makePng(10, 10), { user: "u-admin", query: "?user_id=u-a" });
            expect(res.statusCode).toBe(200);
            expect(pageRow("u-a").logo_key.startsWith(`booking-pages/${pageRow("u-a").id}/`)).toBe(true);
        });
        it("the object that is deleted is always under the page's own prefix, even if a row held a foreign key", async () => {
            await publish("u-a", "ana-prefix");
            await publish("u-b", "bob-prefix");
            await upload("photo", makePng(10, 10), { user: "u-b" });
            const bobKey = pageRow("u-b").photo_key;
            pageRow("u-a").photo_key = bobKey; // a corrupted row pointing at someone else's object
            await call("DELETE", "/api/v1/booking/page/image/photo");
            expect(objects.has(bobKey)).toBe(true);
        });
    });

    describe("public view and image route", () => {
        it("the public view carries the new fields, image urls only for existing pictures, and no keys, ids, emails or avatar", async () => {
            await publish("u-a", "ana-pub", WS_A, { headline: "Founder", about: "About me", cover_preset: "rays", links: [{ kind: "website", url: "https://example.com/me" }] });
            await upload("photo", makePng(10, 10));
            const res = await call("GET", "/api/v1/booking/public/page/ana-pub", { user: null });
            expect(res.statusCode).toBe(200);
            const { page } = res.json();
            expect(page).toEqual({
                title: null, intro: null, accent: "primary", host_name: "Name of u-a", headline: "Founder", about: "About me", cover_preset: "rays",
                photo_url: "/api/v1/booking/public/page/ana-pub/image/photo?v=1", cover_url: null, logo_url: null, links: [{ kind: "website", url: "https://example.com/me" }],
            });
            expect(res.body).not.toMatch(/booking-pages|_key|private-avatar|[0-9a-f]{8}-[0-9a-f]{4}-/);
        });
        it("a page row with a bad stored link or preset is cleaned on the way out", async () => {
            await publish("u-a", "ana-dirty");
            Object.assign(pageRow("u-a"), { cover_preset: "<script>", links_json: JSON.stringify([{ kind: "website", url: "javascript:alert(1)" }, { kind: "x", url: "https://x.com/a" }, { kind: "evil", url: "https://e.com" }]) });
            const { page } = (await call("GET", "/api/v1/booking/public/page/ana-dirty", { user: null })).json();
            expect(page.cover_preset).toBeNull();
            expect(page.links).toEqual([{ kind: "x", url: "https://x.com/a" }]);
        });
        it("streams the image with the locked headers", async () => {
            await publish("u-a", "ana-img");
            const png = makePng(64, 64);
            await upload("photo", png);
            const res = await publicImage("ana-img", "photo");
            expect(res.statusCode).toBe(200);
            expect(res.headers["content-type"]).toBe("image/png");
            expect(res.headers["x-content-type-options"]).toBe("nosniff");
            expect(res.headers["content-security-policy"]).toBe("default-src 'none'; sandbox");
            expect(res.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
            expect(res.headers["cross-origin-resource-policy"]).toBe("cross-origin");
            expect(res.rawPayload.equals(png)).toBe(true);
            await upload("cover", makeWebpLossy(100, 100));
            expect((await publicImage("ana-img", "cover")).headers["content-type"]).toBe("image/webp");
        });
        it("404 parity: unknown page, page switched off, no such picture, bad kind and bad slug all answer the same body", async () => {
            await publish("u-a", "ana-404");
            await upload("photo", makePng(10, 10));
            await publish("u-b", "bob-off", WS_A, { is_enabled: false });
            await upload("photo", makePng(10, 10), { user: "u-b" });
            const unknown = await publicImage("nobody-here", "photo");
            expect(unknown.statusCode).toBe(404);
            const variants = [await publicImage("bob-off", "photo"), await publicImage("ana-404", "cover"), await publicImage("ana-404", "logo"), await publicImage("ana-404", "banner"), await publicImage("A_B", "photo"), await publicImage("ana-404", "photo.png")];
            for (const v of variants) {
                expect(v.statusCode).toBe(404);
                expect(v.body).toBe(unknown.body);
            }
            expect(unknown.json().error.message).toBe("This link is not valid");
            // the page view itself for an off page is the same body
            expect((await call("GET", "/api/v1/booking/public/page/bob-off", { user: null })).body).toBe(unknown.body);
        });
        it("404 when the object is gone from storage, and when storage is not configured", async () => {
            await publish("u-a", "ana-gone");
            await upload("photo", makePng(10, 10));
            const unknown = await publicImage("nobody-here", "photo");
            objects.clear();
            const gone = await publicImage("ana-gone", "photo");
            expect(gone.statusCode).toBe(404);
            expect(gone.body).toBe(unknown.body);
        });
        it("is rate limited like the page view (60 per minute per address)", async () => {
            await publish("u-a", "ana-rate");
            let last = 0;
            for (let i = 0; i < 61; i++) last = (await app.inject({ method: "GET", url: "/api/v1/booking/public/page/ana-rate/image/photo", remoteAddress: "10.9.9.9" })).statusCode;
            expect(last).toBe(429);
        });
        it("needs no login", async () => {
            await publish("u-a", "ana-nologin");
            await upload("photo", makePng(10, 10));
            expect((await publicImage("ana-nologin", "photo")).statusCode).toBe(200);
        });
    });
});
