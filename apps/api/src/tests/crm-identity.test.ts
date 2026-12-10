/**
 * resolvePerson / ensurePersonForLead against an in-memory stand-in for MariaDB that enforces the unique index on
 * person_identifiers (workspace_id, kind, value_norm) and yields between statements so concurrent callers interleave.
 * The real-database run of the same behaviour is described in the PR.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Ident = { id: string; ws: string; person: string; kind: string; value: string };
const world = vi.hoisted(() => ({
    people: new Map<string, { id: string; ws: string; merged_into: string | null; full_name: string }>(),
    idents: [] as Ident[],
    leads: new Map<string, { person_id: string | null }>(),
}));
const tick = () => new Promise<void>((r) => setImmediate(r));

const mocks = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn(), execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: mocks.query, queryOne: mocks.queryOne, execute: mocks.execute, getPool: vi.fn() }));

import { ensurePersonForLead, resolvePerson } from "../services/crm/identity.service.js";

beforeEach(() => {
    world.people.clear();
    world.idents.length = 0;
    world.leads.clear();
    mocks.query.mockReset().mockImplementation(async (sql: string, params: any[]) => {
        await tick();
        if (sql.includes("FROM person_identifiers") && sql.includes("(kind = ? AND value_norm = ?)")) {
            const ws = params[0];
            const pairs: [string, string][] = [];
            for (let i = 1; i < params.length; i += 2) pairs.push([params[i], params[i + 1]]);
            return world.idents.filter((x) => x.ws === ws && pairs.some(([k, v]) => k === x.kind && v === x.value)).map((x) => ({ person_id: x.person, kind: x.kind, value_norm: x.value }));
        }
        return [];
    });
    mocks.queryOne.mockReset().mockImplementation(async (sql: string, params: any[]) => {
        await tick();
        if (sql.includes("FROM people WHERE id = ?")) {
            const p = world.people.get(params[0]);
            return p && p.ws === params[1] ? { id: p.id, merged_into: p.merged_into } : null;
        }
        return null;
    });
    mocks.execute.mockReset().mockImplementation(async (sql: string, params: any[]) => {
        await tick();
        if (sql.startsWith("INSERT INTO people")) {
            world.people.set(params[0], { id: params[0], ws: params[1], merged_into: null, full_name: params[2], hidden: params[15] });
            return { affectedRows: 1 };
        }
        if (sql.startsWith("INSERT IGNORE INTO person_identifiers")) {
            const [id, ws, person, kind, value] = params;
            if (world.idents.some((x) => x.ws === ws && x.kind === kind && x.value === value)) return { affectedRows: 0 };
            world.idents.push({ id, ws, person, kind, value });
            return { affectedRows: 1 };
        }
        if (sql.startsWith("DELETE FROM people")) {
            world.people.delete(params[0]);
            return { affectedRows: 1 };
        }
        if (sql.startsWith("UPDATE leads SET person_id")) {
            const l = world.leads.get(params[1]);
            if (l && l.person_id === null) l.person_id = params[0];
            return { affectedRows: 1 };
        }
        return { affectedRows: 1 }; // UPDATE people (fill)
    });
});

const ACO = "ACoAAAJaneDoe1234567890";
const WS = "ws-1";
const personsIn = (ws: string) => [...world.people.values()].filter((p) => p.ws === ws);

describe("resolvePerson", () => {
    it("returns null when there is nothing to identify the person by", async () => {
        expect(await resolvePerson(WS, [])).toBeNull();
    });

    it("creates once and attaches the same identifiers to the same person afterwards", async () => {
        const ids = [{ kind: "linkedin_provider_id" as const, value_norm: ACO }, { kind: "email" as const, value_norm: "jane@acme.com" }];
        const first = await resolvePerson(WS, ids, { profile: { full_name: "Jane" } });
        const second = await resolvePerson(WS, [...ids].reverse());
        expect(first).toMatchObject({ created: true, identifiers_attached: 2 });
        expect(second).toMatchObject({ created: false, person_id: first!.person_id, identifiers_attached: 0 });
        expect(personsIn(WS)).toHaveLength(1);
    });

    it("creates a NEW person already hidden when asked (one INSERT), and never hides or unhides an existing one; the default is visible", async () => {
        const email = [{ kind: "email" as const, value_norm: "hid@acme.io" }];
        const visible = await resolvePerson("ws-1", [{ kind: "email" as const, value_norm: "vis@acme.io" }], { profile: { full_name: "V" } });
        expect(world.people.get(visible!.person_id).hidden).toBe(0);
        const first = await resolvePerson("ws-1", email, { profile: { full_name: "H" }, hidden: true });
        expect(first!.created).toBe(true);
        expect(world.people.get(first!.person_id).hidden).toBe(1);
        const inserts = mocks.execute.mock.calls.filter((c) => String(c[0]).startsWith("INSERT INTO people"));
        expect(String(inserts.at(-1)![0])).toContain("hidden");
        expect(mocks.execute.mock.calls.some((c) => /UPDATE people SET hidden/.test(String(c[0])))).toBe(false);
        // an existing person is matched as they are, whatever the flag says
        const again = await resolvePerson("ws-1", [{ kind: "email" as const, value_norm: "vis@acme.io" }], { profile: { full_name: "V" }, hidden: true });
        expect(again!.created).toBe(false);
        expect(world.people.get(visible!.person_id).hidden).toBe(0);
    });
    it("a new identifier on a known person is attached to that person (the person is not duplicated)", async () => {
        const a = await resolvePerson(WS, [{ kind: "linkedin_slug", value_norm: "jane-doe" }]);
        const b = await resolvePerson(WS, [{ kind: "linkedin_slug", value_norm: "jane-doe" }, { kind: "linkedin_provider_id", value_norm: ACO }]);
        expect(b!.person_id).toBe(a!.person_id);
        expect(b!.identifiers_attached).toBe(1);
        const c = await resolvePerson(WS, [{ kind: "linkedin_provider_id", value_norm: ACO }]);
        expect(c!.person_id).toBe(a!.person_id);
    });

    it("25 concurrent imports of the same person end with one person and no orphan rows", async () => {
        const ids = [{ kind: "linkedin_provider_id" as const, value_norm: ACO }, { kind: "email" as const, value_norm: "race@corp.io" }, { kind: "linkedin_slug" as const, value_norm: "race" }];
        const results = await Promise.all(Array.from({ length: 25 }, () => resolvePerson(WS, ids, { profile: { full_name: "Race" } })));
        expect(new Set(results.map((r) => r!.person_id)).size).toBe(1);
        expect(results.filter((r) => r!.created)).toHaveLength(1);
        expect(personsIn(WS)).toHaveLength(1);
        expect(world.idents).toHaveLength(3);
        expect(world.idents.every((i) => i.person === results[0]!.person_id)).toBe(true);
    });

    it("the same identifier in another workspace is a different person", async () => {
        const a = await resolvePerson("ws-a", [{ kind: "linkedin_provider_id", value_norm: ACO }]);
        const b = await resolvePerson("ws-b", [{ kind: "linkedin_provider_id", value_norm: ACO }]);
        expect(a!.person_id).not.toBe(b!.person_id);
    });

    it("identifiers that point at two different people are reported, never silently moved", async () => {
        const a = await resolvePerson(WS, [{ kind: "email", value_norm: "x@a.io" }]);
        const b = await resolvePerson(WS, [{ kind: "linkedin_slug", value_norm: "someone" }]);
        const both = await resolvePerson(WS, [{ kind: "email", value_norm: "x@a.io" }, { kind: "linkedin_slug", value_norm: "someone" }]);
        // the slug is stronger than the email, so that person wins; the other is listed as a possible duplicate
        expect(both!.person_id).toBe(b!.person_id);
        expect(both!.conflict_person_ids).toEqual([a!.person_id]);
        expect(world.idents.filter((i) => i.person === a!.person_id)).toHaveLength(1);
    });

    it("follows merged_into so an old identifier lands on the survivor", async () => {
        const old = await resolvePerson(WS, [{ kind: "email", value_norm: "old@a.io" }]);
        const survivor = await resolvePerson(WS, [{ kind: "email", value_norm: "new@a.io" }]);
        world.people.get(old!.person_id)!.merged_into = survivor!.person_id;
        const again = await resolvePerson(WS, [{ kind: "email", value_norm: "old@a.io" }]);
        expect(again!.person_id).toBe(survivor!.person_id);
    });
});

describe("ensurePersonForLead", () => {
    const lead = (id: string, f: Record<string, unknown>) => {
        world.leads.set(id, { person_id: null });
        return { id, workspace_id: WS, name: "Jane Doe", ...f };
    };

    it("links duplicate leads from different sheets to one person, and is idempotent", async () => {
        const l1 = lead("l1", { profile_id: ACO, profile_url: "https://www.linkedin.com/in/jane-doe" });
        const l2 = lead("l2", { profile_id: "jane-doe" });
        const l3 = lead("l3", { profile_id: "", member_urn: `urn:li:fsd_profile:${ACO}` });
        const r1 = await ensurePersonForLead(WS, l1);
        const r2 = await ensurePersonForLead(WS, l2);
        const r3 = await ensurePersonForLead(WS, l3);
        expect([r1, r2, r3].every((r) => r.status === "linked")).toBe(true);
        expect(new Set([r1, r2, r3].map((r: any) => r.person_id)).size).toBe(1);
        expect(personsIn(WS)).toHaveLength(1);
        const identCount = world.idents.length;
        await ensurePersonForLead(WS, l1);
        await ensurePersonForLead(WS, l2);
        expect(personsIn(WS)).toHaveLength(1);
        expect(world.idents).toHaveLength(identCount);
        expect([...world.leads.values()].every((l) => l.person_id === (r1 as any).person_id)).toBe(true);
    });

    it("a lead with nothing to identify it is left unlinked", async () => {
        const res = await ensurePersonForLead(WS, lead("l9", { profile_id: "" }));
        expect(res).toEqual({ status: "no_identifiers" });
        expect(world.leads.get("l9")!.person_id).toBeNull();
        expect(personsIn(WS)).toHaveLength(0);
    });
});
