/**
 * Funnel events (F2, F3) without a database: the append-only rule, idempotency keys, the derivation SQL, the SQL builders of
 * the bot and booking stages, and the new routes' validation and permissions.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn(), execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ query: mocks.query, queryOne: mocks.queryOne, execute: mocks.execute, getPool: () => ({}) }));
vi.mock("../middleware/workspace-guard.js", () => ({
    verifyWorkspaceAccess: async (request: any) => {
        request.workspace = { id: "ws-1", role: request.headers["x-test-role"] ?? "owner" };
    },
}));

vi.mock("../services/files.service.js", () => ({ purgeWorkspaceFiles: vi.fn() }));

import funnelRoutes from "../routes/funnel/index.js";
import { ORDERED_WORKSPACE_TABLES, WORKSPACE_PURGE_DENYLIST, planPurge } from "../services/workspace-purge.service.js";
import { LEAD_DERIVATIONS, leadInsertSql } from "../services/funnel/reconcile.service.js";
import { bookingKey, dealKey, milestoneKey, recordLeadStage } from "../services/funnel/stage-events.js";
import {
    EXT_ORDER, allStageKeys, funnelConditions, movedOnFlagNames, normalizeExt, parseStage, reachedFlag, reachedFlagNames, reachedSql, stateFlag, stateSql,
} from "../services/funnel/stages.js";

const SRC = join(__dirname, "..");
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));

describe("append only", () => {
    it("no source file updates or deletes lead_stage_events, except the workspace delete", () => {
        const offenders: string[] = [];
        for (const f of files(SRC).filter((x) => x.endsWith(".ts") && !x.includes("/tests/"))) {
            const text = readFileSync(f, "utf8");
            if (/(UPDATE|DELETE\s+FROM|TRUNCATE\s+TABLE?|REPLACE\s+INTO)\s+`?lead_stage_events/i.test(text)) offenders.push(f.replace(SRC, ""));
            if (/ON\s+DUPLICATE\s+KEY\s+UPDATE/i.test(text) && /lead_stage_events/.test(text)) offenders.push(f.replace(SRC, "") + " (upsert)");
        }
        expect(offenders).toEqual([]);
        // The only way rows leave is the workspace delete, which hands the workspace to the registry-driven purge (services/workspace-purge.service.ts).
        // That purge deletes by a table name held in a variable (so the scan above cannot see it); what must hold is that this table is on its
        // plan, is never on the denylist of retained tables, and that the delete route still starts the purge.
        expect(ORDERED_WORKSPACE_TABLES).toContain("lead_stage_events");
        expect(WORKSPACE_PURGE_DENYLIST).not.toHaveProperty("lead_stage_events");
        expect(planPurge([]).ordered).toContain("lead_stage_events");
        expect(planPurge(["lead_stage_events"]).retained).not.toContain("lead_stage_events");
        // the table keeps a workspace_id column, which is what the purge deletes by
        expect(readFileSync(join(SRC, "../../../infra/database/51-funnel-events.sql"), "utf8")).toMatch(/CREATE TABLE[^;]*lead_stage_events[^;]*`workspace_id`/i);
        expect(readFileSync(join(SRC, "routes/workspaces/index.ts"), "utf8")).toContain("startWorkspacePurge(");
    });
    it("every write is INSERT IGNORE", () => {
        for (const f of files(join(SRC, "services/funnel")).filter((x) => x.endsWith(".ts"))) {
            for (const m of readFileSync(f, "utf8").matchAll(/INSERT\s+(\w+\s+)?INTO\s+lead_stage_events/gi)) expect(m[1]?.trim().toUpperCase(), f).toBe("IGNORE");
        }
    });
});

describe("idempotency keys", () => {
    it("a milestone is once per lead, stage and quality; bookings per booking and state; deals per closing", () => {
        expect(milestoneKey("L1", "accepted")).toBe("m:L1:accepted:exact");
        expect(milestoneKey("L1", "accepted", "bound")).toBe("m:L1:accepted:bound");
        expect(milestoneKey("L1", "accepted")).not.toBe(milestoneKey("L2", "accepted"));
        expect(bookingKey("B1", "booked")).not.toBe(bookingKey("B1", "held"));
        expect(dealKey("D1", 1000)).not.toBe(dealKey("D1", 2000));
    });
    it("the derivation SQL builds the same key as the hook for exact events", () => {
        const sql = leadInsertSql(LEAD_DERIVATIONS.find((d) => d.stage === "request_sent")!, { kind: "ids", count: 2 }, null);
        expect(sql).toContain("CONCAT('m:', l.id, ':request_sent:', 'exact')");
        expect(sql.match(/\?/g)).toHaveLength(3); // two ids and the hooks-live split
    });
    it("only fixed text reaches the derivation SQL", () => {
        for (const d of LEAD_DERIVATIONS) for (const t of [{ kind: "ids", count: 3 }, { kind: "range", workspace: true }] as const) for (const recent of d.hooked ? [true, false] : [null]) expect(leadInsertSql(d, t, recent)).not.toMatch(/\$\{|undefined/);
    });
    it("hooked stages are split into backfill and drift; replies and added are never drift", () => {
        const hooked = LEAD_DERIVATIONS.filter((d) => d.hooked).map((d) => d.stage).sort();
        expect(hooked).toEqual(["accepted", "first_message", "profile_viewed", "request_sent"]);
        expect(leadInsertSql(LEAD_DERIVATIONS.find((d) => d.stage === "accepted")!, { kind: "range", workspace: false }, true)).toContain("'drift'");
        expect(leadInsertSql(LEAD_DERIVATIONS.find((d) => d.stage === "replied")!, { kind: "range", workspace: false }, null)).not.toContain("'drift'");
    });
});

describe("hooks never break the write they follow", () => {
    beforeEach(() => {
        mocks.execute.mockReset();
    });
    it("a database error is swallowed and reported as false", async () => {
        mocks.execute.mockRejectedValue(new Error("Table 'lead_stage_events' doesn't exist"));
        const warn = vi.fn();
        await expect(recordLeadStage({ leadId: "L1", stage: "accepted" }, { warn })).resolves.toBe(false);
    });
    it("writes through one INSERT IGNORE with the lead snapshot, and FUNNEL_EVENTS_HOOKS=off turns hooks off", async () => {
        mocks.execute.mockResolvedValue({ affectedRows: 1 });
        await expect(recordLeadStage({ leadId: "L1", stage: "request_sent", stepRef: "note" })).resolves.toBe(true);
        expect(mocks.execute).toHaveBeenCalledTimes(1);
        const [sql, params] = mocks.execute.mock.calls[0]!;
        expect(sql).toMatch(/^INSERT IGNORE INTO lead_stage_events/);
        expect(params).toContain("m:L1:request_sent:exact");
        expect(params).toContain("hook");
        process.env.FUNNEL_EVENTS_HOOKS = "off";
        try {
            await expect(recordLeadStage({ leadId: "L2", stage: "accepted" })).resolves.toBe(false);
            expect(mocks.execute).toHaveBeenCalledTimes(1);
            await expect(recordLeadStage({ leadId: "L2", stage: "deal_won", source: "derived" })).resolves.toBe(true);
        } finally {
            delete process.env.FUNNEL_EVENTS_HOOKS;
        }
    });
});

describe("bot and booking stages: SQL builders", () => {
    it("meetings are tracked together, held needs booked, order is the funnel order", () => {
        expect(normalizeExt(["meeting_held"])).toEqual([]);
        expect(normalizeExt(["deal_won", "meeting_booked"])).toEqual(["meeting_booked", "meeting_held", "deal_won"]);
        expect(allStageKeys(["qualified"])).toEqual(["added", "profile_viewed", "request_sent", "accepted", "first_message", "replied", "qualified"]);
        expect(EXT_ORDER).toEqual(["qualified", "meeting_booked", "meeting_held", "deal_won"]);
    });
    it("with nothing tracked the lead stages behave exactly as before", () => {
        expect(reachedFlag("accepted")).toBe("(t.d3 OR t.d4 OR t.d5)");
        expect(movedOnFlagNames("replied")).toBeNull();
        expect(() => stateFlag("replied", "moved_on")).toThrow(/Nothing after replied/);
    });
    it("qualified and a bot booking imply Replied; a manual booking or a deal does not", () => {
        expect(reachedFlagNames("replied", ["qualified", "meeting_booked", "meeting_held", "deal_won"])).toEqual(["d5", "d6", "db"]);
        expect(reachedFlagNames("accepted", ["meeting_booked", "meeting_held"])).toEqual(["d3", "d4", "d5", "db"]);
        expect(reachedFlagNames("accepted", ["deal_won"])).toEqual(["d3", "d4", "d5"]);
        expect(reachedFlagNames("meeting_booked", ["meeting_booked", "meeting_held"])).toEqual(["d7"]);
    });
    it("moving on from Replied means any tracked event stage; from a later stage only what comes after it", () => {
        const all = ["qualified", "meeting_booked", "meeting_held", "deal_won"] as const;
        expect(movedOnFlagNames("replied", all)).toEqual(["d6", "d7", "d8", "d9"]);
        expect(movedOnFlagNames("qualified", all)).toEqual(["d7", "d8", "d9"]);
        expect(movedOnFlagNames("meeting_booked", all)).toEqual(["d8", "d9"]);
        expect(movedOnFlagNames("meeting_held", all)).toEqual(["d9"]);
        expect(movedOnFlagNames("deal_won", all)).toBeNull();
        expect(movedOnFlagNames("replied", ["deal_won"])).toEqual(["d9"]);
        expect(movedOnFlagNames("meeting_held", ["meeting_booked", "meeting_held"])).toBeNull();
    });
    it("a stage the workspace does not track is refused with a plain message, never counted", () => {
        expect(() => reachedFlagNames("deal_won", ["qualified"])).toThrow(/not tracked yet/);
        expect(() => parseStage("meeting_booked", [])).toThrow(/not tracked yet/);
        expect(parseStage("meeting_booked", ["meeting_booked", "meeting_held"])).toBe("meeting_booked");
        expect(() => parseStage("meeting_booked; DROP", ["meeting_booked"])).toThrow(/Unknown funnel stage/);
        expect(() => funnelConditions({ stage: "deal_won" })).toThrow(/not tracked yet/);
    });
    it("the event conditions are workspace scoped probes on the lead, with fixed text only", () => {
        const sql = reachedSql("meeting_held", "l", ["meeting_booked", "meeting_held"]);
        expect(sql).toContain("x.workspace_id = l.workspace_id AND x.lead_id = l.id AND x.stage = 'meeting_held'");
        const deal = stateSql("deal_won", "reached", "l", ["deal_won"]);
        expect(deal).toContain("dl.status = 'won'");
        expect(deal).toContain("dl.workspace_id = x.workspace_id");
        const ok = funnelConditions({ stage: "qualified", state: "waiting" }, "lead", ["qualified"]);
        expect(ok.params).toHaveLength(0);
        expect(ok.conditions[0]).toContain("lead.workspace_id");
    });
});

async function app() {
    const fastify: any = Fastify();
    fastify.decorate("authenticate", async (request: any) => {
        request.auth = { userId: "u-1" };
    });
    await fastify.register(funnelRoutes);
    return fastify;
}

describe("new routes", () => {
    beforeEach(() => {
        mocks.query.mockReset().mockResolvedValue([]);
        mocks.queryOne.mockReset().mockResolvedValue(null);
        mocks.execute.mockReset().mockResolvedValue({ affectedRows: 0 });
    });
    it("POST /funnel validates the additive fields before any query", async () => {
        const f = await app();
        for (const body of [{ trend: "hour" }, { compare: "last_year" }, { times: "yes" }, { breakdown: "owner" }]) {
            const res = await f.inject({ method: "POST", url: "/api/v1/funnel", payload: body });
            expect(res.statusCode, JSON.stringify(body)).toBe(400);
        }
        const needsPeriod = await f.inject({ method: "POST", url: "/api/v1/funnel", payload: { compare: "previous_period" } });
        expect(needsPeriod.statusCode).toBe(400);
        expect(needsPeriod.json().error.message).toMatch(/needs a period/);
        expect(mocks.query).not.toHaveBeenCalled();
    });
    it("qualified: a lead that is not in the workspace is the shared 404, a viewer is refused, a body is required", async () => {
        const f = await app();
        const missing = await f.inject({ method: "POST", url: "/api/v1/funnel/qualified", payload: { lead_id: "foreign" } });
        expect(missing.statusCode).toBe(404);
        expect(missing.json()).toEqual({ success: false, error: { code: "not_found", message: "Lead not found" } });
        expect(mocks.queryOne.mock.calls[0]![1]).toEqual(["foreign", "ws-1"]);
        const viewer = await f.inject({ method: "POST", url: "/api/v1/funnel/qualified", payload: { lead_id: "L1" }, headers: { "x-test-role": "viewer" } });
        expect(viewer.statusCode).toBe(403);
        expect((await f.inject({ method: "POST", url: "/api/v1/funnel/qualified", payload: {} })).statusCode).toBe(400);
        expect(mocks.execute).not.toHaveBeenCalled();
    });
    it("a member cannot qualify the lead of a hidden person (same 404)", async () => {
        mocks.queryOne.mockResolvedValue({ id: "L1", hidden: 1 });
        const f = await app();
        const res = await f.inject({ method: "POST", url: "/api/v1/funnel/qualified", payload: { lead_id: "L1" }, headers: { "x-test-role": "member" } });
        expect(res.statusCode).toBe(404);
        expect(mocks.execute).not.toHaveBeenCalled();
    });
    it("health and backfill are for owners and admins only", async () => {
        const f = await app();
        for (const role of ["member", "viewer"]) {
            expect((await f.inject({ method: "GET", url: "/api/v1/funnel/events/health", headers: { "x-test-role": role } })).statusCode).toBe(403);
            expect((await f.inject({ method: "POST", url: "/api/v1/funnel/events/backfill", payload: {}, headers: { "x-test-role": role } })).statusCode).toBe(403);
        }
        expect((await f.inject({ method: "POST", url: "/api/v1/funnel/events/backfill", payload: { batches: 0 } })).statusCode).toBe(400);
        expect((await f.inject({ method: "POST", url: "/api/v1/funnel/events/backfill", payload: { surprise: 1 } })).statusCode).toBe(400);
        mocks.query.mockResolvedValue([{ dated: 3, with_event: 2, c: 0, last: null }]);
        const ok = await f.inject({ method: "GET", url: "/api/v1/funnel/events/health", headers: { "x-test-role": "admin" } });
        expect(ok.statusCode).toBe(200);
        expect(ok.json().data.stages[0]).toMatchObject({ leads_with_date: 3, leads_with_event: 2, missing: 1 });
        for (const [, params] of mocks.query.mock.calls) expect(params[0]).toBe("ws-1");
    });
});
