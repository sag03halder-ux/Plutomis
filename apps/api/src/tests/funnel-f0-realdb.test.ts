/**
 * Funnel data truth (F0) on a real database, through the real services (only Unipile and the metrics ticker are faked):
 *   - the post-connection re-view keeps profile_viewed_date (the FIRST view) and moves last_viewed_at,
 *   - first_message_date is set by the first follow-up and never overwritten by the next one (last_follow_up_date moves),
 *   - the same for the Inbox sender (send-chat-message) and the email follow-up path,
 *   - migration 48's backfill only fills first_message_date where one follow-up proves it, and is re-runnable.
 * Skipped unless CRM_TEST_DATABASE_URL points at a throwaway MariaDB with migrations through 48.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, it, vi } from "vitest";

const URL_ = process.env.CRM_TEST_DATABASE_URL;

const mocks = vi.hoisted(() => ({ fetchProfile: vi.fn(), increment: vi.fn() }));
// Everything hits the real database, including the follow-up claim statement (it used CAST(? AS JSON), which MariaDB rejects; fixed in the service,
// so no stand-in is needed any more).
vi.mock("../lib/unipile.js", () => ({
    fetchLinkedInProfile: mocks.fetchProfile,
    unipileFetch: vi.fn(),
    getUnipileConfig: () => ({ apiKey: "k", apiUrl: "http://unipile.test" }),
}));
vi.mock("../services/increment-campaign-metric.service.js", () => ({ incrementCampaignMetric: mocks.increment }));
vi.mock("../services/linkedin-company.service.js", () => ({ getCompanyWebsite: async () => null }));
vi.mock("../services/lib/unipile-account-resolver.js", () => ({
    resolveUnipileAccountId: async () => ({ unipileAccountId: "uni-1", row: { id: "acc-1", daily_metrics: null, weekly_connection_limit: 100 } }),
}));

describe.skipIf(!URL_)("F0 data fixes on a real database", () => {
    let execute: any, query: any, closePool: any, viewProfile: any, sendFollowUpMessage: any;
    const WS = "ws-f0";
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const id = (n: number) => `00000000-0000-4f00-8000-${String(n).padStart(12, "0")}`;
    const get = async (n: number) => (await query(`SELECT * FROM leads WHERE id = ?`, [id(n)]))[0];
    const addLead = (n: number, over: Record<string, any> = {}) => {
        const row = { id: id(n), workspace_id: WS, lead_sheet_id: "sheet-f0", profile_id: `p${n}`, name: `Lead ${n}`, status: "accepted", created_at: new Date(), updated_at: new Date(), ...over };
        return execute(`INSERT INTO leads (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`, Object.values(row));
    };
    const cleanup = () => execute(`DELETE FROM leads WHERE workspace_id = ?`, [WS]);

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, closePool } = (await import("@plutomis/db")) as any);
        ({ viewProfile } = await import("../services/view-profile.service.js"));
        ({ sendFollowUpMessage } = await import("../services/send-follow-up-message.service.js"));
        await cleanup();
        mocks.increment.mockResolvedValue({ success: true });
        vi.stubGlobal("fetch", async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ chat_id: "chat-1", id: "m-1" }), json: async () => ({}) }));
    });
    afterAll(async () => {
        await cleanup();
        vi.unstubAllGlobals();
        await closePool?.();
    });

    const profile = { provider_id: "prov", is_relationship: true, work_experience: [] };

    it("the first view sets profile_viewed_date; the post-connection re-view keeps it and only moves last_viewed_at", async () => {
        await addLead(1, { status: "initialized", process_step: "profile_view", assigned_account_id: "acc-1" });
        mocks.fetchProfile.mockResolvedValue(profile);
        await viewProfile(null, { lead_id: id(1), profile_id: "p1", account_id: "acc-1" }, log);
        const first = await get(1);
        assert.ok(first.profile_viewed_date, "first view recorded");
        assert.equal(first.status, "accepted");
        await execute(`UPDATE leads SET profile_viewed_date = ?, last_viewed_at = ? WHERE id = ?`, [new Date("2026-09-01T10:00:00Z"), new Date("2026-09-01T10:00:00Z"), id(1)]);
        await viewProfile(null, { lead_id: id(1), profile_id: "p1", account_id: "acc-1", post_connection_view: true }, log);
        const after = await get(1);
        assert.equal(new Date(after.profile_viewed_date).toISOString(), "2026-09-01T10:00:00.000Z", "first view date kept");
        assert.ok(new Date(after.last_viewed_at).getTime() > new Date("2026-09-02").getTime(), "last view moved");
    });

    it("a lead with no view date still gets one from a re-view (nothing is lost)", async () => {
        await addLead(2, { status: "accepted", process_step: "follow_up_message", assigned_account_id: "acc-1" });
        await viewProfile(null, { lead_id: id(2), profile_id: "p2", account_id: "acc-1", post_connection_view: true }, log);
        assert.ok((await get(2)).profile_viewed_date);
    });

    it("first_message_date is set by the first follow-up and never overwritten; last_follow_up_date moves on", async () => {
        await addLead(3, { status: "accepted", process_step: "follow_up_message", assigned_account_id: "acc-1" });
        const send = (index: number) => sendFollowUpMessage(null, { lead_id: id(3), account_id: "acc-1", message: "hello", message_index: index }, log);
        const r0 = await send(0);
        assert.equal(r0.success, true, JSON.stringify(r0));
        const a = await get(3);
        assert.ok(a.first_message_date);
        assert.equal(a.status, "messaged");
        assert.equal(new Date(a.first_message_date).getTime(), new Date(a.last_follow_up_date).getTime());
        await execute(`UPDATE leads SET first_message_date = ? WHERE id = ?`, [new Date("2026-09-01T10:00:00Z"), id(3)]);
        await new Promise((r) => setTimeout(r, 20));
        const r1 = await send(1);
        assert.equal(r1.success, true, JSON.stringify(r1));
        const b = await get(3);
        assert.equal(new Date(b.first_message_date).toISOString(), "2026-09-01T10:00:00.000Z", "never overwritten");
        assert.ok(new Date(b.last_follow_up_date).getTime() > new Date("2026-09-02").getTime(), "last follow-up date still moves");
        assert.deepEqual(JSON.parse(b.sent_follow_up_indexes), [0, 1]);
    });

    it("the Inbox sender sets first_message_date once (SQL as written in send-chat-message)", async () => {
        const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../services/send-chat-message.service.ts"), "utf8");
        const m = /execute\("(UPDATE leads SET first_message_date = COALESCE\(first_message_date, \?\) WHERE id = \?)"/.exec(src);
        assert.ok(m, "send-chat-message sets first_message_date with COALESCE");
        await addLead(4, { status: "accepted" });
        await execute(m![1]!, [new Date("2026-09-05T08:00:00Z"), id(4)]);
        await execute(m![1]!, [new Date("2026-09-09T08:00:00Z"), id(4)]);
        assert.equal(new Date((await get(4)).first_message_date).toISOString(), "2026-09-05T08:00:00.000Z");
        const email = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../queues/cron-handle-email-leads.job.ts"), "utf8");
        assert.match(email, /first_message_date = COALESCE\(first_message_date, \?\)/);
    });

    it("migration 48 backfill: only a single sent follow-up proves the first message date; re-running changes nothing", async () => {
        const T = new Date("2026-09-03T09:00:00Z");
        await addLead(10, { status: "messaged", sent_follow_up_indexes: "[0]", last_follow_up_date: T });
        await addLead(11, { status: "messaged", sent_follow_up_indexes: "[0,1]", last_follow_up_date: T });
        await addLead(12, { status: "messaged", sent_follow_up_indexes: " [ 3 ] ", last_follow_up_date: T });
        await addLead(13, { status: "messaged", email_follow_up_indexes: "[0]", last_follow_up_date: T });
        await addLead(14, { status: "messaged", sent_follow_up_indexes: "[0]", email_follow_up_indexes: "[0]", last_follow_up_date: T });
        await addLead(15, { status: "messaged", sent_follow_up_indexes: "[0]", last_follow_up_date: T, first_message_date: new Date("2026-08-01T00:00:00Z") });
        await addLead(16, { status: "messaged", sent_follow_up_indexes: "[0]" }); // no date to derive from
        await addLead(17, { status: "connection_sent" }); // legacy: sent before PR 23, no sent_date: never invented
        await addLead(18, { status: "replied", response_date: T, reply_count: 1 });
        const sql = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../../../infra/database/48-funnel-data.sql"), "utf8");
        const runMigration = async () => {
            const statements = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n").split(/;\s*(?:\n|$)/).map((x) => x.trim()).filter(Boolean);
            for (const st of statements) await execute(st);
        };
        await runMigration();
        const snap = async () => (await query(`SELECT id, first_message_date AS f, sent_date AS s, first_response_date AS r FROM leads WHERE workspace_id = ? ORDER BY id`, [WS])).map((x: any) => [x.id.slice(-2), x.f ? new Date(x.f).toISOString() : null, x.s, x.r]);
        const once = await snap();
        const f = (n: number) => once.find((x: any[]) => x[0] === String(n))![1];
        assert.equal(f(10), "2026-09-03T09:00:00.000Z");
        assert.equal(f(11), null, "two follow-ups: the last date is not the first");
        assert.equal(f(12), "2026-09-03T09:00:00.000Z");
        assert.equal(f(13), "2026-09-03T09:00:00.000Z");
        assert.equal(f(14), null, "a LinkedIn and an email follow-up: ambiguous");
        assert.equal(f(15), "2026-08-01T00:00:00.000Z", "an existing date is never touched");
        assert.equal(f(16), null);
        const legacy = once.find((x: any[]) => x[0] === "17")!;
        assert.deepEqual([legacy[1], legacy[2], legacy[3]], [null, null, null], "no dates are invented for legacy leads");
        assert.equal(once.find((x: any[]) => x[0] === "18")![3], null, "first_response_date is not guessed from response_date");
        await runMigration();
        assert.deepEqual(await snap(), once, "re-running the migration changes nothing");
    });
});
