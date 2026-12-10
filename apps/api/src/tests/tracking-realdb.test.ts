/**
 * Real-database checks for first-party tracking (migration 222 on top of 35 and 39): the schema works, a hit then a form submit creates one
 * CRM person per email, links the visitor, copies first and last touch, writes the three activity events once, reports leads by source,
 * and tenants stay apart; and the fail-safe new-people allowances (a flood is hidden for review, never a lost lead).
 *
 * Skipped unless TRACKING_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with migrations applied through 222. It writes rows into
 * workspaces named trk-ws-a and trk-ws-b: never point it at a real database.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const URL_ = process.env.TRACKING_TEST_DATABASE_URL;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

describe.skipIf(!URL_)("Tracking on a real database", () => {
    let db: any, S: any, app: any;
    const WS = "trk-ws-a", WS2 = "trk-ws-b";
    const RUN = randomUUID().slice(0, 8);
    const ctx = (ws: string) => ({ workspaceId: ws, userId: "trk-admin", role: "admin" });
    const id24 = () => randomUUID().replace(/-/g, "").slice(0, 24);
    let siteA: any, siteB: any;
    let ip = 0;

    const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
        app.inject({ method: "POST", url: path, remoteAddress: `10.9.${(ip >> 8) & 255}.${++ip & 255}`, headers: { "content-type": "text/plain", origin: "https://shop.test", "user-agent": UA, ...headers }, payload: JSON.stringify(body) });
    const postFrom = (ipAddr: string, path: string, body: unknown) =>
        app.inject({ method: "POST", url: path, remoteAddress: ipAddr, headers: { "content-type": "text/plain", origin: "https://shop.test", "user-agent": UA }, payload: JSON.stringify(body) });
    const get = (url: string, ws = WS, user = "trk-admin") => app.inject({ method: "GET", url, headers: { "x-test-user": user, "x-workspace-id": ws } });
    const events = (ws: string, personId: string) => db.query(`SELECT action, source, source_ref, actor_type FROM activity_events WHERE workspace_id = ? AND entity_id = ? ORDER BY action`, [ws, personId]);

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        process.env.TRACKING_INGEST_ENABLED = "true";
        process.env.TRACKING_MAX_NEW_PEOPLE_PER_IP_PER_DAY = "100000"; // every test request comes from one /24; the per-IP test lowers it itself
        db = await import("@plutomis/db");
        S = await import("../services/tracking/sites.service.js");
        for (const ws of [WS, WS2]) {
            await db.execute(`INSERT IGNORE INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [ws, ws, "trk-admin"]);
            await db.execute(`INSERT IGNORE INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, 'admin', 'api')`, [ws, "trk-admin"]);
        }
        await db.execute(`INSERT IGNORE INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, 'member', 'api')`, [WS, "trk-member"]);
        siteA = await S.createSite(ctx(WS), { name: `Shop ${RUN}`, allowed_domains: ["shop.test"] });
        siteB = await S.createSite(ctx(WS2), { name: `Shop B ${RUN}`, allowed_domains: ["shop.test"] });
        const Fastify = (await import("fastify")).default;
        const rateLimit = (await import("@fastify/rate-limit")).default;
        app = Fastify();
        await app.register(rateLimit, { global: false });
        app.decorate("authenticate", async (request: any, reply: any) => {
            const u = request.headers["x-test-user"];
            if (!u) return reply.code(401).send({ success: false });
            request.auth = { userId: String(u) };
        });
        await app.register((await import("../routes/tracking/index.js")).default);
        await app.ready();
    }, 60_000);
    afterAll(async () => {
        for (const s of [siteA, siteB]) if (s) await S.deleteSite(ctx(s.workspace_id), s.id).catch(() => undefined);
        await app?.close();
        await db?.closePool?.();
    });

    it("hit, then a form submit: one person, linked visitor, first and last touch, three events, written once", async () => {
        const vid = id24(), sid = id24();
        const email = `lee-${RUN}@acme.test`;
        const k = siteA.public_key;
        expect((await post(`/api/v1/t/${k}/hit`, { vid, sid, url: "https://shop.test/lp?utm_source=LinkedIn&utm_medium=paid&utm_campaign=spring&secret=1", ref: "https://www.google.com/", title: "LP" })).statusCode).toBe(204);
        expect((await post(`/api/v1/t/${k}/hit`, { vid, sid, url: "https://shop.test/pricing", ref: "https://shop.test/lp" })).statusCode).toBe(204);
        const form = { type: "form", vid, sid, email: email.toUpperCase(), traits: { name: "Lee Park", company: "Acme" }, url: "https://shop.test/contact", eid: `evt${id24()}`, form: { id: "c", action: "/thanks" } };
        expect((await post(`/api/v1/t/${k}/identify`, form)).statusCode).toBe(204);
        expect((await post(`/api/v1/t/${k}/identify`, form)).statusCode).toBe(204); // a retry

        const people = await db.query(`SELECT id, full_name, first_name, last_name, company_name, primary_email, source FROM people WHERE workspace_id = ? AND primary_email = ?`, [WS, email]);
        expect(people).toHaveLength(1);
        expect(people[0]).toMatchObject({ full_name: "Lee Park", first_name: "Lee", last_name: "Park", company_name: "Acme", source: "tracking" });
        const personId = people[0].id;
        expect(await db.query(`SELECT kind, value_norm FROM person_identifiers WHERE workspace_id = ? AND person_id = ?`, [WS, personId])).toEqual([{ kind: "email", value_norm: email }]);

        const [visitor] = await db.query(`SELECT person_id, identified_at FROM tracking_visitors WHERE workspace_id = ? AND anon_id = ?`, [WS, vid]);
        expect(visitor.person_id).toBe(personId);
        const [sessions] = [await db.query(`SELECT page_count, landing_url, utm_source, utm_campaign, ip_trunc, device FROM tracking_sessions WHERE workspace_id = ? AND client_sid = ?`, [WS, sid])];
        expect(sessions).toHaveLength(1);
        expect(sessions[0]).toMatchObject({ page_count: 2, utm_source: "linkedin", utm_campaign: "spring", device: "desktop" });
        expect(sessions[0].landing_url).not.toContain("secret");
        expect(sessions[0].ip_trunc).toMatch(/^10\.9\.\d+\.0$/);
        const hits = await db.query(`SELECT url FROM tracking_hits WHERE workspace_id = ? AND visitor_id = (SELECT id FROM tracking_visitors WHERE workspace_id = ? AND anon_id = ?)`, [WS, WS, vid]);
        expect(hits).toHaveLength(2);

        const [attr] = await db.query(`SELECT * FROM person_attribution WHERE workspace_id = ? AND person_id = ?`, [WS, personId]);
        expect(attr).toMatchObject({ identified_via: "form", first_source: "linkedin", first_medium: "paid", first_campaign: "spring", last_source: "linkedin", site_id: siteA.id });

        const ev = await events(WS, personId);
        expect(ev.map((e: any) => e.action)).toEqual(["form.submitted", "page.viewed", "visitor.identified"]);
        expect(ev.every((e: any) => e.source === "tracking" && e.actor_type === "contact")).toBe(true);
    });

    it("the same email from a second browser is the same person; first touch stays the earliest, last touch moves on a campaign link", async () => {
        const email = `kim-${RUN}@acme.test`;
        const k = siteA.public_key;
        const v1 = id24(), v2 = id24();
        await post(`/api/v1/t/${k}/hit`, { vid: v1, sid: id24(), url: "https://shop.test/?utm_source=google&utm_medium=cpc&utm_campaign=brand" });
        await post(`/api/v1/t/${k}/identify`, { type: "identify", vid: v1, sid: id24(), email, url: "https://shop.test/" });
        await new Promise((r) => setTimeout(r, 15));
        const sid2 = id24();
        await post(`/api/v1/t/${k}/hit`, { vid: v2, sid: sid2, url: "https://shop.test/?utm_source=newsletter&utm_medium=email&utm_campaign=june" });
        await post(`/api/v1/t/${k}/identify`, { type: "identify", vid: v2, sid: sid2, email: ` ${email} `, url: "https://shop.test/" });
        const people = await db.query(`SELECT id FROM people WHERE workspace_id = ? AND primary_email = ?`, [WS, email]);
        expect(people).toHaveLength(1);
        const [attr] = await db.query(`SELECT * FROM person_attribution WHERE workspace_id = ? AND person_id = ?`, [WS, people[0].id]);
        expect(attr).toMatchObject({ first_source: "google", first_campaign: "brand", last_source: "newsletter", last_campaign: "june", identified_via: "identify" });

        const res = await get(`/api/v1/tracking/people/${people[0].id}/attribution`);
        expect(res.statusCode).toBe(200);
        const data = JSON.parse(res.body).data;
        expect(data.first_touch.source).toBe("google");
        expect(data.last_touch.source).toBe("newsletter");
        expect(data.visitors).toHaveLength(2);
        expect(data.sessions.length).toBeGreaterThanOrEqual(3);
        expect(data.pages.length).toBeGreaterThanOrEqual(2);
        expect((await get(`/api/v1/tracking/people/${people[0].id}/attribution`, WS2)).statusCode).toBe(404);
    });

    it("reports leads by source, medium and campaign for the workspace only", async () => {
        const email = `zed-${RUN}@acme.test`;
        const vid = id24(), sid = id24();
        await post(`/api/v1/t/${siteB.public_key}/hit`, { vid, sid, url: `https://shop.test/?utm_source=only-b-${RUN}&utm_medium=x&utm_campaign=y` });
        await post(`/api/v1/t/${siteB.public_key}/identify`, { type: "form", vid, sid, email, url: "https://shop.test/" });
        const today = new Date().toISOString().slice(0, 10);
        const a = JSON.parse((await get(`/api/v1/tracking/reports/leads?from=${today}&to=${today}`)).body).data;
        expect(a.total_leads).toBeGreaterThanOrEqual(2);
        expect(a.rows.some((r: any) => r.source === "linkedin" && r.medium === "paid" && r.campaign === "spring" && r.via_form >= 1)).toBe(true);
        expect(a.rows.some((r: any) => r.source === `only-b-${RUN}`)).toBe(false);
        const b = JSON.parse((await get(`/api/v1/tracking/reports/leads?from=${today}&to=${today}&group_by=source`, WS2)).body).data;
        expect(b.rows).toContainEqual({ source: `only-b-${RUN}`, leads: 1, via_form: 1, via_identify: 0 });
        const last = JSON.parse((await get(`/api/v1/tracking/reports/leads?from=${today}&to=${today}&model=last&group_by=source,medium`)).body).data;
        expect(last.rows.some((r: any) => r.source === "newsletter" && r.medium === "email")).toBe(true);
        const none = JSON.parse((await get(`/api/v1/tracking/reports/leads?from=2001-01-01&to=2001-01-31`)).body).data;
        expect(none).toMatchObject({ total_leads: 0, rows: [] });
    });

    it("the same email in another workspace is a different person", async () => {
        const email = `lee-${RUN}@acme.test`;
        const vid = id24(), sid = id24();
        await post(`/api/v1/t/${siteB.public_key}/hit`, { vid, sid, url: "https://shop.test/" });
        await post(`/api/v1/t/${siteB.public_key}/identify`, { type: "identify", vid, sid, email, url: "https://shop.test/" });
        const a = await db.query(`SELECT id FROM people WHERE workspace_id = ? AND primary_email = ?`, [WS, email]);
        const b = await db.query(`SELECT id FROM people WHERE workspace_id = ? AND primary_email = ?`, [WS2, email]);
        expect(a).toHaveLength(1);
        expect(b).toHaveLength(1);
        expect(a[0].id).not.toBe(b[0].id);
    });

    it("an identify for a visitor the site has not seen (or saw a moment ago) creates the visitor and the person on the fly: nothing is lost", async () => {
        const k = siteA.public_key;
        const email = `fresh-${RUN}@acme.test`, email2 = `fresh2-${RUN}@acme.test`;
        const vid = id24();
        expect((await post(`/api/v1/t/${k}/identify`, { type: "form", vid, sid: id24(), email, url: "https://shop.test/contact?utm_source=direct-form", eid: `evt${id24()}` })).statusCode).toBe(204);
        const [p] = await db.query(`SELECT id, hidden FROM people WHERE workspace_id = ? AND primary_email = ?`, [WS, email]);
        expect(p).toBeTruthy();
        expect(Number(p.hidden)).toBe(0);
        const [visitor] = await db.query(`SELECT person_id FROM tracking_visitors WHERE workspace_id = ? AND anon_id = ?`, [WS, vid]);
        expect(visitor.person_id).toBe(p.id);
        // a hit, then an identify within the same second (the navigation-right-after-submit case)
        const vid2 = id24();
        await post(`/api/v1/t/${k}/hit`, { vid: vid2, sid: id24(), url: "https://shop.test/" });
        await post(`/api/v1/t/${k}/identify`, { type: "form", vid: vid2, sid: id24(), email: email2, url: "https://shop.test/" });
        expect(await db.query(`SELECT 1 FROM people WHERE workspace_id = ? AND primary_email = ?`, [WS, email2])).toHaveLength(1);
        expect((await events(WS, p.id)).map((e: any) => e.action)).toContain("form.submitted");
    });

    it("a forger fills the site's allowance, then a genuine new-email form is hidden for review, not lost; an existing email is still matched", async () => {
        const site = await S.createSite(ctx(WS), { name: `Cap ${RUN}`, allowed_domains: ["shop.test"] });
        const prev = process.env.TRACKING_MAX_NEW_PEOPLE_PER_DAY;
        process.env.TRACKING_MAX_NEW_PEOPLE_PER_DAY = "2";
        try {
            const send = (email: string, vid = id24(), via = "form") =>
                post(`/api/v1/t/${site.public_key}/identify`, { type: via, vid, sid: id24(), email, url: "https://shop.test/?utm_source=spill", eid: `evt${id24()}` });
            const forged = [1, 2].map((n) => `forged${n}-${RUN}@acme.test`);
            for (const e of forged) expect((await send(e)).statusCode).toBe(204);
            const genuine = `genuine-${RUN}@acme.test`;
            expect((await send(genuine)).statusCode).toBe(204); // third NEW person at an allowance of two
            const people = await db.query(`SELECT id, primary_email, hidden FROM people WHERE workspace_id = ? AND primary_email IN (?, ?, ?)`, [WS, ...forged, genuine]);
            expect(people).toHaveLength(3); // nothing lost
            const byEmail = Object.fromEntries(people.map((x: any) => [x.primary_email, x]));
            expect(forged.map((e) => Number(byEmail[e].hidden))).toEqual([0, 0]);
            expect(Number(byEmail[genuine].hidden)).toBe(1); // the CRM's own hidden flag
            const attr = await db.query(`SELECT person_id, created_person, spilled FROM person_attribution WHERE workspace_id = ? AND site_id = ? ORDER BY spilled, identified_at`, [WS, site.id]);
            expect(attr.map((r: any) => [Number(r.created_person), Number(r.spilled)])).toEqual([[1, 0], [1, 0], [1, 1]]);
            // the whole story is still on the timeline for the admin who reviews it
            const ev = await events(WS, byEmail[genuine].id);
            expect(ev.map((e: any) => e.action)).toEqual(["form.submitted", "page.viewed", "visitor.identified"]);
            const [vi] = await db.query(`SELECT payload_json FROM activity_events WHERE workspace_id = ? AND entity_id = ? AND action = 'visitor.identified'`, [WS, byEmail[genuine].id]);
            expect(JSON.stringify(vi.payload_json)).toContain("site_cap");
            // the review surfaces: sites list counts, the attribution read flag, and the admin-only list of hidden spilled people
            const listed = JSON.parse((await get(`/api/v1/tracking/sites`)).body).data.find((x: any) => x.id === site.id);
            expect(listed).toMatchObject({ spilled_today: 1, spilled_hidden_total: 1 });
            expect(JSON.parse((await get(`/api/v1/tracking/people/${byEmail[genuine].id}/attribution`)).body).data.spilled).toBe(true);
            expect(JSON.parse((await get(`/api/v1/tracking/people/${byEmail[forged[0]!].id}/attribution`)).body).data.spilled).toBe(false);
            const spilledList = JSON.parse((await get(`/api/v1/tracking/spilled?site_id=${site.id}`)).body).data.people;
            expect(spilledList).toEqual([expect.objectContaining({ id: byEmail[genuine].id, email: genuine, site: { id: site.id, name: `Cap ${RUN}` } })]);
            expect((await get(`/api/v1/tracking/spilled?site_id=${site.id}`, WS, "trk-member")).statusCode).toBe(403);
            expect(JSON.parse((await get(`/api/v1/tracking/spilled?site_id=${site.id}`, WS2)).body).data.people).toEqual([]); // another workspace sees nothing
            // a member never sees the hidden person (the CRM's hidden rule), the admin does
            expect((await get(`/api/v1/tracking/people/${byEmail[genuine].id}/attribution`, WS, "trk-member")).statusCode).toBe(404);
            // the owners and admins were told once that spilling started
            const notes = await db.query(`SELECT user_id, type FROM notifications WHERE workspace_id = ? AND type = 'tracking_spill' AND title LIKE ?`, [WS, `%Cap ${RUN}%`]);
            expect(notes).toContainEqual({ user_id: "trk-admin", type: "tracking_spill" });
            expect(notes.filter((n: any) => n.user_id === "trk-admin")).toHaveLength(1);
            // a later form from an existing email is matched, never created again, never hidden
            expect((await send(forged[0]!)).statusCode).toBe(204);
            expect(await db.query(`SELECT 1 FROM people WHERE workspace_id = ? AND primary_email = ?`, [WS, forged[0]])).toHaveLength(1);
            expect(Number((await db.query(`SELECT hidden FROM people WHERE workspace_id = ? AND primary_email = ?`, [WS, forged[0]]))[0].hidden)).toBe(0);
            // the leads report leaves the spilled-and-still-hidden person out, and counts it once an admin releases it (the CRM's hidden toggle)
            const today = new Date().toISOString().slice(0, 10);
            const report = async () => JSON.parse((await get(`/api/v1/tracking/reports/leads?from=${today}&to=${today}&group_by=source`)).body).data.rows.find((r: any) => r.source === "spill")?.leads ?? 0;
            expect(await report()).toBeGreaterThanOrEqual(2);
            const before = await report();
            await db.execute(`UPDATE people SET hidden = 0 WHERE id = ? AND workspace_id = ?`, [byEmail[genuine].id, WS]);
            expect(await report()).toBe(before + 1);
        } finally {
            if (prev === undefined) delete process.env.TRACKING_MAX_NEW_PEOPLE_PER_DAY; else process.env.TRACKING_MAX_NEW_PEOPLE_PER_DAY = prev;
            await S.deleteSite(ctx(WS), site.id);
        }
    });

    it("resolvePerson creates a NEW person hidden in the same INSERT when asked, and leaves an existing person alone", async () => {
        const { resolvePerson } = await import("../services/crm/identity.service.js");
        const id = [{ kind: "email" as const, value_norm: `atomic-${RUN}@acme.test` }];
        const made = await resolvePerson(WS, id, { profile: { full_name: "A", primary_email: id[0]!.value_norm }, source: "tracking", hidden: true });
        expect(made!.created).toBe(true);
        expect(Number((await db.query(`SELECT hidden FROM people WHERE id = ?`, [made!.person_id]))[0].hidden)).toBe(1);
        await db.execute(`UPDATE people SET hidden = 0 WHERE id = ?`, [made!.person_id]);
        const again = await resolvePerson(WS, id, { profile: { full_name: "A" }, source: "tracking", hidden: true });
        expect(again!.created).toBe(false);
        expect(Number((await db.query(`SELECT hidden FROM people WHERE id = ?`, [made!.person_id]))[0].hidden)).toBe(0);
        const plain = await resolvePerson(WS, [{ kind: "email" as const, value_norm: `plain-${RUN}@acme.test` }], { profile: { full_name: "P" }, source: "tracking" });
        expect(Number((await db.query(`SELECT hidden FROM people WHERE id = ?`, [plain!.person_id]))[0].hidden)).toBe(0);
    });

    it("one source address over its own daily allowance spills (hidden) while another address is unaffected", async () => {
        const site = await S.createSite(ctx(WS), { name: `IpCap ${RUN}`, allowed_domains: ["shop.test"] });
        const prev = process.env.TRACKING_MAX_NEW_PEOPLE_PER_IP_PER_DAY;
        process.env.TRACKING_MAX_NEW_PEOPLE_PER_IP_PER_DAY = "2";
        try {
            const from = (ipAddr: string, email: string) => postFrom(ipAddr, `/api/v1/t/${site.public_key}/identify`, { type: "form", vid: id24(), sid: id24(), email, url: "https://shop.test/" });
            const e = (n: string) => `${n}-${RUN}@acme.test`;
            for (const n of ["ip1", "ip2", "ip3"]) await from("192.0.2.10", e(n));
            await from("198.51.100.200", e("other"));
            const rows = await db.query(`SELECT primary_email, hidden FROM people WHERE workspace_id = ? AND primary_email IN (?, ?, ?, ?)`, [WS, e("ip1"), e("ip2"), e("ip3"), e("other")]);
            expect(rows).toHaveLength(4);
            const hidden = Object.fromEntries(rows.map((r: any) => [r.primary_email, Number(r.hidden)]));
            expect(hidden).toEqual({ [e("ip1")]: 0, [e("ip2")]: 0, [e("ip3")]: 1, [e("other")]: 0 });
            const [a] = await db.query(`SELECT ip_trunc, spilled FROM person_attribution WHERE workspace_id = ? AND site_id = ? AND person_id = (SELECT id FROM people WHERE workspace_id = ? AND primary_email = ?)`, [WS, site.id, WS, e("ip3")]);
            expect(a).toMatchObject({ ip_trunc: "192.0.2.0" });
            expect(Number(a.spilled)).toBe(1);
        } finally {
            if (prev === undefined) delete process.env.TRACKING_MAX_NEW_PEOPLE_PER_IP_PER_DAY; else process.env.TRACKING_MAX_NEW_PEOPLE_PER_IP_PER_DAY = prev;
            await S.deleteSite(ctx(WS), site.id);
        }
    });

    it("the hidden people are bounded too: past TRACKING_MAX_SPILLED_PEOPLE_PER_DAY a new email is dropped and creates nothing", async () => {
        const site = await S.createSite(ctx(WS), { name: `Hard ${RUN}`, allowed_domains: ["shop.test"] });
        const saved = [process.env.TRACKING_MAX_NEW_PEOPLE_PER_DAY, process.env.TRACKING_MAX_SPILLED_PEOPLE_PER_DAY];
        process.env.TRACKING_MAX_NEW_PEOPLE_PER_DAY = "1";
        process.env.TRACKING_MAX_SPILLED_PEOPLE_PER_DAY = "1";
        try {
            const emails = [1, 2, 3].map((n) => `hard${n}-${RUN}@acme.test`);
            for (const m of emails) await post(`/api/v1/t/${site.public_key}/identify`, { type: "form", vid: id24(), sid: id24(), email: m, url: "https://shop.test/" });
            const rows = await db.query(`SELECT primary_email, hidden FROM people WHERE workspace_id = ? AND primary_email IN (?, ?, ?) ORDER BY primary_email`, [WS, ...emails]);
            expect(rows.map((r: any) => [r.primary_email, Number(r.hidden)])).toEqual([[emails[0], 0], [emails[1], 1]]);
        } finally {
            const names = ["TRACKING_MAX_NEW_PEOPLE_PER_DAY", "TRACKING_MAX_SPILLED_PEOPLE_PER_DAY"];
            names.forEach((n, i) => { if (saved[i] === undefined) delete process.env[n]; else process.env[n] = saved[i]; });
            await S.deleteSite(ctx(WS), site.id);
        }
    });

    it("a second email in the same browser never takes over the visitor's history", async () => {
        const k = siteA.public_key;
        const vid = id24(), sid = id24();
        const first = `own-${RUN}@acme.test`, second = `friend-${RUN}@acme.test`;
        await post(`/api/v1/t/${k}/hit`, { vid, sid, url: `https://shop.test/?utm_source=orig-${RUN}&utm_medium=cpc&utm_campaign=c1` });
        await post(`/api/v1/t/${k}/identify`, { type: "identify", vid, sid, email: first, url: "https://shop.test/" });
        await post(`/api/v1/t/${k}/hit`, { vid, sid: id24(), url: `https://shop.test/?utm_source=later-${RUN}&utm_medium=email&utm_campaign=c2` });
        await post(`/api/v1/t/${k}/identify`, { type: "form", vid, sid: id24(), email: second, url: `https://shop.test/refer?utm_source=later-${RUN}&utm_medium=email&utm_campaign=c2`, eid: `evt${id24()}` });
        const [p1] = await db.query(`SELECT id FROM people WHERE workspace_id = ? AND primary_email = ?`, [WS, first]);
        const [p2] = await db.query(`SELECT id FROM people WHERE workspace_id = ? AND primary_email = ?`, [WS, second]);
        expect(p2.id).not.toBe(p1.id);
        const [visitor] = await db.query(`SELECT person_id FROM tracking_visitors WHERE workspace_id = ? AND anon_id = ?`, [WS, vid]);
        expect(visitor.person_id).toBe(p1.id);
        const [a1] = await db.query(`SELECT first_source, last_source FROM person_attribution WHERE workspace_id = ? AND person_id = ?`, [WS, p1.id]);
        expect(a1).toMatchObject({ first_source: `orig-${RUN}` });
        const [a2] = await db.query(`SELECT first_source, last_source, identified_via FROM person_attribution WHERE workspace_id = ? AND person_id = ?`, [WS, p2.id]);
        expect(a2).toMatchObject({ first_source: `later-${RUN}`, last_source: `later-${RUN}`, identified_via: "form" });
        const ev2 = (await events(WS, p2.id)).map((e: any) => e.action);
        expect(ev2).toEqual(["form.submitted", "visitor.identified"]);
        const ev1 = (await events(WS, p1.id)).map((e: any) => e.action);
        expect(ev1).toContain("visitor.identified");
        expect(ev1).not.toContain("form.submitted");
        const hist = JSON.parse((await get(`/api/v1/tracking/people/${p2.id}/attribution`)).body).data;
        expect(hist.visitors).toHaveLength(0); // the visitor (and its history) stays with the first person
        expect(JSON.parse((await get(`/api/v1/tracking/people/${p1.id}/attribution`)).body).data.visitors).toHaveLength(1);
    });

    it("the leads report counts a merged person as the survivor, once", async () => {
        const k = siteA.public_key;
        const make = async (email: string, source: string) => {
            const vid = id24();
            await post(`/api/v1/t/${k}/hit`, { vid, sid: id24(), url: `https://shop.test/?utm_source=${source}&utm_medium=m&utm_campaign=c` });
            await post(`/api/v1/t/${k}/identify`, { type: "form", vid, sid: id24(), email, url: "https://shop.test/" });
            const [row] = await db.query(`SELECT id FROM people WHERE workspace_id = ? AND primary_email = ?`, [WS, email]);
            return row.id as string;
        };
        const srcA = `mrg-a-${RUN}`, srcB = `mrg-b-${RUN}`;
        const a = await make(`mrga-${RUN}@acme.test`, srcA);
        await new Promise((r) => setTimeout(r, 20));
        const b = await make(`mrgb-${RUN}@acme.test`, srcB);
        const today = new Date().toISOString().slice(0, 10);
        const report = async () => JSON.parse((await get(`/api/v1/tracking/reports/leads?from=${today}&to=${today}&group_by=source`)).body).data;
        let r = await report();
        expect(r.rows).toContainEqual({ source: srcA, leads: 1, via_form: 1, via_identify: 0 });
        expect(r.rows).toContainEqual({ source: srcB, leads: 1, via_form: 1, via_identify: 0 });
        await db.execute(`UPDATE people SET merged_into = ? WHERE id = ? AND workspace_id = ?`, [a, b, WS]); // B merged into A
        r = await report();
        expect(r.rows).toContainEqual({ source: srcA, leads: 1, via_form: 1, via_identify: 0 });
        expect(r.rows.some((x: any) => x.source === srcB)).toBe(false); // one lead, not two
        await db.execute(`UPDATE people SET merged_into = NULL WHERE id = ? AND workspace_id = ?`, [b, WS]);
        // the survivor was merged away in turn (two hops): its lead moves to the final survivor
        const c = await make(`mrgc-${RUN}@acme.test`, `mrg-c-${RUN}`);
        await db.execute(`UPDATE people SET merged_into = ? WHERE id = ? AND workspace_id = ?`, [c, a, WS]);
        await db.execute(`UPDATE people SET merged_into = ? WHERE id = ? AND workspace_id = ?`, [a, b, WS]);
        r = await report();
        const total = r.rows.filter((x: any) => [srcA, srcB, `mrg-c-${RUN}`].includes(x.source)).reduce((n: number, x: any) => n + x.leads, 0);
        expect(total).toBe(1);
        expect(r.rows).toContainEqual({ source: srcA, leads: 1, via_form: 1, via_identify: 0 });
    });

    it("rejects the wrong origin, the wrong key and a disabled site on the real table", async () => {
        const body = { vid: id24(), sid: id24(), url: "https://shop.test/" };
        expect((await post(`/api/v1/t/${siteA.public_key}/hit`, body, { origin: "https://evil.example" })).statusCode).toBe(403);
        expect((await post(`/api/v1/t/pk_${"0".repeat(32)}/hit`, body)).statusCode).toBe(404);
        await S.updateSite(ctx(WS), siteA.id, { is_enabled: false });
        expect((await post(`/api/v1/t/${siteA.public_key}/hit`, body)).statusCode).toBe(404);
        await S.updateSite(ctx(WS), siteA.id, { is_enabled: true });
        expect((await post(`/api/v1/t/${siteA.public_key}/hit`, body)).statusCode).toBe(204);
    });

    it("rotating the key retires the old one; deleting the site removes what was collected; pruning removes old hits", async () => {
        const s = await S.createSite(ctx(WS), { name: `Temp ${RUN}`, allowed_domains: ["*.shop.test"] });
        const vid = id24(), sid = id24();
        expect((await post(`/api/v1/t/${s.public_key}/hit`, { vid, sid, url: "https://a.shop.test/" }, { origin: "https://a.shop.test" })).statusCode).toBe(204);
        const rotated = await S.rotateSiteKey(ctx(WS), s.id);
        expect(rotated.public_key).not.toBe(s.public_key);
        expect((await post(`/api/v1/t/${s.public_key}/hit`, { vid, sid, url: "https://a.shop.test/" }, { origin: "https://a.shop.test" })).statusCode).toBe(404);
        expect((await post(`/api/v1/t/${rotated.public_key}/hit`, { vid, sid, url: "https://a.shop.test/x" }, { origin: "https://a.shop.test" })).statusCode).toBe(204);
        await db.execute(`UPDATE tracking_hits SET occurred_at = '2020-01-01 00:00:00.000' WHERE workspace_id = ? AND site_id = ? LIMIT 1`, [WS, s.id]);
        expect(await S.pruneTrackingHits(180)).toBeGreaterThanOrEqual(1);
        await S.deleteSite(ctx(WS), s.id);
        for (const t of ["tracking_hits", "tracking_sessions", "tracking_visitors"]) expect(await db.query(`SELECT 1 FROM ${t} WHERE workspace_id = ? AND site_id = ?`, [WS, s.id])).toHaveLength(0);
        expect(await db.query(`SELECT 1 FROM tracking_sites WHERE id = ?`, [s.id])).toHaveLength(0);
    });
});
