/**
 * Real-database checks for the booking page settings and the public page routes (migration 52 on top of 46): tenancy, the public
 * 404 that never varies, no internal ids or host email in public bodies, concurrent booking of one slot from two browsers, abuse
 * controls, the manage token flow, and the calendar window filter of the bookings list.
 *
 * Skipped unless BOOKING_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with migrations applied through 52. It writes rows
 * into workspaces named bp-ws-a and bp-ws-b: never point it at a real database.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const URL_ = process.env.BOOKING_TEST_DATABASE_URL;
const HOUR = 3_600_000;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

describe.skipIf(!URL_)("Booking pages on a real database", () => {
    let execute: any, queryOne: any, closePool: any, S: any, M: any;
    let app: any;
    const WS = "bp-ws-a";
    const WS2 = "bp-ws-b";
    const RUN = randomUUID().slice(0, 6);
    const admin = { workspaceId: WS, userId: "bp-admin", role: "admin" };
    let n = 0;

    // every call comes from its own address, so the per-IP rate limits (tested on their own below) do not interfere
    let ipN = 0;
    const call = (method: string, url: string, user: string | null, body?: any, headers: Record<string, string> = {}, ws = WS, ip = `10.${(ipN >> 16) & 255}.${(ipN >> 8) & 255}.${++ipN & 255}`) =>
        app.inject({ method, url, remoteAddress: ip, headers: { ...(user ? { "x-test-user": user, "x-workspace-id": ws } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers }, payload: body === undefined ? undefined : JSON.stringify(body) });
    const json = (res: any) => JSON.parse(res.body);

    async function newHost(opts: { ws?: string; mt?: any } = {}) {
        n++;
        const ws = opts.ws ?? WS;
        const host = `bp-host-${RUN}-${n}`;
        await execute(`INSERT INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, 'member', 'api')`, [ws, host]);
        await execute(`INSERT IGNORE INTO \`user\` (id, name, email) VALUES (?, ?, ?)`, [host, `Host Number ${n}`, `secret-${host}@example.com`]);
        await S.createSchedule({ ...admin, workspaceId: ws }, {
            user_id: host, name: "Hours", timezone: "Europe/Berlin", min_notice_min: 0, max_days_ahead: 60,
            weekly: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, start_minute: 540, end_minute: 1020 })),
        });
        const mt = await M.createMeetingType({ workspaceId: ws, userId: host, role: "member" }, { name: `Call ${RUN} ${n}`, slug: `call-${RUN}-${n}`, duration_min: 30, slot_step_min: 30, location_kind: "meet", host_user_id: host, ...(opts.mt ?? {}) });
        return { host, mt, ws };
    }
    const publish = async (h: { host: string; mt: any; ws: string }, slug: string, over: any = {}) =>
        call("PUT", "/api/v1/booking/page", h.host, { slug, title: "Book a call", intro: "Pick a time.", accent: "green", meeting_type_ids: [h.mt.id], is_enabled: true, ...over }, {}, h.ws);
    const slotsOf = async (slug: string, key: string, tz = "Asia/Kolkata") => {
        const now = Date.now();
        const res = await call("POST", `/api/v1/booking/public/page/${slug}/slots`, null, { meeting_type: key, from: new Date(now + 2 * HOUR).toISOString(), to: new Date(now + 10 * 24 * HOUR).toISOString(), attendee_timezone: tz });
        assert.equal(res.statusCode, 200, res.body);
        return json(res);
    };
    const bookBody = (slot: any, key: string, over: any = {}) => ({
        meeting_type: key, slot_token: slot.slot_token, starts_at: slot.starts_at, attendee_name: "Vera Visitor", attendee_email: `vera-${randomUUID().slice(0, 6)}@example.com`,
        attendee_timezone: "Asia/Kolkata", idempotency_key: randomUUID(), ...over,
    });

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        process.env.BOOKING_TOKEN_SECRET = "realdb-test-secret-realdb-test-secret";
        ({ execute, queryOne, closePool } = (await import("@plutomis/db")) as any);
        S = await import("../services/booking/schedules.service.js");
        M = await import("../services/booking/meeting-types.service.js");
        for (const [id, owner] of [[WS, "bp-admin"], [WS2, "bp-admin2"]]) await execute(`INSERT IGNORE INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [id, id, owner]);
        for (const [ws, u, role] of [[WS, "bp-admin", "admin"], [WS, "bp-viewer", "viewer"], [WS2, "bp-admin2", "admin"]]) await execute(`INSERT IGNORE INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, ?, 'api')`, [ws, u, role]);
        const Fastify = (await import("fastify")).default;
        const rateLimit = (await import("@fastify/rate-limit")).default;
        const routes = (await import("../routes/booking/index.js")).default;
        const pages = (await import("../routes/booking/pages.js")).default;
        app = Fastify();
        const multipart = (await import("@fastify/multipart")).default;
        await app.register(multipart);
        app.decorate("r2", { accountId: "acct", accessKeyId: "AK", secretAccessKey: "SK", bucketName: "bkt", publicUrl: "" });
        await app.register(rateLimit, { global: false });
        app.decorate("authenticate", async (request: any, reply: any) => {
            const u = request.headers["x-test-user"];
            if (!u) return reply.code(401).send({ success: false, error: { code: "unauthorized", message: "no" } });
            request.auth = { userId: String(u) };
        });
        await app.register(routes);
        await app.register(pages);
        await app.ready();
    });
    afterAll(async () => {
        await app?.close();
        await closePool?.();
    });

    describe("settings", () => {
        it("needs login; a member edits only their own page; viewers cannot write; admin can name a host", async () => {
            const h = await newHost();
            assert.equal((await call("GET", "/api/v1/booking/page", null)).statusCode, 401);
            const empty = await call("GET", "/api/v1/booking/page", h.host);
            assert.equal(empty.statusCode, 200);
            assert.equal(json(empty).page, null);
            assert.match(json(empty).suggested_slug, /^host-number-\d/);
            assert.equal(json(empty).meeting_types.length, 1);
            assert.equal((await publish(h, `pg-${RUN}-a`)).statusCode, 200);
            assert.equal((await call("PUT", "/api/v1/booking/page", "bp-viewer", { slug: `pg-${RUN}-v` })).statusCode, 403);
            assert.equal((await call("GET", `/api/v1/booking/page?user_id=${h.host}`, "bp-viewer")).statusCode, 403);
            const other = await newHost();
            assert.equal((await call("PUT", "/api/v1/booking/page", other.host, { user_id: h.host, title: "mine now" })).statusCode, 403);
            const byAdmin = await call("PUT", "/api/v1/booking/page", "bp-admin", { user_id: h.host, title: "Set by admin" });
            assert.equal(byAdmin.statusCode, 200, byAdmin.body);
            assert.equal(json(byAdmin).page.title, "Set by admin");
            assert.equal(json(byAdmin).page.is_enabled, true, "a partial update keeps the other fields");
        });

        it("slugs: unique across workspaces, reserved and malformed words rejected, check route agrees, stale version is a 409", async () => {
            const a = await newHost();
            const b = await newHost({ ws: WS2 });
            const slug = `shared-${RUN}`;
            assert.equal((await publish(a, slug)).statusCode, 200);
            const taken = await publish(b, slug);
            assert.equal(taken.statusCode, 409);
            assert.equal(json(taken).error.code, "slug_taken");
            assert.equal(json(await call("GET", `/api/v1/booking/page/slug-check?slug=${slug}`, b.host, undefined, {}, WS2)).available, false);
            assert.equal(json(await call("GET", `/api/v1/booking/page/slug-check?slug=${slug}`, a.host)).available, true, "my own slug is available to me");
            assert.equal(json(await call("GET", `/api/v1/booking/page/slug-check?slug=free-${RUN}`, b.host, undefined, {}, WS2)).available, true);
            for (const bad of ["api", "Has Space", "ab", "bkl_abc", "x".repeat(60), "-lead", "trail-"]) {
                const res = await publish(b, bad);
                assert.equal(res.statusCode, 400, `${bad}: ${res.body}`);
                assert.equal(json(res).violations[0].field, "slug");
            }
            const row = json(await call("GET", "/api/v1/booking/page", a.host)).page;
            assert.equal((await call("PUT", "/api/v1/booking/page", a.host, { title: "v1", version: row.version })).statusCode, 200);
            const stale = await call("PUT", "/api/v1/booking/page", a.host, { title: "v2", version: row.version });
            assert.equal(stale.statusCode, 409);
            assert.equal(json(stale).error.code, "stale");
        });

        it("meeting types must be active types of the same host in the same workspace; unknown fields and bad accents are 400", async () => {
            const a = await newHost();
            const b = await newHost();
            const foreign = await newHost({ ws: WS2 });
            for (const id of [b.mt.id, foreign.mt.id, randomUUID()]) {
                const res = await publish(a, `mt-${RUN}-${randomUUID().slice(0, 4)}`, { meeting_type_ids: [id] });
                assert.equal(res.statusCode, 400, res.body);
                assert.equal(json(res).violations[0].field, "meeting_type_ids");
            }
            assert.equal((await publish(a, `acc-${RUN}`, { accent: "#ff0000" })).statusCode, 400);
            assert.equal((await publish(a, `unk-${RUN}`, { color: "red" })).statusCode, 400);
        });
    });

    describe("public page", () => {
        it("serves the page without login: no internal ids, no host email, one 404 for unknown, disabled and malformed slugs", async () => {
            const h = await newHost();
            const slug = `pub-${RUN}-1`;
            await publish(h, slug);
            const res = await call("GET", `/api/v1/booking/public/page/${slug}`, null);
            assert.equal(res.statusCode, 200);
            const body = json(res);
            assert.equal(body.page.host_name, `Host Number ${n}`);
            assert.equal(body.meeting_types.length, 1);
            assert.equal(body.meeting_types[0].key, h.mt.slug);
            assert.ok(!UUID_RE.test(res.body), "no internal id in the page");
            assert.ok(!res.body.includes("secret-"), "no host email");
            assert.ok(!res.body.includes(h.host), "no user id");
            await call("PUT", "/api/v1/booking/page", h.host, { is_enabled: false });
            const bodies = new Set<string>();
            for (const s of [slug, `nope-${RUN}`, "BAD SLUG", "a", "x".repeat(80)]) {
                const r = await call("GET", `/api/v1/booking/public/page/${encodeURIComponent(s)}`, null);
                assert.equal(r.statusCode, 404, s);
                bodies.add(r.body);
            }
            assert.equal(bodies.size, 1, "every bad slug gets the identical body");
            assert.equal((await call("POST", `/api/v1/booking/public/page/${slug}/slots`, null, { meeting_type: h.mt.slug, from: new Date().toISOString(), to: new Date(Date.now() + HOUR).toISOString(), attendee_timezone: "UTC" })).statusCode, 404);
        });

        it("slots only for a public type, in the visitor's zone, with a capped range; unknown type key is the page 404", async () => {
            const h = await newHost();
            const hidden = await M.createMeetingType({ workspaceId: WS, userId: h.host, role: "member" }, { name: "Hidden", slug: `hidden-${RUN}-${n}`, duration_min: 15, location_kind: "meet", host_user_id: h.host });
            const slug = `pub-${RUN}-2`;
            await publish(h, slug);
            const s = await slotsOf(slug, h.mt.slug, "Asia/Kolkata");
            assert.equal(s.mode, "slots");
            assert.ok(s.slots.length > 0);
            assert.equal(s.slots[0].local.zone, "Asia/Kolkata");
            assert.ok(!UUID_RE.test(JSON.stringify(s)));
            const now = Date.now();
            const hiddenRes = await call("POST", `/api/v1/booking/public/page/${slug}/slots`, null, { meeting_type: hidden.slug, from: new Date(now).toISOString(), to: new Date(now + 2 * 24 * HOUR).toISOString(), attendee_timezone: "UTC" });
            assert.equal(hiddenRes.statusCode, 404);
            const wide = await call("POST", `/api/v1/booking/public/page/${slug}/slots`, null, { meeting_type: h.mt.slug, from: new Date(now).toISOString(), to: new Date(now + 60 * 24 * HOUR).toISOString(), attendee_timezone: "UTC" });
            assert.equal(wide.statusCode, 400);
            const badTz = await call("POST", `/api/v1/booking/public/page/${slug}/slots`, null, { meeting_type: h.mt.slug, from: new Date(now).toISOString(), to: new Date(now + 24 * HOUR).toISOString(), attendee_timezone: "Etc/GMT+5" });
            assert.equal(badTz.statusCode, 400);
            const extra = await call("POST", `/api/v1/booking/public/page/${slug}/slots`, null, { meeting_type: h.mt.slug, from: new Date(now).toISOString(), to: new Date(now + 24 * HOUR).toISOString(), attendee_timezone: "UTC", workspace_id: WS2 });
            assert.equal(extra.statusCode, 400, "unknown fields are rejected");
        });

        it("books a slot, answers a retry with the same booking, and refuses a time that was not offered", async () => {
            const h = await newHost();
            const slug = `pub-${RUN}-3`;
            await publish(h, slug, { confirmation_message: "See you soon." });
            const s = await slotsOf(slug, h.mt.slug);
            const body = bookBody(s.slots[0], h.mt.slug);
            const first = await call("POST", `/api/v1/booking/public/page/${slug}/book`, null, body);
            assert.equal(first.statusCode, 201, first.body);
            const b1 = json(first).booking;
            assert.equal(b1.confirmation_message, "See you soon.");
            assert.equal(b1.status, "confirmed");
            assert.equal(b1.host, `Host Number ${n}`);
            assert.ok(!UUID_RE.test(first.body), "no internal id in the confirmation");
            assert.equal(b1.manage_token.length, 67);
            assert.ok(!b1.ics_path.includes(h.host));
            const again = await call("POST", `/api/v1/booking/public/page/${slug}/book`, null, body);
            assert.equal(again.statusCode, 200);
            assert.equal(json(again).booking.manage_token === undefined, false);
            const count = await queryOne(`SELECT COUNT(*) AS n FROM bookings WHERE workspace_id = ? AND host_user_id = ?`, [WS, h.host]);
            assert.equal(Number(count.n), 1);
            const row = await queryOne(`SELECT source, attendee_email_confirmed, lead_id FROM bookings WHERE workspace_id = ? AND host_user_id = ?`, [WS, h.host]);
            assert.equal(row.source, "booking_page");
            assert.equal(Number(row.attendee_email_confirmed), 1);
            assert.equal(row.lead_id, null);
            const forged = await call("POST", `/api/v1/booking/public/page/${slug}/book`, null, bookBody({ ...s.slots[1], starts_at: s.slots[2].starts_at }, h.mt.slug));
            assert.equal(forged.statusCode, 409);
            assert.equal(json(forged).error.code, "slot_not_offered");
            const noEmail = await call("POST", `/api/v1/booking/public/page/${slug}/book`, null, { ...bookBody(s.slots[3], h.mt.slug), attendee_email: "not an email" });
            assert.equal(noEmail.statusCode, 400);
            assert.equal(json(noEmail).violations[0].field, "attendee_email");
        });

        it("two browsers booking the same slot at once: exactly one wins, the other gets a clear 409 and fresh slots show it gone", async () => {
            const h = await newHost();
            const slug = `pub-${RUN}-4`;
            await publish(h, slug);
            const s = await slotsOf(slug, h.mt.slug);
            const slot = s.slots[0];
            const results = await Promise.all(Array.from({ length: 6 }, (_, i) => call("POST", `/api/v1/booking/public/page/${slug}/book`, null, bookBody(slot, h.mt.slug, { attendee_name: `Visitor ${i}` }))));
            const codes = results.map((r: any) => r.statusCode).sort();
            assert.equal(codes.filter((c: number) => c === 201).length, 1, JSON.stringify(codes));
            assert.equal(codes.filter((c: number) => c === 409).length, 5, JSON.stringify(codes));
            const loser = results.find((r: any) => r.statusCode === 409);
            assert.match(json(loser).error.message, /taken|offered|available/i);
            const fresh = await slotsOf(slug, h.mt.slug);
            assert.ok(!fresh.slots.some((x: any) => x.starts_at === slot.starts_at), "the booked time is gone from the fresh list");
            const count = await queryOne(`SELECT COUNT(*) AS n FROM bookings WHERE workspace_id = ? AND host_user_id = ? AND status IN ('pending','confirmed')`, [WS, h.host]);
            assert.equal(Number(count.n), 1);
        });

        it("abuse controls: honeypot books nothing, the daily cap per email stops the sixth booking", async () => {
            const h = await newHost();
            const slug = `pub-${RUN}-5`;
            await publish(h, slug);
            const s = await slotsOf(slug, h.mt.slug);
            const bot = await call("POST", `/api/v1/booking/public/page/${slug}/book`, null, bookBody(s.slots[0], h.mt.slug, { website: "http://spam.example" }));
            assert.equal(bot.statusCode, 400);
            assert.equal(Number((await queryOne(`SELECT COUNT(*) AS n FROM bookings WHERE workspace_id = ? AND host_user_id = ?`, [WS, h.host])).n), 0);
            const email = `same-${RUN}@example.com`;
            for (let i = 0; i < 5; i++) {
                const r = await call("POST", `/api/v1/booking/public/page/${slug}/book`, null, bookBody(s.slots[i * 2], h.mt.slug, { attendee_email: email }));
                assert.equal(r.statusCode, 201, r.body);
            }
            const sixth = await call("POST", `/api/v1/booking/public/page/${slug}/book`, null, bookBody(s.slots[12], h.mt.slug, { attendee_email: email }));
            assert.equal(sixth.statusCode, 429);
            assert.equal(json(sixth).error.code, "too_many_bookings");
        });
    });

    describe("profile and pictures (migration 96)", () => {
        const objects = new Map<string, Buffer>();
        const realFetch = globalThis.fetch;
        const png = (() => {
            // a minimal valid 8 x 8 PNG built from chunks (CRC from node:zlib)
            const chunk = (type: string, data: Buffer) => {
                const head = Buffer.alloc(8);
                head.writeUInt32BE(data.length, 0);
                head.write(type, 4, "latin1");
                const crc = Buffer.alloc(4);
                crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
                return Buffer.concat([head, data, crc]);
            };
            const ihdr = Buffer.alloc(13);
            ihdr.writeUInt32BE(8, 0);
            ihdr.writeUInt32BE(8, 4);
            ihdr[8] = 8;
            ihdr[9] = 2;
            return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.alloc(25))), chunk("IEND", Buffer.alloc(0))]);
        })();
        const B = "----rdbboundary";
        const upload = (user: string, kind: string, bytes: Buffer, ws = WS, qs = "") =>
            app.inject({ method: "POST", url: `/api/v1/booking/page/image/${kind}${qs}`, remoteAddress: `10.7.${(ipN >> 8) & 255}.${++ipN & 255}`, headers: { "x-test-user": user, "x-workspace-id": ws, "content-type": `multipart/form-data; boundary=${B}` }, payload: Buffer.concat([Buffer.from(`--${B}\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n`), bytes, Buffer.from(`\r\n--${B}--\r\n`)]) });

        beforeAll(() => {
            globalThis.fetch = (async (url: any, init: any) => {
                if (!String(url).includes("r2.cloudflarestorage.com")) return realFetch(url, init);
                const key = decodeURIComponent(new URL(String(url)).pathname.replace(/^\/bkt\//, ""));
                if (init.method === "PUT") { objects.set(key, Buffer.from(init.body)); return new Response("", { status: 200 }); }
                if (init.method === "DELETE") { objects.delete(key); return new Response(null, { status: 204 }); }
                return objects.has(key) ? new Response(new Uint8Array(objects.get(key)!), { status: 200 }) : new Response("", { status: 404 });
            }) as any;
        });
        afterAll(() => { globalThis.fetch = realFetch; });

        it("text fields and pictures round trip on the real table; versions bump; old objects go; other hosts and workspaces are refused", async () => {
            const h = await newHost();
            const other = await newHost();
            const slug = `pic-${RUN}-a`;
            const created = await publish(h, slug, { headline: "Founder", about: "About", cover_preset: "grid", links: [{ kind: "x", url: "https://x.com/me" }] });
            assert.equal(created.statusCode, 200, created.body);
            assert.equal(json(created).page.headline, "Founder");
            assert.deepEqual(json(created).page.links, [{ kind: "x", url: "https://x.com/me" }]);
            const up = await upload(h.host, "photo", png, h.ws);
            assert.equal(up.statusCode, 200, up.body);
            const row = await queryOne(`SELECT photo_key, photo_v, version FROM booking_pages WHERE slug = ?`, [slug]);
            assert.match(row.photo_key, /^booking-pages\/[0-9a-f-]{36}\/photo-1-[0-9a-f]{12}\.png$/);
            assert.equal(Number(row.photo_v), 1);
            assert.equal(Number(row.version), json(up).page.version);
            const img = await call("GET", `/api/v1/booking/public/page/${slug}/image/photo`, null);
            assert.equal(img.statusCode, 200);
            assert.equal(img.headers["x-content-type-options"], "nosniff");
            assert.equal((await call("GET", `/api/v1/booking/public/page/${slug}/image/logo`, null)).statusCode, 404);
            const first = row.photo_key;
            assert.equal((await upload(h.host, "photo", png, h.ws)).statusCode, 200);
            assert.equal(objects.has(first), false, "the previous object is deleted");
            assert.equal(objects.size, 1);
            // isolation
            assert.equal((await upload(other.host, "photo", png, h.ws, `?user_id=${h.host}`)).statusCode, 403);
            assert.equal((await upload("bp-admin2", "photo", png, WS2)).statusCode, 409, "an admin of another workspace has no page here");
            assert.equal((await upload("bp-admin2", "photo", png, WS)).statusCode, 403);
            assert.equal((await upload("bp-viewer", "photo", png, WS, `?user_id=${h.host}`)).statusCode, 403);
            // delete
            const del = await call("DELETE", "/api/v1/booking/page/image/photo", h.host, undefined, {}, h.ws);
            assert.equal(del.statusCode, 200, del.body);
            assert.equal(objects.size, 0);
            assert.equal((await call("GET", `/api/v1/booking/public/page/${slug}/image/photo`, null)).statusCode, 404);
            const gone = await queryOne(`SELECT photo_key, photo_v FROM booking_pages WHERE slug = ?`, [slug]);
            assert.equal(gone.photo_key, null);
            assert.equal(Number(gone.photo_v), 3);
        });
    });

    describe("rate limits", () => {
        it("the booking route allows 8 requests a minute per address and then answers 429", async () => {
            const h = await newHost();
            const slug = `pub-${RUN}-rl`;
            await publish(h, slug);
            const codes: number[] = [];
            for (let i = 0; i < 10; i++) codes.push((await call("POST", `/api/v1/booking/public/page/${slug}/book`, null, { meeting_type: h.mt.slug }, {}, WS, "203.0.113.9")).statusCode);
            assert.deepEqual(codes.slice(0, 8).every((c) => c === 400), true, JSON.stringify(codes));
            assert.deepEqual(codes.slice(8), [429, 429]);
        });
    });

    describe("manage token", () => {
        it("the visitor can read, move and cancel their meeting; every bad token is the same 404", async () => {
            const h = await newHost();
            const slug = `pub-${RUN}-6`;
            await publish(h, slug);
            const s = await slotsOf(slug, h.mt.slug);
            const booked = json(await call("POST", `/api/v1/booking/public/page/${slug}/book`, null, bookBody(s.slots[0], h.mt.slug))).booking;
            const token = booked.manage_token;
            const view = await call("GET", `/api/v1/booking/public/manage/${token}`, null);
            assert.equal(view.statusCode, 200);
            assert.equal(json(view).booking.can_cancel, true);
            assert.equal(json(view).booking.can_reschedule, true);
            assert.ok(!UUID_RE.test(view.body));
            const ics = await call("GET", `/api/v1/booking/public/manage/${token}/ics`, null);
            assert.equal(ics.statusCode, 200);
            assert.ok(ics.body.startsWith("BEGIN:VCALENDAR"));

            const now = Date.now();
            const ms = await call("POST", `/api/v1/booking/public/manage/${token}/slots`, null, { from: new Date(now + HOUR).toISOString(), to: new Date(now + 8 * 24 * HOUR).toISOString(), attendee_timezone: "Asia/Kolkata" });
            assert.equal(ms.statusCode, 200, ms.body);
            const mslots = json(ms).slots;
            assert.ok(mslots.some((x: any) => x.starts_at === s.slots[0].starts_at), "its own time is offered again, it does not block itself");
            const target = mslots.find((x: any) => x.starts_at !== s.slots[0].starts_at);
            const moved = await call("POST", `/api/v1/booking/public/manage/${token}/reschedule`, null, { starts_at: target.starts_at, slot_token: target.slot_token });
            assert.equal(moved.statusCode, 200, moved.body);
            assert.equal(json(moved).booking.starts_at, target.starts_at);
            assert.equal(json(moved).booking.reschedules_left, 1);
            const forged = await call("POST", `/api/v1/booking/public/manage/${token}/reschedule`, null, { starts_at: mslots[5].starts_at, slot_token: target.slot_token });
            assert.equal(forged.statusCode, 409);
            const cancelled = await call("POST", `/api/v1/booking/public/manage/${token}/cancel`, null, { reason: "Cannot make it" });
            assert.equal(cancelled.statusCode, 200, cancelled.body);
            assert.equal(json(cancelled).booking.status, "cancelled");
            assert.equal(json(cancelled).booking.can_cancel, false);
            const row = await queryOne(`SELECT status, cancelled_by FROM bookings WHERE workspace_id = ? AND host_user_id = ?`, [WS, h.host]);
            assert.equal(row.status, "cancelled");
            assert.equal(row.cancelled_by, "attendee");
            const again = await call("POST", `/api/v1/booking/public/manage/${token}/cancel`, null, {});
            assert.equal(again.statusCode, 200, "cancelling twice is harmless");
            assert.equal(json(again).booking.status, "cancelled");
            const afterCancel = await call("POST", `/api/v1/booking/public/manage/${token}/reschedule`, null, { starts_at: target.starts_at, slot_token: target.slot_token });
            assert.equal(afterCancel.statusCode, 409, "a cancelled meeting cannot be moved");

            const tampered = token.slice(0, -2) + (token.endsWith("AA") ? "BB" : "AA");
            const bad = new Set<string>();
            for (const t of [tampered, "x".repeat(67), "short", token + "A", randomUUID()]) {
                const r = await call("GET", `/api/v1/booking/public/manage/${t}`, null);
                assert.equal(r.statusCode, 404, t);
                bad.add(r.body);
            }
            assert.equal(bad.size, 1);
        });
    });

    describe("calendar window filter", () => {
        it("lists the bookings that overlap [from, to), oldest first, any status, workspace scoped", async () => {
            const h = await newHost();
            const slug = `pub-${RUN}-7`;
            await publish(h, slug);
            const s = await slotsOf(slug, h.mt.slug);
            const picked = [s.slots[0], s.slots[3], s.slots[6]];
            for (const slot of picked) assert.equal((await call("POST", `/api/v1/booking/public/page/${slug}/book`, null, bookBody(slot, h.mt.slug))).statusCode, 201);
            const from = new Date(Date.parse(picked[0].starts_at) - HOUR).toISOString();
            const to = new Date(Date.parse(picked[1].ends_at) + HOUR).toISOString();
            const res = await call("GET", `/api/v1/booking/bookings?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&host_user_id=${h.host}`, h.host);
            assert.equal(res.statusCode, 200, res.body);
            const list = json(res).bookings;
            assert.deepEqual(list.map((b: any) => b.starts_at), [picked[0].starts_at, picked[1].starts_at]);
            const byType = await call("GET", `/api/v1/booking/bookings?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&meeting_type_id=${h.mt.id}`, h.host);
            assert.equal(json(byType).bookings.length, 2);
            const other = await call("GET", `/api/v1/booking/bookings?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&host_user_id=${h.host}`, "bp-admin2", undefined, {}, WS2);
            assert.equal(json(other).bookings.length, 0, "another workspace sees nothing");
            assert.equal((await call("GET", `/api/v1/booking/bookings?from=${encodeURIComponent(from)}`, h.host)).statusCode, 400, "from needs to");
            assert.equal((await call("GET", `/api/v1/booking/bookings?from=${encodeURIComponent(to)}&to=${encodeURIComponent(from)}`, h.host)).statusCode, 400);
        });
    });
});
