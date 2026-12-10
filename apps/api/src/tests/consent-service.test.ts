import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeDb } from "./helpers/consent-fake-db.js";

const fake = vi.hoisted(() => ({ db: null as any }));
vi.mock("@plutomis/db", () => ({
    execute: (...a: any[]) => fake.db.execute(...a),
    query: (...a: any[]) => fake.db.query(...a),
    queryOne: (...a: any[]) => fake.db.queryOne(...a),
}));

import { ACTIVITY_ACTIONS, ENTITY_TYPES } from "@plutomis/shared-constants";
import { adminLift, ConsentError, findSuppression, isSuppressed, liftChannelSuppression, normaliseIdentifier, recordConsent, suppress } from "../services/consent.service.js";

describe("shared constants (built dist)", () => {
    it("knows the four marketing actions and the email_account entity", () => {
        for (const a of ["consent.changed", "email.unsubscribed", "email.bounced", "email.complained"]) expect(ACTIVITY_ACTIONS).toContain(a);
        expect(ENTITY_TYPES).toContain("email_account");
    });
});

describe("consent ledger and suppressions", () => {
    beforeEach(() => {
        fake.db = createFakeDb();
        fake.db.t.email_accounts.push({ id: "acct-1", workspace_id: "ws-1", status: "active" });
        fake.db.t.leads.push({ id: "lead-1", workspace_id: "ws-1", email: "jane@example.com", person_id: "person-1" });
    });

    it("normalises identifiers per channel and refuses bad ones", async () => {
        expect(normaliseIdentifier("email", " Jane@Example.COM ")).toBe("jane@example.com");
        expect(normaliseIdentifier("sms", "+44 7700 900123")).toBe("+447700900123");
        expect(normaliseIdentifier("linkedin", " ACoAAB123 ")).toBe("acoaab123");
        expect(normaliseIdentifier("email", "nope")).toBeNull();
        await expect(recordConsent({ workspaceId: "ws-1", channel: "email", identifier: "nope", status: "granted", source: "t" })).rejects.toThrow(ConsentError);
        await expect(recordConsent({ workspaceId: "ws-1", channel: "fax", identifier: "a@b.co", status: "granted", source: "t" })).rejects.toThrow(/Unknown channel/);
        await expect(recordConsent({ workspaceId: "ws-1", channel: "email", identifier: "a@b.co", status: "maybe" as any, source: "t" })).rejects.toThrow(/Unknown consent status/);
        await expect(recordConsent({ workspaceId: "ws-1", channel: "email", identifier: "a@b.co", status: "granted", source: "t", legalBasis: "vibes" as any })).rejects.toThrow(/legal basis/);
    });

    it("a grant is a ledger row and suppresses nothing", async () => {
        const r = await recordConsent({ workspaceId: "ws-1", channel: "email", identifier: "Jane@example.com", status: "granted", legalBasis: "consent", source: "signup_form", sourceRef: "f1", leadId: "lead-1", evidence: { ip: "1.2.3.4" } });
        expect(r).toMatchObject({ created: true, suppressed: false, identifier: "jane@example.com" });
        expect(fake.db.t.consent_records[0]).toMatchObject({ person_id: "person-1", legal_basis: "consent", status: "granted" });
        expect(JSON.parse(fake.db.t.consent_records[0]!.evidence_json)).toEqual({ ip: "1.2.3.4" });
        expect(await isSuppressed("ws-1", "email", "jane@example.com")).toBe(false);
        expect(fake.db.t.activity_events.map((e: any) => e.action)).toEqual(["consent.changed"]);
    });

    it("a withdrawal or unsubscribe writes the ledger, the suppression and the event, once per source_ref", async () => {
        const args = { workspaceId: "ws-1", channel: "email", identifier: "jane@example.com", status: "unsubscribed" as const, source: "unsubscribe_link", sourceRef: "r1", leadId: "lead-1" };
        expect((await recordConsent(args)).created).toBe(true);
        expect((await recordConsent(args)).created).toBe(false);
        expect(fake.db.t.consent_records).toHaveLength(1);
        expect(fake.db.t.channel_suppressions).toHaveLength(1);
        expect(await findSuppression("ws-1", "email", "JANE@example.com")).toMatchObject({ reason: "unsubscribed", person_id: "person-1" });
        expect(fake.db.t.activity_events.filter((e: any) => e.action === "consent.changed")).toHaveLength(1);
    });

    it("suppressions are per workspace and per channel", async () => {
        await suppress({ workspaceId: "ws-1", channel: "email", identifier: "a@b.co", reason: "manual", source: "t" });
        expect(await isSuppressed("ws-1", "email", "a@b.co")).toBe(true);
        expect(await isSuppressed("ws-2", "email", "a@b.co")).toBe(false);
        expect(await isSuppressed("ws-1", "sms", "a@b.co")).toBe(false);
    });

    it("the first reason wins; a released row is switched back on with the new reason", async () => {
        const base = { workspaceId: "ws-1", channel: "email", identifier: "a@b.co", source: "t" };
        expect((await suppress({ ...base, reason: "hard_bounce" })).created).toBe(true);
        expect((await suppress({ ...base, reason: "manual" })).created).toBe(false);
        expect((await findSuppression("ws-1", "email", "a@b.co"))?.reason).toBe("hard_bounce");
        expect(await liftChannelSuppression({ workspaceId: "ws-1", channel: "email", identifier: "a@b.co", userId: "u1" })).toBe(true);
        expect(await isSuppressed("ws-1", "email", "a@b.co")).toBe(false);
        expect((await suppress({ ...base, reason: "complaint" })).reactivated).toBe(true);
        expect((await findSuppression("ws-1", "email", "a@b.co"))?.reason).toBe("complaint");
    });

    it("a later grant releases nothing unless asked (and then an unsubscribe or withdrawal, never a hard bounce)", async () => {
        await recordConsent({ workspaceId: "ws-1", channel: "email", identifier: "a@b.co", status: "unsubscribed", source: "u", sourceRef: "1" });
        await recordConsent({ workspaceId: "ws-1", channel: "email", identifier: "a@b.co", status: "granted", source: "form", sourceRef: "2" });
        expect(await isSuppressed("ws-1", "email", "a@b.co")).toBe(true);
        await recordConsent({ workspaceId: "ws-1", channel: "email", identifier: "a@b.co", status: "granted", source: "form", sourceRef: "3", liftsSuppression: true });
        expect(await isSuppressed("ws-1", "email", "a@b.co")).toBe(false);
        await suppress({ workspaceId: "ws-1", channel: "email", identifier: "bad@b.co", reason: "hard_bounce", source: "dsn" });
        await recordConsent({ workspaceId: "ws-1", channel: "email", identifier: "bad@b.co", status: "granted", source: "form", sourceRef: "4", liftsSuppression: true });
        expect(await isSuppressed("ws-1", "email", "bad@b.co")).toBe(true);
    });

    it("an address with no lead and no mailbox still records the row (no event, no failure)", async () => {
        const r = await recordConsent({ workspaceId: "ws-1", channel: "email", identifier: "stranger@example.org", status: "withdrawn", source: "manual", sourceRef: "m1" });
        expect(r.created).toBe(true);
        expect(fake.db.t.activity_events).toHaveLength(0);
    });

    it("finds the lead by address for the event when only the address is known", async () => {
        await recordConsent({ workspaceId: "ws-1", channel: "email", identifier: "jane@example.com", status: "withdrawn", source: "manual", sourceRef: "m2" });
        expect(fake.db.t.activity_events[0]).toMatchObject({ entity_type: "lead", entity_id: "lead-1" });
    });

    it("an event on a mailbox of another workspace is refused by the real entity check, and the ledger row survives", async () => {
        await recordConsent({ workspaceId: "ws-2", channel: "email", identifier: "x@y.co", status: "withdrawn", source: "manual", sourceRef: "m3", emailAccountId: "acct-1" });
        expect(fake.db.t.consent_records).toHaveLength(1);
        expect(fake.db.t.activity_events).toHaveLength(0);
    });
});


describe("recordConsent without a sourceRef, and the admin lift", () => {
    beforeEach(() => {
        fake.db = createFakeDb();
        fake.db.t.leads.push({ id: "lead-1", workspace_id: "ws-1", email: "jane@example.com", person_id: "person-1" });
    });

    it("a missing sourceRef becomes a deterministic one: the same call twice is one row", async () => {
        const a = await recordConsent({ workspaceId: "ws-1", channel: "email", identifier: "a@b.co", status: "withdrawn", source: "manual" });
        const b = await recordConsent({ workspaceId: "ws-1", channel: "email", identifier: "A@B.co", status: "withdrawn", source: "manual" });
        expect(a.created).toBe(true);
        expect(b.created).toBe(false);
        expect(b.id).toBe(a.id);
        expect(fake.db.t.consent_records).toHaveLength(1);
        expect(fake.db.t.consent_records[0]!.source_ref).toMatch(/^auto:[0-9a-f]{40}$/);
    });

    it("a re-subscribe (granted + liftsSuppression) releases a stop request, abuse and complaint, never a hard bounce", async () => {
        for (const reason of ["stop_request", "abuse", "complaint"] as const) {
            await suppress({ workspaceId: "ws-1", channel: "email", identifier: `${reason}@b.co`, reason, source: "t" });
            await recordConsent({ workspaceId: "ws-1", channel: "email", identifier: `${reason}@b.co`, status: "granted", source: "form", sourceRef: reason, liftsSuppression: true });
            expect(await isSuppressed("ws-1", "email", `${reason}@b.co`)).toBe(false);
        }
        await suppress({ workspaceId: "ws-1", channel: "email", identifier: "bad@b.co", reason: "hard_bounce", source: "t" });
        await recordConsent({ workspaceId: "ws-1", channel: "email", identifier: "bad@b.co", status: "granted", source: "form", sourceRef: "hb", liftsSuppression: true });
        expect(await isSuppressed("ws-1", "email", "bad@b.co")).toBe(true);
    });

    const lift = (identifier: string, over: any = {}) => adminLift({ workspaceId: "ws-1", channel: "email", identifier, userId: "admin-1", note: "checked with the customer", source: "admin_lift", ...over });

    it("an admin may lift a hard bounce or a manual entry; the row is kept, a granted ledger row marks it as an admin release, and an event is written", async () => {
        await suppress({ workspaceId: "ws-1", channel: "email", identifier: "jane@example.com", reason: "hard_bounce", source: "t" });
        const r = await lift("jane@example.com");
        expect(r).toEqual({ status: "lifted", reason: "hard_bounce" });
        expect(await isSuppressed("ws-1", "email", "jane@example.com")).toBe(false);
        expect(fake.db.t.channel_suppressions).toHaveLength(1);
        expect(fake.db.t.channel_suppressions[0]).toMatchObject({ lifted_by_user_id: "admin-1" });
        const row = fake.db.t.consent_records.find((c: any) => c.status === "granted");
        expect(row).toBeTruthy();
        expect(JSON.parse(row.evidence_json)).toMatchObject({ admin_release: true, released_by: "admin-1", previous_reason: "hard_bounce", note: "checked with the customer" });
        expect(fake.db.t.activity_events.map((e: any) => e.action)).toContain("consent.changed");
        await suppress({ workspaceId: "ws-1", channel: "email", identifier: "m@b.co", reason: "manual", source: "t" });
        expect((await lift("m@b.co")).status).toBe("lifted");
    });

    it("an admin cannot lift unsubscribed, withdrawn, stop request, abuse or complaint", async () => {
        for (const reason of ["unsubscribed", "withdrawn", "stop_request", "abuse", "complaint"] as const) {
            await suppress({ workspaceId: "ws-1", channel: "email", identifier: `${reason}@b.co`, reason, source: "t" });
            expect(await lift(`${reason}@b.co`)).toEqual({ status: "refused", reason });
            expect(await isSuppressed("ws-1", "email", `${reason}@b.co`)).toBe(true);
        }
        expect(fake.db.t.consent_records.filter((c: any) => c.status === "granted")).toHaveLength(0);
    });

    it("with no lead the event hangs on the mailbox when one is given; with neither, the consent row is the audit record and no event is invented", async () => {
        fake.db.t.email_accounts.push({ id: "acct-1", workspace_id: "ws-1", status: "active" });
        await suppress({ workspaceId: "ws-1", channel: "email", identifier: "nolead@elsewhere.test", reason: "manual", source: "t" });
        await lift("nolead@elsewhere.test");
        expect(fake.db.t.activity_events).toHaveLength(0);
        expect(fake.db.t.consent_records.filter((c: any) => c.status === "granted")).toHaveLength(1);
        await suppress({ workspaceId: "ws-1", channel: "email", identifier: "nolead2@elsewhere.test", reason: "manual", source: "t" });
        await lift("nolead2@elsewhere.test", { emailAccountId: "acct-1" });
        const ev = fake.db.t.activity_events.filter((e: any) => e.action === "consent.changed");
        expect(ev).toHaveLength(1);
        expect(ev[0]).toMatchObject({ entity_type: "email_account", entity_id: "acct-1" });
    });

    it("answers not_found for an address that is not suppressed, and refuses a bad address", async () => {
        expect(await lift("nobody@b.co")).toEqual({ status: "not_found" });
        await expect(lift("not-an-address")).rejects.toBeInstanceOf(ConsentError);
    });
});
