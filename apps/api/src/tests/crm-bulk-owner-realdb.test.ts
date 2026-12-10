/**
 * Real-database check of the bulk owner change on CRM People (redesign R6): who may do it, that only changed people are written and
 * get an activity entry, that a non member owner and a foreign or hidden person answer the same 404, and that nothing is half applied.
 *
 * Skipped unless R6R7_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with migrations applied. It writes rows into workspaces
 * named bo-ws-a and bo-ws-b: never point it at a real database.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const URL_ = process.env.R6R7_TEST_DATABASE_URL;

describe.skipIf(!URL_)("Bulk owner on a real database", () => {
    let execute: any, query: any, closePool: any, svc: any;
    const WS = "bo-ws-a";
    const WS2 = "bo-ws-b";
    const admin = { workspaceId: WS, userId: "bo-admin", role: "admin" };
    const member = { workspaceId: WS, userId: "bo-member", role: "member" };
    const viewer = { workspaceId: WS, userId: "bo-viewer", role: "viewer" };
    const ids: string[] = [];
    let hidden = "";
    let foreign = "";
    const person = async (ws: string, name: string, extra: Record<string, unknown> = {}) => {
        const id = randomUUID();
        const row: Record<string, unknown> = { id, workspace_id: ws, full_name: name, ...extra };
        await execute(`INSERT INTO people (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`, Object.values(row));
        return id;
    };
    const owners = async (list: string[]) => {
        const rows = await query(`SELECT id, owner_user_id FROM people WHERE id IN (${list.map(() => "?").join(",")})`, list);
        return Object.fromEntries(rows.map((r: any) => [r.id, r.owner_user_id]));
    };
    const activity = async (id: string) => Number((await query(`SELECT COUNT(*) n FROM activity_events WHERE workspace_id = ? AND entity_id = ?`, [WS, id]))[0].n);

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, closePool } = (await import("@plutomis/db")) as any);
        svc = await import("../services/crm/people.service.js");
        for (const [id, owner] of [[WS, "bo-admin"], [WS2, "bo-admin2"]]) await execute(`INSERT IGNORE INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [id, id, owner]);
        for (const [ws, u, role] of [[WS, "bo-admin", "admin"], [WS, "bo-member", "member"], [WS, "bo-viewer", "viewer"], [WS2, "bo-admin2", "admin"]]) await execute(`INSERT IGNORE INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, ?, 'api')`, [ws, u, role]);
        ids.push(await person(WS, "Ada One", { owner_user_id: "bo-member" }), await person(WS, "Bob Two"), await person(WS, "Cy Three", { owner_user_id: "bo-admin" }));
        hidden = await person(WS, "Hidden Four", { hidden: 1 });
        foreign = await person(WS2, "Foreign Five");
    });
    afterAll(async () => {
        await execute(`DELETE FROM activity_events WHERE workspace_id IN (?, ?)`, [WS, WS2]);
        await execute(`DELETE FROM people WHERE workspace_id IN (?, ?)`, [WS, WS2]);
        await closePool?.();
    });

    it("assigns an owner to everyone chosen and writes an activity entry only for people whose owner changed", async () => {
        const r = await svc.bulkAssignOwner(member, { person_ids: ids, owner_user_id: "bo-admin" });
        expect(r).toEqual({ updated: 3, changed: 2 });
        expect(Object.values(await owners(ids))).toEqual(["bo-admin", "bo-admin", "bo-admin"]);
        expect(await activity(ids[0]!)).toBe(1);
        expect(await activity(ids[2]!)).toBe(0);
    });

    it("clears the owner with null", async () => {
        expect(await svc.bulkAssignOwner(member, { person_ids: ids, owner_user_id: null })).toEqual({ updated: 3, changed: 3 });
        expect(Object.values(await owners(ids))).toEqual([null, null, null]);
    });

    it("a viewer cannot", async () => {
        await expect(svc.bulkAssignOwner(viewer, { person_ids: ids, owner_user_id: "bo-admin" })).rejects.toThrow();
        expect(Object.values(await owners(ids))).toEqual([null, null, null]);
    });

    it("a non member owner, a foreign person and a hidden person (for a member) are all the same not found, and nothing is written", async () => {
        await expect(svc.bulkAssignOwner(member, { person_ids: ids, owner_user_id: "bo-admin2" })).rejects.toThrow(/not found/i);
        await expect(svc.bulkAssignOwner(member, { person_ids: [...ids, foreign], owner_user_id: "bo-admin" })).rejects.toThrow(/not found/i);
        await expect(svc.bulkAssignOwner(member, { person_ids: [...ids, hidden], owner_user_id: "bo-admin" })).rejects.toThrow(/not found/i);
        expect(Object.values(await owners(ids))).toEqual([null, null, null]);
        // an admin sees hidden people
        expect((await svc.bulkAssignOwner(admin, { person_ids: [hidden], owner_user_id: "bo-admin" })).updated).toBe(1);
    });
});
