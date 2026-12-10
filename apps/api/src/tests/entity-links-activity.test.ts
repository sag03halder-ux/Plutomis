/**
 * Shared layer services (migration 35): every statement is scoped by workspace_id, ids from another workspace or of
 * a type with no resolver are rejected before anything is written, and record() is idempotent. DB is mocked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryOne: vi.fn(), query: vi.fn(), execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, query: mocks.query, execute: mocks.execute, getPool: vi.fn(() => ({})) }));

import { linkEntities, listBacklinks, replaceMentions, unlinkEntities } from "../services/entity-links.service.js";
import { listActivityForEntity, recordActivity } from "../services/activity.service.js";
import { assertEntitiesInWorkspace, hasEntityResolver, registerEntityResolver, tableEntityResolver } from "../lib/entity-resolvers.js";

const WS = "ws-1";
const OTHER = "ws-2";

/** leads/campaigns known in WS; users known in WS; everything else not found. */
function seedWorld() {
    mocks.query.mockReset().mockImplementation(async (sql: string, params: any[]) => {
        if (sql.startsWith("SELECT id FROM leads")) {
            expect(params[0]).toBe(WS);
            return params.slice(1).filter((id: string) => id === "lead-1" || id === "lead-2").map((id: string) => ({ id }));
        }
        if (sql.startsWith("SELECT id FROM campaigns")) {
            return params[0] === WS ? params.slice(1).filter((id: string) => id === "camp-1").map((id: string) => ({ id })) : [];
        }
        if (sql.includes("FROM workspace_members")) return [{ user_id: "user-1", role: "member" }];
        if (sql.includes("UNION ALL")) return [];
        if (sql.includes("FROM entity_links") && sql.includes("kind = 'mention'")) return world.mentions;
        return [];
    });
}
const world: { mentions: { to_type: string; to_id: string }[] } = { mentions: [] };

beforeEach(() => {
    world.mentions = [];
    seedWorld();
    mocks.queryOne.mockReset().mockResolvedValue(null);
    mocks.execute.mockReset().mockResolvedValue({ affectedRows: 1 });
});

const sqlOf = (call: any[]) => call[0] as string;

describe("entity resolvers", () => {
    it("rejects a foreign id, an unknown id, a malformed id, an unknown type and a type with no resolver", async () => {
        await expect(assertEntitiesInWorkspace(WS, [{ type: "lead", id: "lead-1" }])).resolves.toBeUndefined();
        await expect(assertEntitiesInWorkspace(OTHER, [{ type: "campaign", id: "camp-1" }])).rejects.toMatchObject({ code: "foreign_entity" });
        await expect(assertEntitiesInWorkspace(WS, [{ type: "lead", id: "nope" }])).rejects.toMatchObject({ code: "foreign_entity" });
        await expect(assertEntitiesInWorkspace(WS, [{ type: "lead", id: "a b" }])).rejects.toMatchObject({ code: "invalid_entity" });
        await expect(assertEntitiesInWorkspace(WS, [{ type: "bogus" as any, id: "x" }])).rejects.toMatchObject({ code: "invalid_entity" });
        await expect(assertEntitiesInWorkspace(WS, [{ type: "task", id: "t1" }])).rejects.toMatchObject({ code: "unsupported_entity_type" });
        expect(hasEntityResolver("task")).toBe(false);
    });

    it("a user is only linkable when they can open the workspace", async () => {
        await expect(assertEntitiesInWorkspace(WS, [{ type: "user", id: "user-1" }])).resolves.toBeUndefined();
        await expect(assertEntitiesInWorkspace(WS, [{ type: "user", id: "stranger" }])).rejects.toMatchObject({ code: "foreign_entity" });
    });

    it("a feature can register its type", async () => {
        registerEntityResolver("canvas", tableEntityResolver("canvases"));
        expect(hasEntityResolver("canvas")).toBe(true);
    });
});

describe("linkEntities / unlinkEntities", () => {
    const base = { workspace_id: WS, from: { type: "lead" as const, id: "lead-1" }, to: { type: "campaign" as const, id: "camp-1" }, kind: "association" as const };

    it("inserts with workspace_id, idempotently (INSERT IGNORE)", async () => {
        const res = await linkEntities(null, { ...base, actor: { type: "user", id: "user-1" } });
        expect(res).toEqual({ created: true });
        const call = mocks.execute.mock.calls[0];
        expect(sqlOf(call)).toContain("INSERT IGNORE INTO entity_links");
        expect(call[1]).toContain(WS);
        mocks.execute.mockResolvedValue({ affectedRows: 0 });
        expect(await linkEntities(null, base)).toEqual({ created: false });
    });

    it("writes nothing when either end is foreign, unsupported, a self link or the kind is unknown", async () => {
        await expect(linkEntities(null, { ...base, to: { type: "campaign", id: "camp-other" } })).rejects.toMatchObject({ code: "foreign_entity" });
        await expect(linkEntities(null, { ...base, to: { type: "task", id: "t1" } })).rejects.toMatchObject({ code: "unsupported_entity_type" });
        await expect(linkEntities(null, { ...base, to: base.from })).rejects.toThrow(/itself/);
        await expect(linkEntities(null, { ...base, kind: "owns" as any })).rejects.toThrow(/kind/);
        expect(mocks.execute).not.toHaveBeenCalled();
    });

    it("unlink deletes inside the workspace only", async () => {
        const res = await unlinkEntities(null, base);
        expect(res).toEqual({ removed: 1 });
        const call = mocks.execute.mock.calls[0];
        expect(sqlOf(call)).toContain("WHERE workspace_id = ?");
        expect(call[1][0]).toBe(WS);
    });
});

describe("replaceMentions", () => {
    const from = { type: "lead" as const, id: "lead-1" };

    it("adds new mentions, removes stale ones, leaves other kinds alone, ignores self and duplicates", async () => {
        world.mentions = [{ to_type: "campaign", to_id: "camp-1" }, { to_type: "lead", to_id: "lead-2" }];
        const res = await replaceMentions(null, {
            workspace_id: WS,
            from,
            refs: [{ type: "lead", id: "lead-2" }, { type: "lead", id: "lead-2" }, { type: "user", id: "user-1" }, from],
        });
        expect(res).toEqual({ added: 1, removed: 1, total: 2 });
        const sqls = mocks.execute.mock.calls.map(sqlOf);
        expect(sqls[0]).toContain("INSERT IGNORE INTO entity_links");
        expect(sqls[0]).toContain("'mention'");
        expect(sqls[1]).toContain("DELETE FROM entity_links");
        expect(sqls[1]).toContain("kind = 'mention'");
        // inserts come before deletes so the set is never momentarily empty
        expect(sqls.findIndex((s) => s.startsWith("DELETE"))).toBeGreaterThan(sqls.findLastIndex((s) => s.includes("INSERT IGNORE")));
        for (const call of mocks.execute.mock.calls) expect(call[1]).toContain(WS);
    });

    it("an empty set clears the mentions", async () => {
        world.mentions = [{ to_type: "lead", to_id: "lead-2" }];
        const res = await replaceMentions(null, { workspace_id: WS, from, refs: [] });
        expect(res).toEqual({ added: 0, removed: 1, total: 0 });
    });

    it("one foreign reference rejects the whole save before anything is written", async () => {
        world.mentions = [{ to_type: "lead", to_id: "lead-2" }];
        await expect(
            replaceMentions(null, { workspace_id: WS, from, refs: [{ type: "lead", id: "lead-2" }, { type: "campaign", id: "camp-other" }] }),
        ).rejects.toMatchObject({ code: "foreign_entity" });
        expect(mocks.execute).not.toHaveBeenCalled();
    });

    it("rejects a source object that is not in the workspace", async () => {
        await expect(replaceMentions(null, { workspace_id: WS, from: { type: "lead", id: "other" }, refs: [] })).rejects.toMatchObject({ code: "foreign_entity" });
    });
});

describe("listBacklinks", () => {
    it("is scoped to the workspace and the target, capped, and kind-filterable", async () => {
        await listBacklinks(null, { workspace_id: WS, to: { type: "lead", id: "lead-1" }, kind: "mention", limit: 5000 });
        const [sql, params] = mocks.query.mock.calls.at(-1)!;
        expect(sql).toContain("WHERE workspace_id = ? AND to_type = ? AND to_id = ? AND kind = ?");
        expect(params).toEqual([WS, "lead", "lead-1", "mention", 200]);
        await expect(listBacklinks(null, { workspace_id: WS, to: { type: "lead", id: "x" }, kind: "bad" as any })).rejects.toThrow();
        await expect(listBacklinks(null, { workspace_id: "", to: { type: "lead", id: "x" } })).rejects.toThrow();
    });
});

describe("recordActivity", () => {
    const event = {
        workspace_id: WS,
        actor_type: "user" as const,
        actor_id: "user-1",
        entity: { type: "lead" as const, id: "lead-1" },
        also: [{ type: "campaign" as const, id: "camp-1" }],
        action: "lead_replied",
        payload: { snippet: "hi" },
        source: "chat_webhook",
        source_ref: "msg-1",
    };

    it("inserts the event and attaches the primary and related objects, all with workspace_id", async () => {
        const res = await recordActivity(null, event);
        expect(res.created).toBe(true);
        const calls = mocks.execute.mock.calls;
        expect(sqlOf(calls[0])).toContain("INSERT IGNORE INTO activity_events");
        expect(calls[0][1]).toContain(WS);
        const links = calls.filter((c) => sqlOf(c).includes("activity_event_entities"));
        expect(links.map((c) => `${c[1][2]}/${c[1][3]}`)).toEqual(["lead/lead-1", "campaign/camp-1"]);
        for (const c of links) expect(c[1][1]).toBe(WS);
    });

    it("a replay returns the first event's id and creates nothing new", async () => {
        mocks.execute.mockImplementation(async (sql: string) => ({ affectedRows: sql.includes("INTO activity_events") ? 0 : 0 }));
        mocks.queryOne.mockResolvedValue({ id: "first-id" });
        const res = await recordActivity(null, event);
        expect(res).toEqual({ id: "first-id", created: false });
        const [sql, params] = mocks.queryOne.mock.calls[0];
        expect(sql).toContain("workspace_id = ? AND source = ? AND source_ref = ?");
        expect(params).toEqual([WS, "chat_webhook", "msg-1"]);
        // the attach statements run again with the first id (they are INSERT IGNORE), completing a half-written event
        expect(mocks.execute.mock.calls.filter((c) => sqlOf(c).includes("activity_event_entities")).every((c) => c[1][0] === "first-id")).toBe(true);
    });

    it("rejects bad input before writing", async () => {
        const bad = [
            { ...event, action: "exploded" },
            { ...event, actor_type: "robot" as any },
            { ...event, actor_type: "agent" as const, actor_id: "agent" }, // no on_behalf_of_user_id
            { ...event, actor_type: "user" as const, actor_id: null },
            { ...event, source: "" },
            { ...event, source_ref: "" },
            { ...event, occurred_at: "not a date" },
            { ...event, payload: { big: "x".repeat(9000) } },
            { ...event, also: Array.from({ length: 21 }, () => ({ type: "lead" as const, id: "lead-1" })) },
        ];
        for (const b of bad) await expect(recordActivity(null, b)).rejects.toThrow();
        expect(mocks.execute).not.toHaveBeenCalled();
    });

    it("rejects a foreign or unsupported object", async () => {
        await expect(recordActivity(null, { ...event, entity: { type: "lead", id: "other-tenant" } })).rejects.toMatchObject({ code: "foreign_entity" });
        await expect(recordActivity(null, { ...event, also: [{ type: "task", id: "t1" }] })).rejects.toMatchObject({ code: "unsupported_entity_type" });
        expect(mocks.execute).not.toHaveBeenCalled();
    });

    it("accepts an agent event that names the user it acts for", async () => {
        await expect(recordActivity(null, { ...event, actor_type: "agent", actor_id: "plutomis-agent", on_behalf_of_user_id: "user-1" })).resolves.toMatchObject({ created: true });
    });
});

describe("listActivityForEntity", () => {
    it("queries through the junction table, scoped by workspace on both tables, and parses payloads", async () => {
        mocks.query.mockImplementation(async () => [
            { id: "e1", actor_type: "system", actor_id: null, on_behalf_of_user_id: null, entity_type: "lead", entity_id: "lead-1", action: "created", payload_json: '{"a":1}', occurred_at: new Date(), source: "s" },
            { id: "e2", actor_type: "system", actor_id: null, on_behalf_of_user_id: null, entity_type: "lead", entity_id: "lead-1", action: "updated", payload_json: "{broken", occurred_at: new Date(), source: "s" },
        ]);
        const events = await listActivityForEntity(null, { workspace_id: WS, entity: { type: "lead", id: "lead-1" }, actions: ["created", "updated"], before: "2026-01-01T00:00:00Z", limit: 9999 });
        expect(events.map((e) => e.payload)).toEqual([{ a: 1 }, null]);
        expect(events[0]).not.toHaveProperty("payload_json");
        const [sql, params] = mocks.query.mock.calls.at(-1)!;
        expect(sql).toContain("ee.workspace_id = ?");
        expect(sql).toContain("e.workspace_id = ee.workspace_id");
        expect(params[0]).toBe(WS);
        expect(params.at(-1)).toBe(200);
        await expect(listActivityForEntity(null, { workspace_id: WS, entity: { type: "lead", id: "x" }, actions: ["nope"] })).rejects.toThrow();
    });
});
