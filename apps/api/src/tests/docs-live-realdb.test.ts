/**
 * Live co-editing of docs against a real database and real WebSockets.
 *
 * Skipped unless DOCS_LIVE_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 that has the schema and migrations through 63.
 * Starts the real server code (attachLiveServer) on a local port and drives it with simulated editors (helpers/live-doc-client).
 * Never point it at a real database.
 */
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, it } from "vitest";
import * as Y from "yjs";
import { LiveTestClient, waitFor, type ConnectResult } from "./helpers/live-doc-client.js";

const URL_ = process.env.DOCS_LIVE_TEST_DATABASE_URL;
const SECRET = "docs-live-test-secret-0123456789abcdef";

describe.skipIf(!URL_)("live docs on a real database", () => {
    let execute: any, query: any, queryOne: any, closePool: any;
    let docsSvc: any, live: any, ticketLib: any, relayLib: any, yjsLib: any, persistence: any, docMd: any;
    const logs: any[] = [];
    const log = { warn: (...a: any[]) => logs.push(a), error: (...a: any[]) => logs.push(a), info: (...a: any[]) => logs.push(a) };

    const WS1 = "ws-live-1", WS2 = "ws-live-2";
    const ANN = "u-live-ann", BOB = "u-live-bob", CAL = "u-live-cal", DEE = "u-live-dee", EVE = "u-live-eve";
    const asActor = (userId: string, role = "member") => ({ userId, role });
    const sessionOf = (u: string) => `sess-${u}`;

    const FAST = {
        deriveDebounceMs: 120, maxDeriveWaitMs: 500, persistDebounceMs: 20, compactIdleMs: 60_000, compactAfterRows: 10_000,
        heartbeatMs: 150, activeSeconds: 6, recheckMs: 3_600_000, roomIdleMs: 250,
    };

    type Instance = { server: http.Server; live: any; port: number; stop: () => Promise<void> };
    const instances: Instance[] = [];
    async function startInstance(over: any = {}, hub?: any, withBridge = true): Promise<Instance> {
        const server = http.createServer((_req, res) => { res.statusCode = 404; res.end(); });
        await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
        const port = (server.address() as AddressInfo).port;
        const config = { ...live.liveConfigFromEnv(), enabled: true, ticketSecret: SECRET, ...FAST, ...over };
        const relay = new relayLib.MemoryRelay(hub ?? new relayLib.MemoryRelayHub());
        let ls: any;
        if (withBridge) ls = live.startDocsLive({ httpServer: server, log, config, relay });
        else {
            const { attachLiveServer } = await import("../services/docs-live/ws-server.js");
            ls = attachLiveServer({ httpServer: server, relay, config, log });
        }
        const inst: Instance = {
            server, live: ls, port,
            stop: async () => { await ls.close(); await new Promise((r) => server.close(r)); },
        };
        instances.push(inst);
        return inst;
    }

    const ticket = (userId: string, doc: string, ws = WS1, ttl = 60) => ticketLib.mintTicket(SECRET, { uid: userId, ws, doc, sid: sessionOf(userId) }, ttl).ticket;
    const urlFor = (inst: Instance, t: string) => `ws://127.0.0.1:${inst.port}/api/v1/docs/live?ticket=${encodeURIComponent(t)}`;
    async function open(inst: Instance, userId: string, doc: string, ws = WS1, ydoc?: Y.Doc): Promise<LiveTestClient> {
        const r: ConnectResult = await LiveTestClient.connect(urlFor(inst, ticket(userId, doc, ws)), ydoc);
        assert.ok(r.ok, `expected the socket to open, got ${(r as any).status}`);
        const c = (r as any).client as LiveTestClient;
        await waitFor(() => c.synced, 4000, "initial sync");
        return c;
    }
    const status = async (inst: Instance, t: string) => {
        const r = await LiveTestClient.connect(urlFor(inst, t));
        if (r.ok) { r.client.destroy(); return 101; }
        return r.status;
    };

    async function newDoc(markdown: string, opts: { ws?: string; by?: string; visibility?: "workspace" | "private"; title?: string } = {}) {
        const { id } = await docsSvc.createDoc(opts.ws ?? WS1, asActor(opts.by ?? ANN), { title: opts.title ?? "Live doc", markdown, visibility: opts.visibility }, log);
        return id as string;
    }
    const row = (id: string) => queryOne(`SELECT * FROM docs WHERE id = ?`, [id]);
    const contentOf = async (id: string) => JSON.stringify((await row(id)).content_json);
    const mdOf = async (id: string) => (await row(id)).content_md as string;
    const snapshotRows = async (id: string) => Number((await queryOne(`SELECT COUNT(*) AS n FROM doc_yjs_snapshots WHERE doc_id = ?`, [id])).n);
    const updateRows = async (id: string) => Number((await queryOne(`SELECT COUNT(*) AS n FROM doc_yjs_updates WHERE doc_id = ?`, [id])).n);

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        docsSvc = await import("../services/docs.service.js");
        live = await import("../services/docs-live/index.js");
        ticketLib = await import("../services/docs-live/ticket.js");
        relayLib = await import("../services/docs-live/relay.js");
        yjsLib = await import("../lib/doc-yjs.js");
        persistence = await import("../services/docs-live/persistence.js");
        docMd = await import("../lib/doc-markdown.js");
        await cleanup();
        for (const [id, name] of [[ANN, "Ann Lee"], [BOB, "Bob Ray"], [CAL, "Cal Poe"], [DEE, "Dee Fox"], [EVE, "Eve Outsider"]]) {
            await execute(`INSERT INTO user (id, name, email, emailVerified) VALUES (?, ?, ?, 1)`, [id, name, `${id}@example.test`]);
            await execute(`INSERT INTO session (id, expiresAt, token, userId) VALUES (?, DATE_ADD(NOW(), INTERVAL 1 DAY), ?, ?)`, [sessionOf(id), `tok-${id}`, id]);
        }
        for (const ws of [WS1, WS2]) await execute(`INSERT INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [ws, ws, ws === WS1 ? ANN : EVE]);
        for (const [ws, u, role] of [[WS1, ANN, "owner"], [WS1, BOB, "member"], [WS1, CAL, "viewer"], [WS1, DEE, "member"], [WS2, EVE, "owner"]]) {
            await execute(`INSERT INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, ?, 'test')`, [ws, u, role]);
        }
    });

    async function cleanup() {
        const ws = [WS1, WS2];
        for (const t of ["doc_yjs_updates", "doc_yjs_snapshots", "doc_suggestions", "doc_versions", "entity_links", "search_index", "activity_events", "notifications", "docs", "workspace_members"]) {
            await execute(`DELETE FROM ${t} WHERE workspace_id IN (?, ?)`, ws).catch(() => {});
        }
        await execute(`DELETE FROM workspaces WHERE id IN (?, ?)`, ws);
        const users = [ANN, BOB, CAL, DEE, EVE];
        await execute(`DELETE FROM session WHERE userId IN (${users.map(() => "?").join(",")})`, users);
        await execute(`DELETE FROM user WHERE id IN (${users.map(() => "?").join(",")})`, users);
    }

    afterAll(async () => {
        for (const i of instances) await i.stop().catch(() => {});
        await live.stopDocsLive().catch(() => {});
        await cleanup().catch(() => {});
        await closePool();
    });

    // ---------------------------------------------------------------------------------------------------------------

    it("the first open converts content_json once; a second open and a restart load the same state", async () => {
        const id = await newDoc("# Title\n\nHello **bold** world\n\n- one\n- two");
        assert.equal(await snapshotRows(id), 0);
        const inst = await startInstance();
        const a = await open(inst, ANN, id);
        assert.equal(await snapshotRows(id), 1);
        const expected = yjsLib.normalizeDoc(JSON.parse((await row(id)).content_json));
        assert.deepEqual(yjsLib.docFromYDoc(a.ydoc), expected);
        a.destroy();
        await waitFor(async () => !inst.live.manager.peek(WS1, id), 4000, "room to be released");
        const b = await open(inst, BOB, id);
        assert.deepEqual(yjsLib.docFromYDoc(b.ydoc), expected);
        assert.equal(await snapshotRows(id), 1);
        b.destroy();
    });

    it("a doc whose content cannot be converted without change is refused (4500), keeps its content and gets no Yjs state", async () => {
        const id = await newDoc("Fine at first");
        const odd = JSON.stringify({ type: "doc", content: [{ type: "bulletList", content: [{ type: "paragraph" }] }] }); // not valid for the editor schema
        await execute(`UPDATE docs SET content_json = ? WHERE id = ?`, [odd, id]);
        const inst = await startInstance();
        const r = await LiveTestClient.connect(urlFor(inst, ticket(ANN, id)));
        assert.ok(r.ok);
        const c = (r as any).client as LiveTestClient;
        assert.equal((await c.closedWithin()).code, 4500);
        assert.equal(await snapshotRows(id), 0);
        assert.equal((await row(id)).content_json, odd);
        assert.equal(inst.live.manager.count(), 0, "no room is left behind");
        c.destroy();
    });

    it("two first opens at the same moment (two processes) create one snapshot and no duplicated text", async () => {
        const id = await newDoc("Racing paragraph");
        const hub = new relayLib.MemoryRelayHub();
        const i1 = await startInstance({}, hub, false);
        const i2 = await startInstance({}, hub, false);
        const [a, b] = await Promise.all([open(i1, ANN, id), open(i2, BOB, id)]);
        assert.equal(await snapshotRows(id), 1);
        await waitFor(() => a.text() === b.text(), 3000, "clients to match");
        assert.equal((a.text().match(/Racing paragraph/g) ?? []).length, 1);
        a.destroy(); b.destroy();
        await i1.stop(); await i2.stop();
    });

    it("concurrent edits from three clients converge, and content_json, markdown, search, mentions and versions follow", async () => {
        const id = await newDoc("Start");
        const inst = await startInstance();
        const [a, b, c] = [await open(inst, ANN, id), await open(inst, BOB, id), await open(inst, DEE, id)];
        a.type(" from Ann");
        b.type(" from Bob");
        c.type(" from Dee");
        await waitFor(() => a.text() === b.text() && b.text() === c.text() && a.text().includes("Dee"), 4000, "convergence");
        // a mention of Bob typed by Ann
        const p = a.ydoc.getXmlFragment("default").get(0) as Y.XmlElement;
        const m = new Y.XmlElement("mention");
        m.setAttribute("entityType", "user" as any);
        m.setAttribute("entityId", BOB as any);
        m.setAttribute("label", "Bob Ray" as any);
        p.insert(p.length, [m]);
        await waitFor(async () => (await mdOf(id)).includes("from Dee") && (await mdOf(id)).includes(`gp:user/${BOB}`), 6000, "content_json to follow");
        await waitFor(async () => (await query(`SELECT 1 AS x FROM entity_links WHERE workspace_id = ? AND from_id = ? AND kind = 'mention'`, [WS1, id])).length > 0, 4000, "mention links");
        const r = await row(id);
        assert.ok(r.version > 1);
        assert.equal(r.live_hash, r.content_hash);
        const links = await query(`SELECT to_id FROM entity_links WHERE workspace_id = ? AND from_id = ? AND kind = 'mention'`, [WS1, id]);
        assert.deepEqual(links.map((l: any) => l.to_id), [BOB]);
        await waitFor(async () => (await query(`SELECT 1 AS x FROM notifications WHERE workspace_id = ? AND action_url = ?`, [WS1, `/docs/${id}`])).length > 0, 4000, "notification");
        const notes = await query(`SELECT user_id FROM notifications WHERE workspace_id = ? AND action_url = ?`, [WS1, `/docs/${id}`]);
        assert.equal(notes.length, 1, "exactly one notification");
        assert.ok(notes.some((n: any) => n.user_id === BOB), "Bob was notified once");
        assert.ok(Number((await queryOne(`SELECT COUNT(*) AS n FROM doc_versions WHERE doc_id = ?`, [id])).n) >= 1, "an automatic snapshot exists");
        await waitFor(async () => /from Dee/.test((await queryOne(`SELECT body FROM search_index WHERE workspace_id = ? AND entity_type = 'doc' AND entity_id = ?`, [WS1, id]))?.body ?? ""), 4000, "search index");
        const idx = await queryOne(`SELECT body FROM search_index WHERE workspace_id = ? AND entity_type = 'doc' AND entity_id = ?`, [WS1, id]);
        assert.ok(idx && /from Ann/.test(idx.body) && /from Dee/.test(idx.body), `search index has the live text: ${JSON.stringify(idx)} md=${await mdOf(id)} logs=${JSON.stringify(logs.slice(-6))}`);
        for (const x of [a, b, c]) x.destroy();
    });

    it("a viewer reads, sees presence, and nothing a viewer sends is applied", async () => {
        const id = await newDoc("Read only text");
        const inst = await startInstance();
        const a = await open(inst, ANN, id);
        const v = await open(inst, CAL, id); // viewer
        assert.ok(v.text().includes("Read only text"));
        v.type(" VANDAL"); // a hostile or buggy viewer client
        a.type(" and more");
        await waitFor(() => v.text().includes("and more"), 3000, "viewer to receive");
        await new Promise((r) => setTimeout(r, 400));
        assert.ok(!a.text().includes("VANDAL"), "a viewer's edit never reached the document");
        assert.ok(!(await mdOf(id)).includes("VANDAL"));
        const states = [...a.awareness.getStates().values()] as any[];
        v.announce({ cursor: { anchor: { x: 1 }, head: { x: 1 } } });
        await waitFor(() => [...a.awareness.getStates().values()].some((s: any) => s.mode === "view" && s.user?.name === "Cal Poe"), 3000, "viewer presence");
        void states;
        a.destroy(); v.destroy();
    });

    it("presence carries the server's identity, not what a client claims, and leaves when the connection closes", async () => {
        const id = await newDoc("Presence");
        const inst = await startInstance();
        const a = await open(inst, ANN, id);
        const b = await open(inst, BOB, id);
        await waitFor(() => b.identity !== null && a.identity !== null, 3000, "identity message");
        assert.deepEqual({ id: b.identity!.id, name: b.identity!.name, mode: b.identity!.mode }, { id: BOB, name: "Bob Ray", mode: "edit" });
        assert.notEqual(a.identity!.colorIndex, b.identity!.colorIndex, "two people in one doc get different colours");
        b.announce({ user: { id: ANN, name: "Ann Lee (forged)", colorIndex: 0 } as any, cursor: { anchor: { p: 1 }, head: { p: 2 } } });
        await waitFor(() => [...a.awareness.getStates().entries()].some(([cid, s]: any) => cid === b.ydoc.clientID && s.cursor), 3000, "presence to arrive");
        const seen: any = a.awareness.getStates().get(b.ydoc.clientID);
        assert.equal(seen.user.id, BOB);
        assert.equal(seen.user.name, "Bob Ray");
        assert.equal(seen.mode, "edit");
        assert.ok(Number.isInteger(seen.user.colorIndex) && seen.user.colorIndex >= 0 && seen.user.colorIndex < 6);
        assert.deepEqual(seen.cursor, { anchor: { p: 1 }, head: { p: 2 } });
        const colorA = (a.awareness.getStates().get(a.ydoc.clientID) as any);
        void colorA;
        b.destroy();
        await waitFor(() => !a.awareness.getStates().has(b.ydoc.clientID), 3000, "presence to be removed");
        a.destroy();
    });

    it("a reconnect that arrives before the server noticed the old socket is gone takes over the presence (no violation, no lost presence)", async () => {
        const id = await newDoc("Takeover");
        const inst = await startInstance();
        const a = await open(inst, ANN, id);
        const b = await open(inst, BOB, id);
        a.announce({});
        await waitFor(() => b.awareness.getStates().has(a.ydoc.clientID), 3000, "presence of A");
        // a second socket with the same Y.Doc (same client id), as a browser does after a network change
        const a2 = await open(inst, ANN, id, WS1, a.ydoc);
        a2.announce({ cursor: { anchor: { z: 1 }, head: { z: 1 } } });
        await waitFor(() => (b.awareness.getStates().get(a.ydoc.clientID) as any)?.cursor, 3000, "new socket's presence");
        assert.equal(a2.closed, null, "the new socket was not closed for a protocol violation");
        a.close();
        await a.closedWithin();
        await new Promise((r) => setTimeout(r, 300));
        assert.ok(b.awareness.getStates().has(a.ydoc.clientID), "closing the old socket did not remove the presence the new one holds");
        a2.destroy(); b.destroy();
    });

    it("reconnect: edits made offline are kept and merged, and a used ticket cannot be replayed", async () => {
        const id = await newDoc("Offline test");
        const inst = await startInstance();
        const t1 = ticket(ANN, id);
        const first = await LiveTestClient.connect(urlFor(inst, t1));
        assert.ok(first.ok);
        const a = (first as any).client as LiveTestClient;
        await waitFor(() => a.synced, 3000, "sync");
        const b = await open(inst, BOB, id);
        // replaying the first ticket
        assert.equal(await status(inst, t1), 401);
        // Ann drops, keeps typing offline; Bob types meanwhile
        const keep = a.ydoc;
        a.close();
        await a.closedWithin();
        keep.getXmlFragment("default"); // her local document survives the socket
        a.type(" [ann offline]");
        b.type(" [bob online]");
        await waitFor(async () => (await mdOf(id)).includes("bob online"), 5000, "bob's text stored");
        const a2 = await open(inst, ANN, id, WS1, keep);
        await waitFor(() => a2.text().includes("bob online") && b.text().includes("ann offline"), 4000, "merge after reconnect");
        assert.equal(a2.text(), b.text());
        assert.ok(a2.text().includes("ann offline"), "nothing typed offline was lost");
        await waitFor(async () => (await mdOf(id)).includes("ann offline"), 5000, "content_json to include the offline text");
        a2.destroy(); b.destroy();
    });

    it("tenancy: a foreign doc, a missing doc, a private doc of someone else and a non-member all answer the same 404; a bad ticket is 401", async () => {
        const mine = await newDoc("mine");
        const foreign = await newDoc("belongs to workspace two", { ws: WS2, by: EVE });
        const hidden = await newDoc("Ann's private notes", { by: ANN, visibility: "private" });
        const inst = await startInstance();
        const codes = {
            foreignDoc: await status(inst, ticket(ANN, foreign, WS1)), // right workspace in the ticket, doc lives elsewhere
            foreignWorkspace: await status(inst, ticket(ANN, foreign, WS2)), // a workspace Ann is not a member of
            missing: await status(inst, ticket(ANN, "00000000-0000-4000-8000-000000000000", WS1)),
            privateOfSomeoneElse: await status(inst, ticket(BOB, hidden, WS1)),
            nonMember: await status(inst, ticket(EVE, mine, WS1)),
        };
        assert.deepEqual(Object.values(codes), [404, 404, 404, 404, 404], JSON.stringify(codes));
        assert.equal(await status(inst, "garbage"), 401);
        assert.equal(await status(inst, ""), 401);
        assert.equal(await status(inst, ticketLib.mintTicket("another-secret-another-secret-12345", { uid: ANN, ws: WS1, doc: mine, sid: sessionOf(ANN) }, 60).ticket), 401);
        assert.equal(await status(inst, ticket(ANN, mine, WS1, -5)), 401, "expired ticket");
        assert.equal(await status(inst, ticket(ANN, mine)), 101, "the real one works");
        // the creator can open their private doc
        assert.equal(await status(inst, ticket(ANN, hidden)), 101);
        // and the ticket route's own check agrees
        await assert.rejects(live.issueLiveTicket(WS1, BOB, sessionOf(BOB), hidden), (e: any) => e.status === 404);
        await assert.rejects(live.issueLiveTicket(WS1, ANN, sessionOf(ANN), foreign), (e: any) => e.status === 404);
        const ok = await live.issueLiveTicket(WS1, CAL, sessionOf(CAL), mine);
        assert.equal(ok.enabled, true);
        assert.equal(ok.mode, "view");
        assert.equal((await live.issueLiveTicket(WS1, ANN, sessionOf(ANN), mine)).mode, "edit");
    });

    it("access ends mid-session: removed member, hidden doc, deleted doc and an ended session close the socket", async () => {
        const id = await newDoc("Revocation");
        const inst = await startInstance();
        // removed from the workspace
        const bob = await open(inst, BOB, id);
        await execute(`DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?`, [WS1, BOB]);
        await inst.live.recheckNow();
        assert.deepEqual({ code: (await bob.closedWithin()).code }, { code: 4403 });
        await execute(`INSERT INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, 'member', 'test')`, [WS1, BOB]);
        // role lowered to viewer: closed, and the next connection is read only
        const bob2 = await open(inst, BOB, id);
        await execute(`UPDATE workspace_members SET role = 'viewer' WHERE workspace_id = ? AND user_id = ?`, [WS1, BOB]);
        await inst.live.recheckNow();
        assert.equal((await bob2.closedWithin()).code, 4403);
        const ro = await live.issueLiveTicket(WS1, BOB, sessionOf(BOB), id);
        assert.equal(ro.mode, "view");
        await execute(`UPDATE workspace_members SET role = 'member' WHERE workspace_id = ? AND user_id = ?`, [WS1, BOB]);
        // the doc becomes private to its creator
        const dee = await open(inst, DEE, id);
        await execute(`UPDATE docs SET visibility = 'private' WHERE id = ?`, [id]);
        await inst.live.recheckNow();
        assert.equal((await dee.closedWithin()).code, 4403);
        await execute(`UPDATE docs SET visibility = 'workspace' WHERE id = ?`, [id]);
        // the session ends (sign out elsewhere, expiry)
        const ann = await open(inst, ANN, id);
        await execute(`UPDATE session SET expiresAt = DATE_SUB(NOW(), INTERVAL 1 MINUTE) WHERE id = ?`, [sessionOf(ANN)]);
        await inst.live.recheckNow();
        assert.equal((await ann.closedWithin()).code, 4401);
        assert.equal(await status(inst, ticket(ANN, id)), 401, "no new connection on an ended session");
        await execute(`UPDATE session SET expiresAt = DATE_ADD(NOW(), INTERVAL 1 DAY) WHERE id = ?`, [sessionOf(ANN)]);
        // the doc is deleted
        const cal = await open(inst, CAL, id);
        await execute(`UPDATE docs SET deleted_at = NOW(3) WHERE id = ?`, [id]);
        await inst.live.recheckNow();
        assert.equal((await cal.closedWithin()).code, 4403);
        // explicit revocation by user
        const id2 = await newDoc("explicit");
        const bob3 = await open(inst, BOB, id2);
        assert.equal(inst.live.closeUserConnections(BOB, "removed", WS1), 1);
        assert.equal((await bob3.closedWithin()).code, 4403);
        for (const c of [bob, bob2, dee, ann, cal, bob3]) c.destroy();
    });

    it("malformed, hostile and oversize input never corrupts the doc or stops the server", async () => {
        const id = await newDoc("Healthy document");
        const inst = await startInstance({ maxUpdateBytes: 4000, maxMessageBytes: 6000 });
        const a = await open(inst, ANN, id);
        const b = await open(inst, BOB, id);
        const before = b.text();
        const evilRoot = new Y.Doc();
        evilRoot.getMap("evil").set("k", "v");
        const evilNode = new Y.Doc();
        evilNode.getXmlFragment("default").insert(0, [new Y.XmlElement("script")]);
        for (const bytes of [
            new Uint8Array([0, 2, 255, 255, 255, 255, 1]), // sync update frame with a broken update
            new Uint8Array([0, 2, 3, 1, 1, 1]),
            new Uint8Array([99, 1, 2, 3]), // unknown message type
            new Uint8Array([1, 3, 9, 9, 9]), // broken awareness
            Y.encodeStateAsUpdate(evilRoot),
        ]) a.raw(bytes);
        a.sendUpdate(Y.encodeStateAsUpdate(evilRoot));
        a.sendUpdate(Y.encodeStateAsUpdate(evilNode));
        await new Promise((r) => setTimeout(r, 300));
        // some of that earns a warning; keep going until the server closes it for repeated violations
        for (let i = 0; i < 10 && a.closed === null; i++) { a.raw(new Uint8Array([99, i])); await new Promise((r) => setTimeout(r, 10)); }
        const closed = await a.closedWithin();
        assert.equal(closed.code, 1008);
        assert.equal(b.text(), before, "the other editor's document is unchanged");
        const fresh = await open(inst, DEE, id);
        assert.equal(fresh.text(), before, "the stored document is unchanged");
        fresh.type(" still works");
        await waitFor(() => b.text().includes("still works"), 3000, "editing continues");
        assert.ok(!JSON.stringify(await mdOf(id)).includes("script"));
        // oversize: more than maxUpdateBytes in one update closes the connection with 1009
        const big = await open(inst, BOB, id);
        big.type("x".repeat(4500)); // under the frame limit, over the update limit
        assert.equal((await big.closedWithin()).code, 1009);
        assert.ok(!b.text().includes("xxxxxxxxxx"), "the oversize update was not applied");
        // beyond the frame limit the socket library itself closes with 1009
        const huge = await open(inst, DEE, id);
        huge.raw(new Uint8Array(200_000));
        assert.equal((await huge.closedWithin()).code, 1009);
        b.destroy(); fresh.destroy(); big.destroy(); huge.destroy(); a.destroy();
    });

    it("rate limit: a flood closes the connection with 4429, others are unaffected", async () => {
        const id = await newDoc("Flood");
        const inst = await startInstance({ rateMessages: { capacity: 15, perSecond: 5 } });
        const a = await open(inst, ANN, id);
        const b = await open(inst, BOB, id);
        for (let i = 0; i < 80; i++) a.raw(new Uint8Array([1, 1, 0]));
        assert.equal((await a.closedWithin()).code, 4429);
        b.type(" fine");
        await new Promise((r) => setTimeout(r, 200));
        assert.ok(b.closed === null);
        a.destroy(); b.destroy();
    });

    it("the document size limit closes the editor that would exceed it", async () => {
        const id = await newDoc("Small");
        const inst = await startInstance({ maxDocBytes: 3000, maxUpdateBytes: 2000 });
        const a = await open(inst, ANN, id);
        for (let i = 0; i < 6 && a.closed === null; i++) { a.type("y".repeat(900)); await new Promise((r) => setTimeout(r, 40)); }
        assert.equal((await a.closedWithin()).code, 4413);
        a.destroy();
    });

    it("connection caps: per user and doc, answered 429", async () => {
        const id = await newDoc("Caps");
        const inst = await startInstance({ maxConnectionsPerUserPerDoc: 2, maxConnectionsPerDoc: 3 });
        const a1 = await open(inst, ANN, id);
        const a2 = await open(inst, ANN, id);
        assert.equal(await status(inst, ticket(ANN, id)), 429);
        const b1 = await open(inst, BOB, id);
        assert.equal(await status(inst, ticket(DEE, id)), 429, "the doc is full");
        a1.destroy();
        await waitFor(() => inst.live.connectionCount() === 2, 3000, "slot to free");
        assert.equal(await status(inst, ticket(DEE, id)), 101);
        a2.destroy(); b1.destroy();
    });

    it("REST and live: a REST save is refused (409 live_session_active) while editors are connected, accepted when nobody is, and picked up by the next live open", async () => {
        const id = await newDoc("REST rule");
        const v1 = (await row(id)).version;
        const inst = await startInstance();
        const a = await open(inst, ANN, id);
        await waitFor(async () => !!(await queryOne(`SELECT 1 AS x FROM docs WHERE id = ? AND live_active_until > NOW(3)`, [id])), 3000, "heartbeat");
        await assert.rejects(
            docsSvc.saveDoc(WS1, asActor(BOB), id, { version: v1, content_json: docMd.markdownToDoc("REST wrote this") }),
            (e: any) => e.status === 409 && e.code === "live_session_active",
        );
        // a viewer being connected does not block REST saves
        a.destroy();
        await waitFor(async () => !(await queryOne(`SELECT 1 AS x FROM docs WHERE id = ? AND live_active_until > NOW(3)`, [id])), 3000, "sessions to clear");
        await waitFor(async () => (await row(id)).live_hash === (await row(id)).content_hash, 3000, "final derive");
        const cur = (await row(id)).version;
        const saved = await docsSvc.saveDoc(WS1, asActor(BOB), id, { version: cur, content_json: docMd.markdownToDoc("REST wrote this") });
        assert.equal(saved.changed, true);
        const again = await open(inst, ANN, id);
        assert.ok(again.text().includes("REST wrote this"), "the live document was rebuilt from the REST save");
        assert.ok(!again.text().includes("REST rule"));
        again.destroy();
        const cal = await open(inst, CAL, id);
        const now = (await row(id)).version;
        const viewerOnlyRest = await docsSvc.saveDoc(WS1, asActor(BOB), id, { version: now, content_json: docMd.markdownToDoc("saved with a viewer connected") });
        assert.equal(viewerOnlyRest.changed, true);
        cal.destroy();
    });

    it("version history: restoring a version while people are editing applies one change every client sees", async () => {
        const id = await newDoc("Version one text");
        const inst = await startInstance();
        const a = await open(inst, ANN, id);
        const b = await open(inst, BOB, id);
        await docsSvc.saveVersion(WS1, asActor(ANN), id, "v1");
        const [v1] = await query(`SELECT id FROM doc_versions WHERE doc_id = ? AND kind = 'manual'`, [id]);
        a.type(" plus a lot of newer typing");
        await waitFor(() => b.text().includes("newer typing"), 3000, "typing to arrive");
        const out = await docsSvc.restoreVersion(WS1, asActor(ANN), id, v1.id, 1 /* stale on purpose: live docs ignore it */);
        assert.equal(out.changed, true);
        await waitFor(() => !a.text().includes("newer typing") && !b.text().includes("newer typing"), 3000, "restore to reach both");
        assert.ok(a.text().includes("Version one text") && b.text().includes("Version one text"));
        assert.equal(a.text(), b.text());
        const r = await row(id);
        assert.ok(r.content_md.includes("Version one text") && !r.content_md.includes("newer typing"));
        assert.equal(r.live_hash, r.content_hash);
        const before = await queryOne(`SELECT summary FROM doc_versions WHERE doc_id = ? AND kind = 'before_restore'`, [id]);
        assert.ok(before, "the state before the restore was kept");
        assert.ok((await query(`SELECT content_md FROM doc_versions WHERE doc_id = ? AND kind = 'before_restore'`, [id])).some((v: any) => v.content_md.includes("newer typing")), "and it contains the live text");
        // typing continues on top of the restored text
        b.type(" after restore");
        await waitFor(() => a.text().includes("after restore"), 3000, "typing after restore");
        a.destroy(); b.destroy();
    });

    it("an accepted suggestion lands in the live document", async () => {
        const id = await newDoc("alpha\n\nbeta");
        const inst = await startInstance();
        const a = await open(inst, ANN, id);
        await waitFor(async () => (await row(id)).live_hash === (await row(id)).content_hash, 3000, "in sync");
        const s = await docsSvc.createSuggestion(WS1, asActor(BOB), id, { mode: "replace_blocks", from_block: 1, to_block: 2, markdown: "BETA REPLACED" }, { type: "user", id: BOB });
        const out = await docsSvc.acceptSuggestion(WS1, asActor(ANN), id, s.id);
        assert.equal(out.changed, true);
        await waitFor(() => a.text().includes("BETA REPLACED") && !a.text().includes('"beta"'), 3000, "suggestion in the editor");
        a.destroy();
    });

    it("an outside write while editors are connected keeps their text as a version and shows the outside content", async () => {
        const id = await newDoc("Original");
        const inst = await startInstance();
        const a = await open(inst, ANN, id);
        await waitFor(async () => (await row(id)).live_hash === (await row(id)).content_hash, 3000, "in sync");
        a.type(" live words");
        // something writes the row behind the live editor's back (another code path), then the live editor derives
        const outside = docMd.markdownToDoc("Outside content");
        const compiled = docsSvc.compileContent(outside);
        await execute(`UPDATE docs SET content_json = ?, content_md = ?, content_hash = ?, version = version + 1 WHERE id = ?`, [compiled.json, compiled.md, compiled.hash, id]);
        await waitFor(() => a.text().includes("Outside content"), 6000, "outside content to appear in the editor");
        assert.ok(!a.text().includes("live words"));
        assert.ok((await query(`SELECT content_md FROM doc_versions WHERE doc_id = ?`, [id])).some((v: any) => v.content_md.includes("live words")), "the live text was kept as a version");
        const r = await row(id);
        assert.equal(r.live_hash, r.content_hash);
        a.destroy();
    });

    it("persistence: updates are stored, compaction folds them into the snapshot, and a restart loads the same content", async () => {
        const id = await newDoc("Compact me");
        const inst = await startInstance();
        const a = await open(inst, ANN, id);
        for (let i = 0; i < 30; i++) { a.type(` w${i}`); await new Promise((r) => setTimeout(r, 25)); }
        await waitFor(async () => (await updateRows(id)) > 1, 3000, "update rows");
        const expected = yjsLib.docFromYDoc(a.ydoc);
        const room = inst.live.manager.peek(WS1, id);
        const rowsBefore = await updateRows(id);
        await room.compactNow();
        assert.equal(await updateRows(id), 0, `compaction folded ${rowsBefore} rows`);
        assert.equal(await snapshotRows(id), 1);
        a.type(" after compaction");
        await waitFor(async () => (await updateRows(id)) === 1, 3000, "new row after compaction");
        const expected2 = yjsLib.docFromYDoc(a.ydoc);
        a.destroy();
        await inst.stop();
        // a new process
        const inst2 = await startInstance();
        const b = await open(inst2, BOB, id);
        assert.deepEqual(yjsLib.docFromYDoc(b.ydoc), expected2);
        assert.notDeepEqual(expected, expected2);
        b.destroy();
    });

    it("a row written while a compaction runs survives it", async () => {
        const id = await newDoc("Concurrent compaction");
        const inst = await startInstance();
        const a = await open(inst, ANN, id);
        for (let i = 0; i < 5; i++) { a.type(` a${i}`); await new Promise((r) => setTimeout(r, 30)); }
        await waitFor(async () => (await updateRows(id)) >= 1, 3000, "rows");
        const extra = new Y.Doc();
        Y.applyUpdate(extra, Y.encodeStateAsUpdate(a.ydoc));
        (extra.getXmlFragment("default").get(0) as Y.XmlElement);
        const t = ((extra.getXmlFragment("default").get(0) as Y.XmlElement).get(0) as Y.XmlText);
        const captured: Uint8Array[] = [];
        extra.on("update", (u: Uint8Array) => captured.push(u));
        t.insert(0, "[late] ");
        await Promise.all([persistence.compact(WS1, id), persistence.appendUpdate(WS1, id, captured[0]!, BOB), persistence.compact(WS1, id)]);
        const state = await persistence.loadState(WS1, id);
        const merged = new Y.Doc();
        for (const p of state.parts) Y.applyUpdate(merged, p);
        assert.ok(JSON.stringify(yjsLib.docFromYDoc(merged)).includes("[late]"), "the update appended during compaction is still there");
        a.destroy();
    });

    it("two server processes with a relay: editors on different processes converge, presence crosses, and both persist", async () => {
        const id = await newDoc("Cluster doc");
        const hub = new relayLib.MemoryRelayHub();
        const i1 = await startInstance({}, hub, false);
        const i2 = await startInstance({}, hub, false);
        const a = await open(i1, ANN, id);
        const b = await open(i2, BOB, id);
        a.type(" from process one");
        b.type(" from process two");
        await waitFor(() => a.text() === b.text() && a.text().includes("process two") && a.text().includes("process one"), 4000, "cross process convergence");
        a.announce({ cursor: { anchor: { q: 1 }, head: { q: 1 } } });
        await waitFor(() => [...b.awareness.getStates().entries()].some(([cid, s]: any) => cid === a.ydoc.clientID && s.user?.id === ANN), 4000, "presence across processes");
        await waitFor(async () => (await mdOf(id)).includes("process one") && (await mdOf(id)).includes("process two"), 6000, "content_json");
        a.destroy(); b.destroy();
        await i1.stop(); await i2.stop();
        const i3 = await startInstance();
        const c = await open(i3, ANN, id);
        assert.ok(c.text().includes("process one") && c.text().includes("process two"));
        c.destroy();
    });

    it("live mode switched off: no tickets, no upgrades, REST keeps working", async () => {
        const id = await newDoc("Flag off");
        const inst = await startInstance({ enabled: false }, undefined, false);
        assert.equal(await status(inst, ticket(ANN, id)), 404);
        const keep = live.liveConfig();
        void keep;
        assert.equal((await live.stopDocsLive(), live.startDocsLive({ httpServer: http.createServer(), log, config: { enabled: false } })), null);
        assert.deepEqual(await live.issueLiveTicket(WS1, ANN, sessionOf(ANN), id), { enabled: false });
        const v = (await row(id)).version;
        assert.equal((await docsSvc.saveDoc(WS1, asActor(ANN), id, { version: v, content_json: docMd.markdownToDoc("still saves") })).changed, true);
        assert.equal(docsSvc.isLiveEnabled(), false);
    });

    it("the HTTP side: GET /docs/:id says live is on, POST /docs/:id/live-ticket answers by role, foreign docs are 404, live off is { enabled: false }", async () => {
        const { default: Fastify } = await import("fastify");
        const routes = (await import("../routes/docs/index.js")).default;
        const id = await newDoc("HTTP side");
        const foreign = await newDoc("elsewhere", { ws: WS2, by: EVE });
        const inst = await startInstance();
        void inst;
        const app = Fastify();
        app.decorate("authenticate", async (request: any) => { const u = String(request.headers["x-test-user"]); request.auth = { userId: u, sessionId: sessionOf(u) }; });
        await app.register(routes);
        const call = async (method: string, url: string, user: string, ws = WS1) => app.inject({ method: method as any, url, headers: { "x-test-user": user, "x-workspace-id": ws, "content-type": "application/json" }, payload: method === "POST" ? "{}" : undefined });
        const got = (await call("GET", `/api/v1/docs/${id}`, ANN)).json();
        assert.equal(got.doc.live_enabled, true);
        const edit = (await call("POST", `/api/v1/docs/${id}/live-ticket`, BOB)).json();
        assert.deepEqual({ ok: edit.success, enabled: edit.enabled, mode: edit.mode, path: edit.path, user: edit.user }, { ok: true, enabled: true, mode: "edit", path: "/api/v1/docs/live", user: { id: BOB, name: "Bob Ray" } });
        assert.ok(ticketLib.verifyTicket(SECRET, edit.ticket));
        assert.equal((await call("POST", `/api/v1/docs/${id}/live-ticket`, CAL)).json().mode, "view");
        const missing = await call("POST", `/api/v1/docs/00000000-0000-4000-8000-000000000000/live-ticket`, ANN);
        const other = await call("POST", `/api/v1/docs/${foreign}/live-ticket`, ANN);
        assert.equal(missing.statusCode, 404);
        assert.equal(other.statusCode, 404);
        assert.deepEqual(other.json(), missing.json(), "a foreign doc looks exactly like a missing one");
        assert.equal((await call("POST", `/api/v1/docs/${id}/live-ticket`, EVE, WS1)).statusCode, 403, "not a member of the workspace");
        await live.stopDocsLive();
        assert.equal((await call("GET", `/api/v1/docs/${id}`, ANN)).json().doc.live_enabled, false);
        assert.deepEqual((await call("POST", `/api/v1/docs/${id}/live-ticket`, ANN)).json(), { success: true, enabled: false });
        await app.close();
    });

    it("memory: the room cap refuses NEW rooms (4500 live_capacity) while open rooms keep working; a freed room lets the next one in", async () => {
        const [d1, d2, d3] = [await newDoc("cap one"), await newDoc("cap two"), await newDoc("cap three")];
        const inst = await startInstance({ maxRooms: 2, roomIdleMs: 150 });
        const a = await open(inst, ANN, d1);
        const b = await open(inst, BOB, d2);
        const r = await LiveTestClient.connect(urlFor(inst, ticket(DEE, d3)));
        assert.ok(r.ok);
        const refused = (r as any).client as LiveTestClient;
        const closed = await refused.closedWithin();
        assert.deepEqual({ code: closed.code, reason: closed.reason }, { code: 4500, reason: "live_capacity" });
        assert.equal(await snapshotRows(d3), 0, "the refused doc was not even converted");
        // the people who are in stay in and keep typing
        a.type(" still typing");
        await waitFor(() => !!a.text().includes("still typing"), 2000, "own text");
        assert.equal(a.closed, null);
        assert.equal(b.closed, null);
        // a second person can still join a room that is open
        const a2 = await open(inst, DEE, d1);
        await waitFor(() => a2.text().includes("still typing"), 3000, "joined the open room");
        const stats = inst.live.stats();
        assert.deepEqual({ rooms: stats.rooms, max: stats.max_rooms, conns: stats.connections, refusedCap: stats.refused.capacity }, { rooms: 2, max: 2, conns: 3, refusedCap: 1 });
        // when a room is released, the next doc gets in
        a.destroy(); a2.destroy();
        await waitFor(() => inst.live.stats().rooms === 1, 4000, "room released");
        const c = await open(inst, DEE, d3);
        assert.ok(c.text().includes("cap three"));
        b.destroy(); c.destroy();
    });

    it("memory: over the soft limit new rooms are refused (4500 live_memory) and nobody already editing is dropped", async () => {
        const [open1, fresh] = [await newDoc("guard open"), await newDoc("guard fresh")];
        const inst = await startInstance();
        const a = await open(inst, ANN, open1);
        inst.live.manager.guard.setLimits({ softHeapMb: 1 }); // the process looks "over" from here on
        const r = await LiveTestClient.connect(urlFor(inst, ticket(BOB, fresh)));
        assert.ok(r.ok);
        const refused = (r as any).client as LiveTestClient;
        const closed = await refused.closedWithin();
        assert.deepEqual({ code: closed.code, reason: closed.reason }, { code: 4500, reason: "live_memory" });
        assert.equal(await snapshotRows(fresh), 0);
        assert.ok(inst.live.stats().over_memory_limit);
        assert.equal(inst.live.stats().refused.memory, 1);
        // the open room still takes a second editor and edits flow both ways
        const b = await open(inst, BOB, open1);
        a.type(" typed while over the limit");
        await waitFor(() => b.text().includes("over the limit"), 3000, "edit reaches the second editor");
        assert.equal(a.closed, null);
        // a refused doc is still fully usable through REST (the page falls back to autosave)
        const v = (await row(fresh)).version;
        assert.equal((await docsSvc.saveDoc(WS1, asActor(ANN), fresh, { version: v, content_json: docMd.markdownToDoc("saved through REST") })).changed, true);
        // below the limit again, the doc opens live
        inst.live.manager.guard.setLimits({ softHeapMb: 0 });
        const c = await open(inst, BOB, fresh);
        assert.ok(c.text().includes("saved through REST"));
        a.destroy(); b.destroy(); c.destroy();
    });

    it("memory: a doc above the size limit stays on autosave (4500 doc_too_large_for_live), is not converted, and its content is untouched", async () => {
        const big = await newDoc("big " + "lorem ipsum dolor sit amet ".repeat(400));
        const small = await newDoc("tiny");
        const inst = await startInstance({ maxDocBytes: 4000 });
        const before = (await row(big)).content_json;
        const r = await LiveTestClient.connect(urlFor(inst, ticket(ANN, big)));
        assert.ok(r.ok);
        const closed = await ((r as any).client as LiveTestClient).closedWithin();
        assert.deepEqual({ code: closed.code, reason: closed.reason }, { code: 4500, reason: "doc_too_large_for_live" });
        assert.equal(await snapshotRows(big), 0);
        assert.equal((await row(big)).content_json, before);
        await waitFor(() => inst.live.manager.count() === 0, 2000, "no room left behind");
        assert.equal(inst.live.stats().refused.too_large, 1);
        // an existing snapshot that has grown past the limit is refused from its recorded size, before its bytes are read
        const ok = await open(inst, ANN, small);
        ok.destroy();
        await execute(`UPDATE doc_yjs_snapshots SET byte_size = 999999 WHERE doc_id = ?`, [small]);
        await waitFor(() => inst.live.manager.count() === 0, 4000, "small room released");
        await assert.rejects(persistence.loadState(WS1, small, { maxBytes: 4000 }), (e: any) => e.name === "DocTooLargeForLive");
        const refused = await LiveTestClient.connect(urlFor(inst, ticket(ANN, small)));
        assert.ok(refused.ok);
        assert.equal((await ((refused as any).client as LiveTestClient).closedWithin()).reason, "doc_too_large_for_live");
    });

    it("memory: idle rooms are released after the idle time and the stats go back to zero", async () => {
        const id = await newDoc("idle room");
        const inst = await startInstance({ roomIdleMs: 200 });
        const a = await open(inst, ANN, id);
        assert.deepEqual({ rooms: inst.live.stats().rooms, conns: inst.live.stats().connections }, { rooms: 1, conns: 1 });
        a.destroy();
        await waitFor(() => inst.live.stats().connections === 0, 2000, "connection gone");
        assert.equal(inst.live.stats().rooms, 1, "kept briefly for a quick reconnect");
        await waitFor(() => inst.live.stats().rooms === 0, 3000, "room released");
        // everything typed is in the database before the room goes
        assert.ok(Number((await queryOne(`SELECT COUNT(*) AS n FROM doc_yjs_snapshots WHERE doc_id = ?`, [id])).n) === 1);
    });

    it("memory: a restore that needs a room this process may not open answers 503 live_busy (not a crash, nothing lost)", async () => {
        const id = await newDoc("busy restore");
        const other = await newDoc("holds the only room");
        const inst = await startInstance({ maxRooms: 1 });
        const keep = await open(inst, ANN, other);
        await docsSvc.saveVersion(WS1, asActor(ANN), id, "v");
        const [ver] = await query(`SELECT id FROM doc_versions WHERE doc_id = ? AND kind = 'manual'`, [id]);
        await execute(`UPDATE docs SET live_active_until = DATE_ADD(NOW(3), INTERVAL 60 SECOND) WHERE id = ?`, [id]); // editors elsewhere
        await assert.rejects(docsSvc.restoreVersion(WS1, asActor(ANN), id, ver.id, 1), (e: any) => e.status === 503 && e.code === "live_busy");
        await execute(`UPDATE docs SET live_active_until = NULL WHERE id = ?`, [id]);
        keep.destroy();
    });

    it("no ticket, secret or document text appears in the server logs", async () => {
        const flat = JSON.stringify(logs);
        assert.ok(!flat.includes(SECRET), "secret not logged");
        assert.ok(!/eyJ|ticket=/.test(flat), "no ticket in logs");
        assert.ok(!flat.includes("Healthy document") && !flat.includes("Ann's private notes"), "no document text in logs");
    });
});
