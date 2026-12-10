/**
 * The union suppression gate (channel_suppressions + contact_suppressions + email_blacklist), recipientGate with the flags, and the consent mirror of
 * the bot's stop / release. In-memory database; the real services run.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeDb } from "./helpers/consent-fake-db.js";

const fake = vi.hoisted(() => ({ db: null as any }));
vi.mock("@plutomis/db", () => ({
    execute: (...a: any[]) => fake.db.execute(...a),
    query: (...a: any[]) => fake.db.query(...a),
    queryOne: (...a: any[]) => fake.db.queryOne(...a),
}));
// the bot's side effects that have nothing to do with the lists
vi.mock("../services/bot/bot-queue.service.js", () => ({ cancelPendingForLeads: vi.fn(async () => 0), enqueueInbound: vi.fn(async () => ({ id: null, duplicate: true })) }));
vi.mock("../services/bot/bot-notify.js", () => ({ notifyOwners: vi.fn(async () => 0) }));
vi.mock("../services/bot/bot-switches.service.js", () => ({ getWorkspacePause: vi.fn(async () => ({ paused: false })), getCampaignPause: vi.fn(async () => null) }));
vi.mock("../services/bot/campaign-bot-route.js", () => ({ campaignBotRoute: vi.fn(async () => "bot") }));
vi.mock("../services/bot/state-machine.service.js", () => ({ applyStateEventSafe: vi.fn(async () => null), clearDoNotContact: vi.fn(async () => true) }));

import { blockedByChannelSuppressions, findEmailSuppression, isEmailSuppressed } from "../services/email-suppression-gate.service.js";
import { recipientGate } from "../services/inbox/email/send.service.js";
import { applyContactStop } from "../services/bot/stop-handling.service.js";
import { liftSuppression, suppressContact } from "../services/bot/suppression.service.js";
import { findSuppression, suppress } from "../services/consent.service.js";

const FLAGS = ["EMAIL_SUPPRESSION_ENFORCED", "EMAIL_UNSUBSCRIBE_BLOCKS_INBOX", "EMAIL_CONSENT_LEDGER"];
const WS = "ws-1";

beforeEach(() => {
    fake.db = createFakeDb();
    fake.db.t.leads.push(
        { id: "lead-1", workspace_id: WS, email: "jane@example.com", profile_id: "prov-1", person_id: "person-1" },
        { id: "lead-2", workspace_id: WS, email: "other@example.com", profile_id: "prov-2", person_id: null },
        { id: "lead-3", workspace_id: WS, email: "sibling@example.com", profile_id: null, person_id: "person-1" },
    );
    fake.db.t.person_identifiers.push({ workspace_id: WS, person_id: "person-1", kind: "email", value_norm: "jane@example.com" });
    for (const k of FLAGS) delete process.env[k];
});

describe("findEmailSuppression: any of the three lists blocks", () => {
    it("nothing on any list: not suppressed", async () => {
        expect(await findEmailSuppression(WS, "jane@example.com")).toBeNull();
        expect(await isEmailSuppressed(WS, "nobody@example.com")).toBe(false);
    });

    it("channel_suppressions", async () => {
        await suppress({ workspaceId: WS, channel: "email", identifier: "jane@example.com", reason: "unsubscribed", source: "t" });
        expect(await findEmailSuppression(WS, "Jane <JANE@example.com>")).toEqual({ source: "channel_suppressions", reason: "unsubscribed" });
    });

    it("contact_suppressions by the lead that has the address", async () => {
        await suppressContact({ workspaceId: WS, leadIds: ["lead-1"], reason: "stop_request" });
        expect(await findEmailSuppression(WS, "jane@example.com")).toEqual({ source: "contact_suppressions", reason: "stop_request" });
    });

    it("contact_suppressions by the provider id of the lead", async () => {
        await suppressContact({ workspaceId: WS, providerId: "prov-1", reason: "abuse" });
        expect(await findEmailSuppression(WS, "jane@example.com")).toEqual({ source: "contact_suppressions", reason: "abuse" });
    });

    it("contact_suppressions reaches the address through a sibling lead of the same person", async () => {
        await suppressContact({ workspaceId: WS, leadIds: ["lead-3"], reason: "complaint" });
        expect(await findEmailSuppression(WS, "jane@example.com")).toEqual({ source: "contact_suppressions", reason: "complaint" });
    });

    it("contact_suppressions by the lead the send is for, even when the address belongs to nobody else", async () => {
        await suppressContact({ workspaceId: WS, leadIds: ["lead-2"], reason: "stop_request" });
        expect(await findEmailSuppression(WS, "new-address@example.com", { leadId: "lead-2" })).toEqual({ source: "contact_suppressions", reason: "stop_request" });
        expect(await findEmailSuppression(WS, "new-address@example.com", { leadId: "lead-1" })).toBeNull();
    });

    it("email_blacklist", async () => {
        fake.db.t.email_blacklist.push({ workspace_id: WS, email_address: "jane@example.com" });
        expect(await findEmailSuppression(WS, "jane@example.com")).toEqual({ source: "email_blacklist", reason: "blacklisted" });
    });

    it("a lifted contact suppression no longer blocks; another workspace never does", async () => {
        await suppressContact({ workspaceId: WS, leadIds: ["lead-1"], reason: "stop_request" });
        await suppress({ workspaceId: "ws-2", channel: "email", identifier: "other@example.com", reason: "manual", source: "t" });
        fake.db.t.email_blacklist.push({ workspace_id: "ws-2", email_address: "other@example.com" });
        expect(await findEmailSuppression(WS, "other@example.com")).toBeNull();
        await liftSuppression({ workspaceId: WS, leadId: "lead-1", userId: "u1", unignoreLeads: false });
        expect(await findEmailSuppression(WS, "jane@example.com")).toBeNull();
    });
});

describe("recipientGate", () => {
    it("flag off: channel_suppressions is not consulted (identical to master); the two older lists still block", async () => {
        await suppress({ workspaceId: WS, channel: "email", identifier: "jane@example.com", reason: "hard_bounce", source: "t" });
        const before = fake.db.calls.length;
        expect((await recipientGate(WS, ["jane@example.com"])).ok).toBe(true);
        expect(fake.db.calls.slice(before).some((c: any) => /channel_suppressions/.test(c.sql))).toBe(false);
        await suppressContact({ workspaceId: WS, leadIds: ["lead-2"], reason: "stop_request" });
        expect(await recipientGate(WS, ["other@example.com"])).toMatchObject({ ok: false, reason: "suppressed" });
        fake.db.t.email_blacklist.push({ workspace_id: WS, email_address: "bl@example.com" });
        expect(await recipientGate(WS, ["bl@example.com"])).toMatchObject({ ok: false, reason: "blacklisted", recipients: ["bl@example.com"] });
    });

    it("EMAIL_SUPPRESSION_ENFORCED: a hard bounce, complaint, stop or manual entry blocks inbox mail", async () => {
        process.env.EMAIL_SUPPRESSION_ENFORCED = "1";
        for (const reason of ["hard_bounce", "complaint", "stop_request", "abuse", "manual", "withdrawn"] as const) {
            await suppress({ workspaceId: WS, channel: "email", identifier: `${reason}@example.com`, reason, source: "t" });
            expect(await recipientGate(WS, ["fine@example.com", `${reason}@example.com`])).toMatchObject({ ok: false, reason: "suppressed", recipients: [`${reason}@example.com`] });
        }
        expect((await recipientGate(WS, ["fine@example.com"])).ok).toBe(true);
    });

    it("an unsubscribe blocks inbox mail only with EMAIL_UNSUBSCRIBE_BLOCKS_INBOX", async () => {
        process.env.EMAIL_SUPPRESSION_ENFORCED = "1";
        await suppress({ workspaceId: WS, channel: "email", identifier: "unsub@example.com", reason: "unsubscribed", source: "t" });
        expect((await recipientGate(WS, ["unsub@example.com"])).ok).toBe(true);
        expect(await blockedByChannelSuppressions(WS, ["unsub@example.com"])).toEqual([]);
        process.env.EMAIL_UNSUBSCRIBE_BLOCKS_INBOX = "1";
        expect(await recipientGate(WS, ["unsub@example.com"])).toMatchObject({ ok: false, reason: "suppressed", recipients: ["unsub@example.com"] });
    });
});

const stop = { class: "stop", language: "en", rule_id: "en-stop-1", asked_to_stop: true } as any;
const stopInput = (over: any = {}) => ({
    workspaceId: WS, providerId: "prov-1", leads: [{ id: "lead-1" }, { id: "lead-3" }], primaryLead: { id: "lead-1", name: "Jane", campaign_id: null }, detection: stop, messageId: "msg-1", ...over,
});

describe("the consent ledger mirror of the bot's stop and release", () => {
    it("flag off: a stop writes the bot's list only, and nothing touches the ledger tables", async () => {
        await applyContactStop(stopInput());
        expect(fake.db.t.contact_suppressions.length).toBeGreaterThan(0);
        expect(fake.db.t.consent_records).toHaveLength(0);
        expect(fake.db.t.channel_suppressions).toHaveLength(0);
        expect(fake.db.calls.some((c: any) => /consent_records|channel_suppressions/.test(c.sql))).toBe(false);
    });

    it("EMAIL_CONSENT_LEDGER: a stop also writes a withdrawn ledger row and an email suppression for each lead's address, once per message", async () => {
        process.env.EMAIL_CONSENT_LEDGER = "1";
        await applyContactStop(stopInput());
        await applyContactStop(stopInput()); // the same inbound message again
        const rows = fake.db.t.consent_records;
        expect(rows.map((r: any) => r.identifier_norm).sort()).toEqual(["jane@example.com", "sibling@example.com"]);
        expect(rows.every((r: any) => r.status === "withdrawn" && r.source === "stop_detector")).toBe(true);
        expect(await findSuppression(WS, "email", "jane@example.com")).toMatchObject({ reason: "stop_request" });
        expect(await findSuppression(WS, "email", "sibling@example.com")).toMatchObject({ reason: "stop_request" });
        expect(await findSuppression(WS, "email", "other@example.com")).toBeNull();
    });

    it("the mirror runs last: after the lead-ignore update and the cancellations, so a slow mirror cannot delay a stop", async () => {
        process.env.EMAIL_CONSENT_LEDGER = "1";
        const { cancelPendingForLeads } = await import("../services/bot/bot-queue.service.js");
        const order: string[] = [];
        (cancelPendingForLeads as any).mockImplementationOnce(async () => { order.push("cancel"); return 0; });
        const real = fake.db.execute;
        fake.db.execute = async (sql: string, p: any[]) => { if (/^\s*UPDATE leads SET ignored_previous_status/.test(sql)) order.push("ignore"); if (/INSERT IGNORE INTO consent_records/.test(sql)) order.push("mirror"); return real(sql, p); };
        await applyContactStop(stopInput({ leads: [{ id: "lead-1" }] }));
        expect(order.slice(0, 3)).toEqual(["ignore", "cancel", "mirror"]);
    });

    it("an abuse or complaint keeps its own reason in the ledger's suppression", async () => {
        process.env.EMAIL_CONSENT_LEDGER = "1";
        await applyContactStop(stopInput({ detection: { ...stop, class: "complaint" }, leads: [{ id: "lead-2" }], primaryLead: { id: "lead-2" }, providerId: "prov-2", messageId: "msg-2" }));
        expect(await findSuppression(WS, "email", "other@example.com")).toMatchObject({ reason: "complaint" });
    });

    it("a very long Message-ID still reaches the ledger (the source_ref is hashed, not concatenated)", async () => {
        process.env.EMAIL_CONSENT_LEDGER = "1";
        await applyContactStop(stopInput({ leads: [{ id: "lead-1" }], messageId: `<${"m".repeat(400)}@host.test>` }));
        expect(fake.db.t.consent_records).toHaveLength(1);
        expect(fake.db.t.consent_records[0]!.source_ref.length).toBeLessThanOrEqual(191);
    });

    it("an address with a mailto: prefix is matched by the inbox gate like the row that was written", async () => {
        process.env.EMAIL_SUPPRESSION_ENFORCED = "1";
        await suppress({ workspaceId: WS, channel: "email", identifier: "mixed@example.com", reason: "hard_bounce", source: "t" });
        expect(await blockedByChannelSuppressions(WS, ["mailto:Mixed@Example.com", "not an address"])).toEqual(["mixed@example.com"]);
    });

    it("a failing mirror never breaks the stop", async () => {
        process.env.EMAIL_CONSENT_LEDGER = "1";
        const real = fake.db.execute;
        fake.db.execute = async (sql: string, p: any[]) => { if (/consent_records/.test(sql)) throw new Error("db down"); return real(sql, p); };
        const out = await applyContactStop(stopInput());
        expect(out.suppressed).toBe(true);
        expect(fake.db.t.contact_suppressions.length).toBeGreaterThan(0);
    });

    it("a release lifts the mirrored suppression, appends an admin-release row, and leaves an unsubscribe on the same address alone", async () => {
        process.env.EMAIL_CONSENT_LEDGER = "1";
        await applyContactStop(stopInput({ leads: [{ id: "lead-1" }] }));
        expect(await findSuppression(WS, "email", "jane@example.com")).toMatchObject({ reason: "stop_request" });
        await suppress({ workspaceId: WS, channel: "email", identifier: "unsub@example.com", reason: "unsubscribed", source: "t" });
        const out = await liftSuppression({ workspaceId: WS, leadId: "lead-1", userId: "admin-1", unignoreLeads: false, note: "sorted out by phone" });
        expect(out).toMatchObject({ lifted: expect.any(Number) });
        expect(await findEmailSuppression(WS, "jane@example.com")).toBeNull();
        const granted = fake.db.t.consent_records.filter((r: any) => r.status === "granted");
        expect(granted.map((r: any) => r.source)).toEqual(["bot_release"]);
        expect(JSON.parse(granted[0].evidence_json)).toMatchObject({ admin_release: true, released_by: "admin-1", note: "sorted out by phone" });
        expect(await findSuppression(WS, "email", "unsub@example.com")).toMatchObject({ reason: "unsubscribed" });
    });

    it("a release with the flag off leaves the ledger tables alone", async () => {
        await suppress({ workspaceId: WS, channel: "email", identifier: "jane@example.com", reason: "stop_request", source: "t" });
        await suppressContact({ workspaceId: WS, leadIds: ["lead-1"], reason: "stop_request" });
        await liftSuppression({ workspaceId: WS, leadId: "lead-1", userId: "admin-1", unignoreLeads: false });
        expect(await findSuppression(WS, "email", "jane@example.com")).not.toBeNull();
        expect(fake.db.t.consent_records).toHaveLength(0);
    });
});
