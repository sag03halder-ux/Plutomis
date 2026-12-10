/**
 * Real-database checks for the Message Library routes (migration 58): versions are appended on a changed save and not on a default
 * switch, restore writes the old text back as a new version, set-default leaves exactly one default per type, usage and performance
 * (recorded steps, text matches, campaign totals), and tenancy (a foreign template is the same 404 as a missing one).
 *
 * Skipped unless R6R7_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with migrations applied through 58. It writes rows into
 * workspaces named tl-ws-a and tl-ws-b: never point it at a real database.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const URL_ = process.env.R6R7_TEST_DATABASE_URL;

describe.skipIf(!URL_)("Message Library on a real database", () => {
    let execute: any, queryOne: any, query: any, closePool: any, app: any;
    const WS = "tl-ws-a";
    const WS2 = "tl-ws-b";
    const as = (u: string, ws = WS) => ({ "x-test-user": u, "x-workspace-id": ws });
    const call = (method: string, url: string, body?: any, headers = as("tl-admin")) =>
        app.inject({ method, url, headers: { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, payload: body === undefined ? undefined : JSON.stringify(body) });
    const json = (res: any) => JSON.parse(res.body);
    const create = async (over: any = {}, headers = as("tl-admin")) => json(await call("POST", "/api/v1/message-templates", { name: "Alpha", type: "connection_request", message: "Hi {{first_name}}, loved your post", workspace_id: WS, ...over }, headers)).data;

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, queryOne, query, closePool } = (await import("@plutomis/db")) as any);
        for (const [id, owner] of [[WS, "tl-admin"], [WS2, "tl-admin2"]]) await execute(`INSERT IGNORE INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [id, id, owner]);
        for (const [ws, u, role] of [[WS, "tl-admin", "admin"], [WS, "tl-viewer", "viewer"], [WS2, "tl-admin2", "admin"]]) await execute(`INSERT IGNORE INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, ?, 'api')`, [ws, u, role]);
        await execute(`INSERT IGNORE INTO \`user\` (id, name, email) VALUES ('tl-admin', 'Tess Admin', 'tl-admin@example.com')`);
        const Fastify = (await import("fastify")).default;
        const routes = (await import("../routes/message-templates/index.js")).default;
        app = Fastify();
        app.decorate("authenticate", async (request: any, reply: any) => {
            const u = request.headers["x-test-user"];
            if (!u) return reply.code(401).send({ success: false });
            request.auth = { userId: String(u) };
        });
        await app.register(routes);
        await app.ready();
    });
    afterAll(async () => {
        await execute(`DELETE FROM template_usage WHERE workspace_id IN (?, ?)`, [WS, WS2]);
        await execute(`DELETE FROM template_versions WHERE workspace_id IN (?, ?)`, [WS, WS2]);
        await execute(`DELETE FROM message_templates WHERE workspace_id IN (?, ?)`, [WS, WS2]);
        await execute(`DELETE FROM campaigns WHERE workspace_id IN (?, ?)`, [WS, WS2]);
        await app?.close();
        await closePool?.();
    });

    it("a new template starts at version 1; a changed save appends a version; a default switch does not", async () => {
        const t = await create();
        expect(t.current_version).toBe(1);
        const v1 = json(await call("GET", `/api/v1/message-templates/${t.id}/versions`)).data;
        expect(v1).toHaveLength(1);
        expect(v1[0]).toMatchObject({ version: 1, message: "Hi {{first_name}}, loved your post", created_by_name: "Tess Admin" });
        const edited = json(await call("PUT", `/api/v1/message-templates/${t.id}`, { message: "Hello {{first_name}}" })).data;
        expect(edited.current_version).toBe(2);
        await call("PUT", `/api/v1/message-templates/${t.id}`, { is_default: true });
        const same = json(await call("PUT", `/api/v1/message-templates/${t.id}`, { message: "Hello {{first_name}}" })).data;
        expect(same.current_version).toBe(2);
        const list = json(await call("GET", `/api/v1/message-templates/${t.id}/versions`)).data;
        expect(list.map((v: any) => v.version)).toEqual([2, 1]);
        expect(list[0].message).toBe("Hello {{first_name}}");
    });

    it("restore writes an old version back as a new version and keeps the history", async () => {
        const t = await create({ message: "first text" });
        await call("PUT", `/api/v1/message-templates/${t.id}`, { message: "second text", name: "Renamed" });
        const res = await call("POST", `/api/v1/message-templates/${t.id}/versions/1/restore`);
        expect(res.statusCode).toBe(200);
        expect(json(res).data).toMatchObject({ message: "first text", name: "Alpha", current_version: 3, restored_version: 1, new_version: 3 });
        const versions = json(await call("GET", `/api/v1/message-templates/${t.id}/versions`)).data;
        expect(versions.map((v: any) => [v.version, v.restored_from])).toEqual([[3, 1], [2, null], [1, null]]);
        const now = json(await call("GET", `/api/v1/message-templates/${t.id}`)).data;
        expect(now).toMatchObject({ message: "first text", name: "Alpha", current_version: 3 });
        expect((await call("POST", `/api/v1/message-templates/${t.id}/versions/9/restore`)).statusCode).toBe(404);
        expect((await call("POST", `/api/v1/message-templates/${t.id}/versions/1/restore`, undefined, as("tl-viewer"))).statusCode).toBe(403);
    });

    it("deleting a template removes its versions and usage and nothing of anyone else's", async () => {
        const t = await create({ name: "To delete" });
        const keep = await create({ name: "To keep" });
        const camp = randomUUID();
        await execute(`INSERT INTO campaigns (id, workspace_id, name, status, created_at, updated_at) VALUES (?, ?, 'C', 'draft', NOW(3), NOW(3))`, [camp, WS]);
        await call("POST", `/api/v1/message-templates/${t.id}/usage`, { campaign_id: camp, step_key: "inmail" });
        expect((await call("DELETE", `/api/v1/message-templates/${t.id}`)).statusCode).toBe(200);
        const left = async (table: string, id: string) => Number((await queryOne(`SELECT COUNT(*) AS n FROM ${table} WHERE template_id = ?`, [id])).n);
        expect([await left("template_versions", t.id), await left("template_usage", t.id), await left("template_versions", keep.id)]).toEqual([0, 0, 1]);
    });

    it("set-default leaves exactly one default of the type in this workspace and touches no other type or workspace", async () => {
        const a = await create({ name: "A", type: "follow_up", is_default: true });
        const b = await create({ name: "B", type: "follow_up" });
        const other = await create({ name: "C", type: "sales", is_default: true });
        const theirs = await create({ name: "D", type: "follow_up", workspace_id: WS2, is_default: true }, as("tl-admin2", WS2));
        const res = await call("POST", `/api/v1/message-templates/${b.id}/set-default`);
        expect(res.statusCode).toBe(200);
        const state = async (id: string) => Boolean((await queryOne("SELECT is_default AS d FROM message_templates WHERE id = ?", [id])).d);
        expect([await state(a.id), await state(b.id), await state(other.id), await state(theirs.id)]).toEqual([false, true, true, true]);
    });

    it("answers a foreign template and a missing one with the same 404 on every new route", async () => {
        const theirs = await create({ name: "Theirs", workspace_id: WS2 }, as("tl-admin2", WS2));
        const missing = randomUUID();
        for (const [method, path, body] of [
            ["GET", "versions"], ["POST", "versions/1/restore"], ["GET", "performance"], ["POST", "usage", { campaign_id: randomUUID(), step_key: "connection_note" }], ["POST", "set-default"],
        ] as any[]) {
            const foreign = await call(method, `/api/v1/message-templates/${theirs.id}/${path}`, body);
            const gone = await call(method, `/api/v1/message-templates/${missing}/${path}`, body);
            expect([method, path, foreign.statusCode, foreign.body]).toEqual([method, path, 404, gone.body]);
            expect(gone.statusCode).toBe(404);
        }
    });

    it("performance lists campaigns that use the text, recorded or matched, with campaign-level totals and the honest caveat", async () => {
        const t = await create({ message: "Quick question about {{company}}" });
        const matched = randomUUID();
        const recorded = randomUUID();
        const unrelated = randomUUID();
        const foreign = randomUUID();
        await execute(
            `INSERT INTO campaigns (id, workspace_id, name, status, message_template, follow_up_messages, sent_count, accepted_count, messages_sent_count, replies_received_count, created_at, updated_at) VALUES
             (?, ?, 'Matches by text', 'active', '<p>Quick question about {{company}}</p>', NULL, 40, 10, 5, 2, NOW(3), NOW(3)),
             (?, ?, 'Recorded step', 'paused', 'something else', '[{"message":"x"}]', 10, 3, 1, 1, NOW(3), NOW(3)),
             (?, ?, 'Unrelated', 'active', 'nothing alike', NULL, 99, 99, 99, 99, NOW(3), NOW(3)),
             (?, ?, 'Foreign copy', 'active', 'Quick question about {{company}}', NULL, 500, 5, 5, 5, NOW(3), NOW(3))`,
            [matched, WS, recorded, WS, unrelated, WS, foreign, WS2],
        );
        expect((await call("POST", `/api/v1/message-templates/${t.id}/usage`, { campaign_id: recorded, step_key: "follow_up" })).statusCode).toBe(200);
        // a campaign of another workspace cannot be recorded
        expect((await call("POST", `/api/v1/message-templates/${t.id}/usage`, { campaign_id: foreign, step_key: "follow_up" })).statusCode).toBe(404);
        expect((await call("POST", `/api/v1/message-templates/${t.id}/usage`, { campaign_id: recorded })).statusCode).toBe(400);
        const perf = json(await call("GET", `/api/v1/message-templates/${t.id}/performance`)).data;
        expect(perf.used_in.map((u: any) => [u.name, u.via, u.steps]).sort()).toEqual([["Matches by text", "text_match", ["connection_note"]], ["Recorded step", "recorded", ["follow_up"]]]);
        expect(perf.totals).toEqual({ campaigns: 2, sent: 50, accepted: 13, messages: 6, replies: 3 });
        expect(perf).toMatchObject({ scope: "campaign", per_send_tracking: false, current_version: 1 });
        expect(perf.note).toContain("not of this template alone");
        // recording the same step again updates it instead of adding a second row
        await call("POST", `/api/v1/message-templates/${t.id}/usage`, { campaign_id: recorded, step_key: "follow_up" });
        expect(Number((await queryOne("SELECT COUNT(*) AS n FROM template_usage WHERE workspace_id = ?", [WS])).n)).toBe(1);
    });

    it("the migration gives every pre-existing template a version 1 and can be run again without adding more", async () => {
        const id = randomUUID();
        await execute(`INSERT INTO message_templates (id, workspace_id, name, type, message, created_at, updated_at) VALUES (?, ?, 'Legacy', 'follow_up', 'old text', NOW(3), NOW(3))`, [id, WS]);
        const sql = (await import("node:fs")).readFileSync(new URL("../../../../infra/database/58-people-library.sql", import.meta.url), "utf8");
        const mysql = await import("mysql2/promise");
        const conn = await mysql.createConnection({ uri: URL_!, multipleStatements: true });
        try {
            await conn.query(sql);
            await conn.query(sql);
        } finally {
            await conn.end();
        }
        const versions = await query("SELECT version, message FROM template_versions WHERE template_id = ?", [id]);
        expect(versions).toEqual([{ version: 1, message: "old text" }]);
    });
});
