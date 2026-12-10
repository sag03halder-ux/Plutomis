/**
 * The answers for a LinkedIn account that is not usable: a removed account of the caller's own workspace is a clear 409 with its own
 * code (sends never switch the sender), everything else stays the hidden 404 that names the field, and the real reason is logged.
 * Fake database, no network.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ rows: new Map<string, any>(), handler: (_sql: string, _p: any[]): any => null }));
vi.mock("@plutomis/db", () => ({
    getPool: vi.fn(() => ({})),
    execute: vi.fn(),
    queryOne: vi.fn(async (sql: string, p: any[]) => db.handler(sql, p)),
    query: vi.fn(async (sql: string, p: any[]) => db.handler(sql, p) ?? []),
}));

import { accountRemovedBody, LINKEDIN_ACCOUNT_REMOVED, notFoundBody, ownedOrNotFound, resolveOwnedReferences } from "../lib/tenant-references.js";

const WS = "ws-1";
const reply = () => {
    const r: any = { code: vi.fn(() => r), send: vi.fn(() => r) };
    return r;
};
const request = () => ({ workspace: { id: WS }, log: { warn: vi.fn(), info: vi.fn() }, url: "/x" });

/** a database where `evidence` says whether this workspace's own data still points at the dead id */
function world(opts: { rowElsewhere?: boolean; evidence?: boolean; accounts?: any[]; lead?: any; removedRow?: any }) {
    db.handler = (sql: string, p: any[]) => {
        if (/ORDER BY \(removed_at IS NULL\) DESC/.test(sql)) return opts.removedRow ?? null; // the resolver
        if (/FROM linkedin_accounts WHERE removed_at IS NULL AND \(\(id = \? OR account_id = \?\) AND workspace_id = \?/.test(sql)) return null;
        if (/FROM linkedin_accounts WHERE id = \? OR account_id = \? LIMIT 1/.test(sql)) return opts.rowElsewhere ? { id: "x" } : null;
        if (/linkedin_account_aliases/.test(sql)) return null;
        if (/linkedin_account_removals/.test(sql)) return null;
        if (/FROM leads WHERE workspace_id = \? AND assigned_account_id/.test(sql)) return opts.evidence ? { x: 1 } : null;
        if (/FROM (campaigns|lead_sheets|feed_automation_settings|scheduled_posts) WHERE workspace_id = \? AND/.test(sql)) return null;
        if (/FROM leads WHERE id = \? AND workspace_id = \?/.test(sql)) return opts.lead ?? null;
        if (/FROM linkedin_accounts WHERE removed_at IS NULL AND id = \? AND workspace_id = \?/.test(sql)) return (opts.accounts ?? []).find((a) => a.id === p[0]) ?? null;
        if (/FROM linkedin_accounts WHERE removed_at IS NULL AND workspace_id = \? LIMIT 2/.test(sql)) return opts.accounts ?? [];
        return null;
    };
}
beforeEach(() => { db.handler = () => null; });

describe("account not usable in this workspace", () => {
    it("a removed account of this workspace is a 409 with its own code and says what to do", async () => {
        world({ evidence: true });
        const r = reply(), req = request();
        expect(await ownedOrNotFound(req, r, { accountId: "dead-1" })).toBeNull();
        expect(r.code).toHaveBeenCalledWith(409);
        const body = r.send.mock.calls[0][0];
        expect(body.error.code).toBe(LINKEDIN_ACCOUNT_REMOVED);
        expect(body.error.message).toMatch(/removed.*choose another account/i);
        expect(body.requested_account_id).toBe("dead-1");
        expect(req.log.warn.mock.calls[0][0]).toMatchObject({ reason: "removed", what: "linkedin account" });
    });

    it("an id of another workspace and an id that never existed answer the identical body, which names the field", async () => {
        const foreign = reply(), missing = reply(), a = request(), b = request();
        world({ rowElsewhere: true, evidence: true }); // even with own data pointing at it: it exists elsewhere, so it is hidden
        await ownedOrNotFound(a, foreign, { accountId: "theirs" });
        world({ rowElsewhere: false, evidence: false });
        await ownedOrNotFound(b, missing, { accountId: "theirs" });
        expect(foreign.code).toHaveBeenCalledWith(404);
        expect(missing.code).toHaveBeenCalledWith(404);
        expect(foreign.send.mock.calls[0][0]).toEqual(missing.send.mock.calls[0][0]);
        expect(foreign.send.mock.calls[0][0].error).toMatchObject({ code: "reference_not_found", field: "linkedin_account" });
        expect(foreign.send.mock.calls[0][0].error.message).toMatch(/LinkedIn account/);
        // the log keeps the truth
        expect(a.log.warn.mock.calls[0][0].reason).toBe("foreign");
        expect(b.log.warn.mock.calls[0][0].reason).toBe("missing");
    });

    it("a read with healing uses the lead's own account, or the only account, and reports it", async () => {
        const live = { id: "live-1", account_id: "uni-1" };
        world({ evidence: true, accounts: [live], lead: { id: "L1", assigned_account_id: "dead-1" } });
        const res = await resolveOwnedReferences(WS, { accountId: "dead-1", leadId: "L1" }, { healDeadAccountFromLead: true });
        expect(res).toMatchObject({ ok: true, resolution: { requested_account_id: "dead-1", resolved_account_id: "live-1", reason: "removed" } });
    });

    it("healing never guesses between two accounts and never runs for a send (no option)", async () => {
        world({ evidence: true, accounts: [{ id: "a" }, { id: "b" }], lead: { id: "L1", assigned_account_id: "dead-1" } });
        expect(await resolveOwnedReferences(WS, { accountId: "dead-1", leadId: "L1" }, { healDeadAccountFromLead: true })).toMatchObject({ ok: false, reason: "removed" });
        world({ evidence: true, accounts: [{ id: "a" }], lead: { id: "L1", assigned_account_id: "dead-1" } });
        expect(await resolveOwnedReferences(WS, { accountId: "dead-1", leadId: "L1" })).toMatchObject({ ok: false, reason: "removed" });
    });

    it("a row of this workspace that was removed (kept, removed_at set) is a 409, and a read heals through the only live account", async () => {
        world({ removedRow: { id: "gone-1", workspace_id: WS, removed_at: new Date() }, accounts: [{ id: "live-1" }], lead: { id: "L1", assigned_account_id: "gone-1" } });
        const r = reply(), req = request();
        expect(await ownedOrNotFound(req, r, { accountId: "gone-1" })).toBeNull();
        expect(r.code).toHaveBeenCalledWith(409);
        expect(await resolveOwnedReferences(WS, { accountId: "gone-1", leadId: "L1" }, { healDeadAccountFromLead: true })).toMatchObject({ ok: true, resolution: { resolved_account_id: "live-1" } });
    });

    it("the other kinds name their field too", () => {
        expect(notFoundBody("lead").error).toMatchObject({ code: "reference_not_found", field: "lead" });
        expect(notFoundBody("lead sheet").error).toMatchObject({ field: "lead_sheet", message: "The list in this request was not found in this workspace." });
        expect(notFoundBody("campaign").error.field).toBe("campaign");
        expect(notFoundBody("reply").error.code).toBe("not_found");
        expect(accountRemovedBody().error.code).toBe("linkedin_account_removed");
    });
});
