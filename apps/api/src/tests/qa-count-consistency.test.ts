/**
 * QA consistency fixes: one source for numbers that two surfaces both quote.
 *   - "meetings ended without an outcome": the Alerts card, the briefing and the Needs you row ask the same question
 *   - the setup score: get_workspace_overview quotes the same score and "done of total" as the Setup score card
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../lib/workspace-role.js", async (orig) => ({ ...(await orig<any>()), getWorkspaceRole: vi.fn(async () => null), listWorkspaceMembers: vi.fn(async () => [{ id: "u1" }]) }));

vi.mock("../services/bot/drafts.service.js", async (orig) => ({ ...(await orig<any>()), waitingCounts: vi.fn(async () => ({ drafts: 0, handoffs: 0 })) }));

import { countMeetingsNeedingOutcome, OUTCOME_GRACE_HOURS_DEFAULT } from "../services/proactive/meetings-outcome.js";
import { listAlerts } from "../services/proactive/alerts.service.js";
import { getSetupScore } from "../services/proactive/setup.service.js";
import { getWorkspaceOverviewTool, setupItemsForOverview } from "../services/agent/suite/tools-copilot-overview.js";
import { ALERT_SPECS } from "../lib/proactive-alerts.js";

type Call = { sql: string; params: any[] };
const fakeDb = (outcomeRows: number) => {
    const calls: Call[] = [];
    const db = {
        calls,
        query: async (sql: string, params: any[] = []) => (calls.push({ sql, params }), [] as any[]),
        queryOne: async (sql: string, params: any[] = []) => {
            calls.push({ sql, params });
            if (/FROM bookings b WHERE/.test(sql) && /outcome = 'none'/.test(sql)) return { n: outcomeRows, oldest: "2026-11-01 10:00:00" };
            return null;
        },
        execute: async () => ({}),
    };
    return db;
};

describe("meetings without an outcome: one query for every surface", () => {
    it("scopes a member to their own meetings and hides hidden people; an admin sees the whole workspace", async () => {
        const member = fakeDb(2);
        const r = await countMeetingsNeedingOutcome(member as any, { workspaceId: "w1", endedBefore: "2026-11-01 00:00:00", hostUserId: "u9", hideHiddenPeople: true });
        expect(r?.n).toBe(2);
        expect(member.calls[0].sql).toContain("b.host_user_id = ?");
        expect(member.calls[0].sql).toContain("hp.hidden = 1");
        expect(member.calls[0].params).toEqual(["w1", "2026-11-01 00:00:00", "u9"]);
        const admin = fakeDb(2);
        await countMeetingsNeedingOutcome(admin as any, { workspaceId: "w1", endedBefore: "2026-11-01 00:00:00" });
        expect(admin.calls[0].sql).not.toContain("host_user_id");
        expect(admin.calls[0].sql).not.toContain("hidden");
    });

    it("the Alerts card reads the count through that query", async () => {
        const db = fakeDb(2);
        const { alerts } = await listAlerts(db as any, { workspaceId: "w1", userId: "u1", role: "owner" }, new Date("2026-11-02T12:00:00Z"));
        const a = alerts.find((x) => x.type === "meetings_need_outcome");
        expect(a?.evidence.value).toBe(2);
        expect(a?.title).toBe("2 meetings ended and need an outcome");
    });

    it("the Today row uses the same grace period as the alert's default", () => {
        const spec = ALERT_SPECS.meetings_need_outcome.params.find((p) => p.key === "after_hours");
        expect(OUTCOME_GRACE_HOURS_DEFAULT).toBe(spec?.default);
    });
});

describe("the setup score in Pluto overview", () => {
    it("quotes the same score and done-of-total as the Setup score card", async () => {
        const db = fakeDb(0);
        const ctx: any = { workspaceId: "w1", userId: "u1", role: "member", db };
        const out = await getWorkspaceOverviewTool.run({}, ctx);
        const card = await getSetupScore(db as any, "w1", { fresh: true });
        const c = (out.result as any).completeness;
        expect(c.score_pct).toBe(card.score);
        expect(c.done).toBe(card.done);
        expect(c.total).toBe(card.items.length);
        expect(c.items.map((i: any) => i.key)).toEqual(card.items.map((i) => i.key));
    });

    it("an item is ok only when it is done, never when it is partly done", () => {
        const rows = setupItemsForOverview({ items: [
            { key: "sop", label: "SOP", state: "partial", detail: "d", action: { href: "/docs" } },
            { key: "team", label: "Team", state: "done", detail: "d2", action: { href: "/team" } },
        ] } as any);
        expect(rows.map((r) => r.ok)).toEqual([false, true]);
        expect(rows[0].href).toBe("/docs");
    });
});
