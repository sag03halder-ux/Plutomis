/**
 * Comms routes over the real Fastify routes and the real service, with a small in-memory stand-in for the few
 * SQL statements they use (unread math itself is proven against MariaDB in the PR notes). Guards, entity
 * resolvers, notify and realtime are observed.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const h = vi.hoisted(() => ({
    convs: [] as any[],
    members: [] as any[],
    messages: [] as any[],
    executed: [] as { sql: string; params: any[] }[],
    workspaceMembers: ["alice", "bob", "carol"],
    notified: [] as any[],
    published: [] as any[],
    activities: [] as any[],
    mentionSets: [] as any[],
    caller: { userId: "alice", role: "member" },
}));

vi.mock("@plutomis/db", () => ({
    query: vi.fn(async (sql: string, p: any[]) => {
        if (sql.includes("SELECT user_id FROM comms_members WHERE conversation_id")) return h.members.filter((m) => m.conversation_id === p[0]).map((m) => ({ user_id: m.user_id }));
        if (sql.includes("FROM comms_members WHERE conversation_id = ?")) return h.members.filter((m) => m.conversation_id === p[0]);
        if (sql.includes("FROM comms_reactions")) return [];
        if (sql.includes("FROM comms_messages m")) return h.messages.filter((m) => m.conversation_id === p[1] && !m.thread_root_id).map((m) => ({ ...m, reply_count: 0 })).reverse();
        if (sql.includes("COUNT(*) AS n FROM comms_members")) return [];
        return [];
    }),
    queryOne: vi.fn(async (sql: string, p: any[]) => {
        if (sql.includes("FROM comms_conversations WHERE id = ? AND workspace_id = ?")) return h.convs.find((c) => c.id === p[0] && c.workspace_id === p[1]) ?? null;
        if (sql.includes("FROM comms_conversations WHERE workspace_id = ? AND unique_key = ?")) return h.convs.find((c) => c.workspace_id === p[0] && c.unique_key === p[1]) ?? null;
        if (sql.includes("FROM comms_members WHERE conversation_id = ? AND workspace_id = ? AND user_id = ?")) return h.members.find((m) => m.conversation_id === p[0] && m.user_id === p[2]) ?? null;
        if (sql.includes("FROM comms_members WHERE conversation_id = ? AND user_id = ?")) return h.members.find((m) => m.conversation_id === p[0] && m.user_id === p[1]) ?? null;
        if (sql.includes("FROM comms_messages WHERE id = ? AND workspace_id = ? AND conversation_id = ?")) return h.messages.find((m) => m.id === p[0] && m.workspace_id === p[1] && m.conversation_id === p[2]) ?? null;
        if (sql.includes("FROM comms_messages WHERE id = ? AND workspace_id = ? AND conversation_id = ? AND thread_root_id IS NULL")) return h.messages.find((m) => m.id === p[0] && !m.thread_root_id) ?? null;
        if (sql.includes("ORDER BY seq DESC LIMIT 1")) return h.messages.at(-1) ?? null;
        if (sql.includes("FROM user u")) return { name: "Alice" };
        if (sql.includes("COUNT(*) AS unread_count") || sql.includes("AS unread_count FROM comms_members")) return { unread_count: 0 };
        return null;
    }),
    execute: vi.fn(async (sql: string, params: any[]) => {
        h.executed.push({ sql, params });
        if (sql.startsWith("INSERT INTO comms_conversations") || sql.startsWith("INSERT IGNORE INTO comms_conversations")) {
            const isRecord = sql.includes("'record'");
            h.convs.push(isRecord
                ? { id: params[0], workspace_id: params[1], kind: "record", unique_key: params[2], visibility: "public", parent_type: params[3], parent_id: params[4], name: null, topic: null, archived_at: null }
                : sql.includes("'dm'")
                  ? { id: params[0], workspace_id: params[1], kind: "dm", unique_key: params[2], visibility: "private", name: null, topic: null, archived_at: null }
                  : { id: params[0], workspace_id: params[1], kind: "channel", unique_key: params[2], name: params[3], topic: params[4], visibility: params[5], archived_at: null });
        } else if (sql.startsWith("INSERT INTO comms_members") || sql.startsWith("INSERT IGNORE INTO comms_members")) {
            const [conversation_id, , user_id] = params;
            if (!h.members.some((m) => m.conversation_id === conversation_id && m.user_id === user_id)) {
                h.members.push({ conversation_id, user_id, role: sql.includes("'owner'") ? "owner" : "member", last_read_seq: 0, muted: 0, notify_level: sql.includes("'all'") ? "all" : "mentions" });
            }
        } else if (sql.startsWith("INSERT INTO comms_messages")) {
            const [id, workspace_id, conversation_id, thread_root_id, author_user_id, body_md, mentions_json, agent_requested] = params;
            h.messages.push({ id, seq: h.messages.length + 1, workspace_id, conversation_id, thread_root_id, author_kind: "user", author_user_id, body_md, mentions_json, agent_requested, edited_at: null, deleted_at: null, created_at: new Date() });
            return { affectedRows: 1, insertId: h.messages.length };
        }
        return { affectedRows: 1, insertId: 0 };
    }),
}));
vi.mock("../middleware/workspace-guard.js", () => ({
    verifyWorkspaceAccess: async (req: any) => { req.workspace = { id: String(req.headers["x-workspace-id"] || "ws-1"), role: h.caller.role }; },
}));
vi.mock("../lib/workspace-role.js", () => ({
    listWorkspaceMembers: async () => h.workspaceMembers.map((user_id) => ({ user_id, role: "member" })),
    resolveWorkspaceAccess: async () => ({ role: "member", source: "table" }),
    OWNED_BY_MY_INVITEE_SQL: "",
}));
vi.mock("../lib/entity-resolvers.js", async (orig) => {
    const real: any = await orig();
    return {
        ...real,
        registerEntityResolver: () => {},
        tableEntityResolver: () => async () => new Set(),
        assertEntitiesInWorkspace: async (workspaceId: string, refs: any[]) => {
            for (const r of refs) {
                if (r.type === "task") throw new real.EntityRefError("unsupported_entity_type", "Entity type task cannot be linked yet");
                const ok = r.type === "user" ? h.workspaceMembers.includes(r.id) : workspaceId === "ws-1" && ["camp-1", "lead-1"].includes(r.id);
                if (!ok) throw new real.EntityRefError("foreign_entity", `That ${r.type} does not exist in this workspace`);
            }
        },
    };
});
vi.mock("../services/entity-links.service.js", () => ({ replaceMentions: async (_db: any, input: any) => { h.mentionSets.push(input); return { added: 0, removed: 0, total: 0 }; } }));
vi.mock("../services/activity.service.js", () => ({ recordActivity: async (_db: any, input: any) => { h.activities.push(input); return { id: "a", created: true }; } }));
vi.mock("../services/notify.service.js", () => ({ notify: async (_db: any, input: any) => { h.notified.push(input); return { success: true }; } }));
vi.mock("../services/realtime.service.js", () => ({ publish: async (ws: string, event: any) => { h.published.push({ ws, ...event }); return true; } }));

describe("comms routes", () => {
    let app: any;
    const call = (method: string, url: string, payload?: any, ws = "ws-1") =>
        app.inject({ method, url, payload, headers: { "x-workspace-id": ws } });
    const as = (userId: string, role = "member") => { h.caller = { userId, role }; };

    beforeAll(async () => {
        app = Fastify();
        app.decorateRequest("auth", null);
        app.decorate("authenticate", async (req: any) => { req.auth = { userId: h.caller.userId }; });
        await app.register((await import("../routes/comms/index.js")).default);
        await app.ready();
    });
    afterAll(async () => { await app.close(); });
    beforeEach(() => {
        for (const k of ["convs", "members", "messages", "executed", "notified", "published", "activities", "mentionSets"] as const) (h as any)[k].length = 0;
        as("alice", "owner");
    });

    const channel = async (body: any = { name: "General" }) => (await call("POST", "/api/v1/comms/conversations", body)).json().data;

    it("creates a channel, normalises the name, publishes a signal and answers { success, data }", async () => {
        const res = await call("POST", "/api/v1/comms/conversations", { name: "#Sales Team", member_ids: ["bob"] });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ success: true, data: { kind: "channel", name: "sales-team", visibility: "public", member_count: 2 } });
        expect(h.members.map((m) => m.user_id).sort()).toEqual(["alice", "bob"]);
        expect(h.published[0]).toMatchObject({ ws: "ws-1", type: "channel.changed", reason: "created" });
        expect(h.notified.map((n) => [n.user_id, n.type])).toEqual([["bob", "channel_invite"]]);
    });

    it("rejects bad input and people who are not in the workspace", async () => {
        expect((await call("POST", "/api/v1/comms/conversations", { name: "bad name!" })).json().error.code).toBe("invalid_name");
        expect((await call("POST", "/api/v1/comms/conversations", {})).statusCode).toBe(400);
        const res = await call("POST", "/api/v1/comms/conversations", { name: "x", member_ids: ["mallory"] });
        expect(res.statusCode).toBe(400);
        expect(res.json().error.code).toBe("invalid_member");
        expect((await call("POST", "/api/v1/comms/dm", { user_ids: ["mallory"] })).json().error.code).toBe("invalid_member");
    });

    it("answers the same 404 for a missing id, another workspace's id and a private channel you are not in", async () => {
        const priv = await channel({ name: "secret", visibility: "private", member_ids: ["bob"] });
        as("carol");
        const privateForCarol = await call("GET", `/api/v1/comms/conversations/${priv.id}/messages`);
        const missing = await call("GET", "/api/v1/comms/conversations/does-not-exist/messages");
        as("alice", "owner");
        const foreignWorkspace = await call("GET", `/api/v1/comms/conversations/${priv.id}/messages`, undefined, "ws-2");
        for (const res of [privateForCarol, missing, foreignWorkspace]) {
            expect(res.statusCode).toBe(404);
            expect(res.json()).toEqual({ success: false, error: { code: "not_found", message: "Conversation not found" } });
        }
        as("carol");
        expect((await call("POST", `/api/v1/comms/conversations/${priv.id}/join`)).statusCode).toBe(404);
        expect((await call("POST", `/api/v1/comms/conversations/${priv.id}/messages`, { body_md: "hi" })).statusCode).toBe(404);
        expect((await call("POST", `/api/v1/comms/conversations/${priv.id}/read`, {})).statusCode).toBe(404);
        // members can read it
        as("bob");
        expect((await call("GET", `/api/v1/comms/conversations/${priv.id}/messages`)).statusCode).toBe(200);
    });

    it("lets anyone read a public channel but requires joining to post", async () => {
        const pub = await channel();
        as("carol");
        expect((await call("GET", `/api/v1/comms/conversations/${pub.id}/messages`)).statusCode).toBe(200);
        const denied = await call("POST", `/api/v1/comms/conversations/${pub.id}/messages`, { body_md: "hi" });
        expect(denied.statusCode).toBe(403);
        expect(denied.json().error.code).toBe("join_required");
        expect((await call("POST", `/api/v1/comms/conversations/${pub.id}/join`)).statusCode).toBe(200);
        expect((await call("POST", `/api/v1/comms/conversations/${pub.id}/messages`, { body_md: "hi" })).statusCode).toBe(200);
    });

    it("notifies mentioned people (never the author), stores the links and publishes message.created", async () => {
        const pub = await channel({ name: "general", member_ids: ["bob", "carol"] });
        h.published.length = 0;
        h.notified.length = 0;
        const res = await call("POST", `/api/v1/comms/conversations/${pub.id}/messages`, {
            body_md: "ping [Bob](gp:user/bob) and [me](gp:user/alice) about [C](gp:campaign/camp-1)",
        });
        expect(res.statusCode).toBe(200);
        expect(h.notified.map((n) => [n.user_id, n.type])).toEqual([["bob", "mention"]]);
        expect(h.notified[0].action_url).toMatch(/^\/messages\/.+\?m=/);
        expect(h.mentionSets[0]).toMatchObject({ workspace_id: "ws-1", from: { type: "message" }, actor: { type: "user", id: "alice" } });
        expect(h.mentionSets[0].refs.map((r: any) => `${r.type}/${r.id}`).sort()).toEqual(["campaign/camp-1", "user/alice", "user/bob"]);
        expect(h.published).toContainEqual(expect.objectContaining({ ws: "ws-1", type: "message.created", conversation_id: pub.id, audience: null }));
    });

    it("rejects mentions of strangers, of other workspaces' records and of people outside a private conversation", async () => {
        const pub = await channel();
        const post = (id: string, body_md: string) => call("POST", `/api/v1/comms/conversations/${id}/messages`, { body_md });
        expect((await post(pub.id, "[M](gp:user/mallory)")).json().error.code).toBe("invalid_mention");
        expect((await post(pub.id, "[X](gp:campaign/camp-of-ws-2)")).json().error.code).toBe("invalid_mention");
        const priv = await channel({ name: "priv", visibility: "private" });
        expect((await post(priv.id, "[C](gp:user/carol)")).json().error.code).toBe("mention_not_in_conversation");
        expect(h.notified).toHaveLength(0);
    });

    it("private channel events go only to its members; DMs reuse one conversation and notify once per unread run", async () => {
        const priv = await channel({ name: "priv", visibility: "private", member_ids: ["bob"] });
        expect(h.published.find((e) => e.conversation_id === priv.id)?.audience.sort()).toEqual(["alice", "bob"]);
        const dm1 = (await call("POST", "/api/v1/comms/dm", { user_ids: ["bob"] })).json().data;
        const dm2 = (await call("POST", "/api/v1/comms/dm", { user_ids: ["bob"] })).json().data;
        expect(dm1.created).toBe(true);
        expect(dm2.created).toBe(false);
        expect(dm2.conversation.id).toBe(dm1.conversation.id);
        h.notified.length = 0;
        await call("POST", `/api/v1/comms/conversations/${dm1.conversation.id}/messages`, { body_md: "hello" });
        expect(h.notified.map((n) => [n.user_id, n.type])).toEqual([["bob", "message"]]);
        expect(h.published.at(-1)).toMatchObject({ type: "message.created", kind: "dm" });
    });

    it("only the author edits; deleting is for the author or a workspace admin", async () => {
        const pub = await channel({ name: "general", member_ids: ["bob"] });
        const msg = (await call("POST", `/api/v1/comms/conversations/${pub.id}/messages`, { body_md: "mine" })).json().data;
        as("bob");
        expect((await call("PATCH", `/api/v1/comms/conversations/${pub.id}/messages/${msg.id}`, { body_md: "hacked" })).json().error.code).toBe("not_author");
        expect((await call("DELETE", `/api/v1/comms/conversations/${pub.id}/messages/${msg.id}`)).statusCode).toBe(403);
        as("carol", "admin");
        expect((await call("DELETE", `/api/v1/comms/conversations/${pub.id}/messages/${msg.id}`)).statusCode).toBe(200);
        expect(h.executed.some((e) => e.sql.includes("SET deleted_at = NOW(3), body_md = ''"))).toBe(true);
    });

    it("mark read only ever moves the pointer forward and cannot pass the newest message", async () => {
        const pub = await channel({ name: "general" });
        await call("POST", `/api/v1/comms/conversations/${pub.id}/messages`, { body_md: "one" });
        h.executed.length = 0;
        const res = await call("POST", `/api/v1/comms/conversations/${pub.id}/read`, { upto_seq: 999 });
        expect(res.statusCode).toBe(200);
        const update = h.executed.find((e) => e.sql.includes("UPDATE comms_members SET last_read_message_id"))!;
        expect(update.sql).toContain("GREATEST(last_read_seq, ?)");
        expect(update.params[0]).toBe(1); // clamped to the latest seq
        h.executed.length = 0;
        await call("POST", `/api/v1/comms/conversations/${pub.id}/read`, { upto_seq: 0 });
        expect(h.executed.find((e) => e.sql.includes("GREATEST"))!.params[2]).toBe(0); // GREATEST keeps the old pointer
    });

    describe("comments on records", () => {
        it("404s for a record outside the workspace or missing, 400 for types without a resolver, and never creates a thread then", async () => {
            for (const [type, id, status] of [["campaign", "camp-of-ws-2", 404], ["campaign", "nope", 404], ["task", "t-1", 400], ["user", "bob", 400], ["bogus", "x", 400]] as const) {
                expect((await call("GET", `/api/v1/comms/record/${type}/${id}`)).statusCode).toBe(status);
                expect((await call("POST", `/api/v1/comms/record/${type}/${id}`, { body_md: "hi" })).statusCode).toBe(status);
            }
            expect(h.convs).toHaveLength(0);
            expect((await call("GET", "/api/v1/comms/record/campaign/camp-1", undefined, "ws-2")).statusCode).toBe(404);
        });

        it("creates the thread on first comment, records activity and the @agent placeholder, signals comment.changed", async () => {
            const empty = (await call("GET", "/api/v1/comms/record/campaign/camp-1")).json().data;
            expect(empty).toMatchObject({ conversation_id: null, messages: [], total: 0 });
            const res = await call("POST", "/api/v1/comms/record/campaign/camp-1", { body_md: "@agent summarise, cc [Bob](gp:user/bob)" });
            expect(res.statusCode).toBe(200);
            const { conversation_id, message } = res.json().data;
            expect(message.agent_requested).toBe(true);
            expect(h.convs[0]).toMatchObject({ kind: "record", parent_type: "campaign", parent_id: "camp-1", unique_key: "r:campaign:camp-1" });
            expect(h.activities.map((a) => [a.action, a.actor_type])).toEqual([["note_added", "user"], ["agent_proposed", "agent"]]);
            expect(h.activities[1]).toMatchObject({ on_behalf_of_user_id: "alice", entity: { type: "campaign", id: "camp-1" }, payload: { status: "requested" } });
            expect(h.notified).toEqual([expect.objectContaining({ user_id: "bob", type: "mention", entity_type: "campaign", entity_id: "camp-1" })]);
            expect(h.published).toContainEqual(expect.objectContaining({ type: "comment.changed", parent_type: "campaign", parent_id: "camp-1", conversation_id }));
            const listed = (await call("GET", "/api/v1/comms/record/campaign/camp-1")).json().data;
            expect(listed.conversation_id).toBe(conversation_id);
        });
    });
});
