/** Funnel definitions: status evidence from the Outreach ranking, SQL shape, rates, insights, the retired endpoint. */
import { describe, expect, it } from "vitest";
import { LEAD_STATUS_PROGRESSION } from "@plutomis/shared-constants";
import { biggestLeak } from "../services/funnel/insights.js";
import { makeRate } from "../services/funnel/rates.js";
import {
    DEAD_END_STATUSES, STAGE_KEYS, STATUS_EVIDENCE, UNTRACKED_KEYS, directSql, funnelConditions, parseStage, reachedFlag, reachedSql, statusEvidence, stateFlag, stateSql,
} from "../services/funnel/stages.js";

describe("status evidence follows the Outreach ranking", () => {
    it("maps every ranked status to a stage or to nothing, deterministically", () => {
        const got = Object.fromEntries(Object.keys(LEAD_STATUS_PROGRESSION).map((s) => [s, statusEvidence(s)]));
        expect(got).toMatchObject({
            replied: "replied", messaged: "first_message", sending_message: "accepted", accepted: "accepted", connection_sent: "request_sent",
            sending_connection: null, viewing_profile: null, initialized: null, pending: null, completed: null,
            declined: null, failed: null, withdrawn: null, paused: null, archived: null, bounced: null, cancelled: null,
        });
        expect(statusEvidence("profile_viewed")).toBe("profile_viewed");
        expect(statusEvidence("ignored")).toBeNull();
        expect(STATUS_EVIDENCE.accepted).toEqual(expect.arrayContaining(["accepted", "sending_message"]));
    });
    it("a lead that only has a status is counted at that stage and every earlier one", () => {
        expect(reachedSql("accepted")).toContain("'messaged'");
        expect(reachedSql("accepted")).toContain("'replied'");
        expect(reachedSql("replied")).not.toContain("'messaged'");
    });
    it("ignored leads are read through their previous status", () => {
        expect(directSql("accepted")).toContain("ignored_previous_status");
    });
});

describe("SQL builders", () => {
    it("only fixed text and placeholders: a hostile stage, state or anchor never reaches SQL", () => {
        for (const bad of ["x'; DROP TABLE leads; --", "replied) OR (1=1", "meeting_booked", "nope"]) expect(() => funnelConditions({ stage: bad })).toThrow();
        expect(() => funnelConditions({ stage: "replied", state: "x' OR 1=1" })).toThrow(/state must be/);
        expect(() => funnelConditions({ stage: "replied", anchor: "x", from: new Date(), to: new Date() })).toThrow(/anchor/);
        const ok = funnelConditions({ stage: "accepted", state: "waiting", anchor: "added_in_period", from: new Date("2026-10-01T00:00:00Z"), to: new Date("2026-11-01T00:00:00Z") });
        expect(ok.params).toHaveLength(2);
        expect(ok.conditions.join(" ")).not.toMatch(/2026/);
        expect(ok.conditions.filter((c) => c.includes("?"))).toHaveLength(2);
    });
    it("not tracked stages are refused with a plain message, never counted as zero", () => {
        for (const k of UNTRACKED_KEYS) expect(() => parseStage(k)).toThrow(/not tracked yet/);
        expect(() => stateSql("replied", "moved_on")).toThrow(/Nothing after replied/);
        expect(() => stateFlag("replied", "moved_on")).toThrow(/Nothing after replied/);
    });
    it("dead ends are the statuses that end a lead's path", () => {
        expect(DEAD_END_STATUSES).toEqual(expect.arrayContaining(["declined", "failed", "bounced", "withdrawn", "cancelled", "unavailable", "archived", "completed", "ignored"]));
        expect(DEAD_END_STATUSES).not.toContain("paused");
        expect(DEAD_END_STATUSES).not.toContain("replied");
    });
    it("the flag form and the column form of reached name the same stages", () => {
        expect(reachedFlag("added")).toBe("1");
        expect(reachedFlag("accepted")).toBe("(t.d3 OR t.d4 OR t.d5)");
    });
});

describe("rates", () => {
    it("denominator 0: no rate; under 5 counts only; under 20 directional; otherwise a plain rate", () => {
        expect(makeRate(0, 0)).toEqual({ numerator: 0, denominator: 0, rate: null, directional: true, counts_only: true });
        expect(makeRate(2, 4)).toMatchObject({ rate: null, counts_only: true, directional: true });
        expect(makeRate(6, 12)).toMatchObject({ rate: 0.5, counts_only: false, directional: true });
        expect(makeRate(30, 100)).toMatchObject({ rate: 0.3, counts_only: false, directional: false });
        expect(makeRate(20, 20).directional).toBe(false);
        expect(makeRate(5, 5)).toMatchObject({ rate: 1, counts_only: false });
    });
    it("never gives a rate above 100 percent or a negative one", () => {
        expect(makeRate(9, 5).numerator).toBe(5);
        expect(makeRate(-1, 10).numerator).toBe(0);
    });
});

describe("biggest leak", () => {
    const stage = (key: string, reached: number, waiting: number, ended: number, ignored_not_moved = 0) => ({ key, label: key, reached, waiting, ended, ignored_not_moved });
    it("picks the pair with the largest drop-off among samples of 20 or more and never starts at the import step", () => {
        const leak = biggestLeak([stage("added", 500, 300, 0), stage("profile_viewed", 200, 20, 5), stage("request_sent", 180, 100, 30), stage("accepted", 50, 30, 10), stage("first_message", 40, 5, 5), stage("replied", 10, 5, 0)]);
        expect(leak).toMatchObject({ from_stage: "request_sent", to_stage: "accepted", lost: 130, waiting: 100, ended: 30, sample: 180, directional: false });
    });
    it("leaves ignored leads out of the drop-off", () => {
        const leak = biggestLeak([stage("added", 100, 0, 0), stage("profile_viewed", 100, 30, 10, 10), stage("request_sent", 60, 0, 0), stage("accepted", 0, 0, 0), stage("first_message", 0, 0, 0), stage("replied", 0, 0, 0)]);
        expect(leak).toMatchObject({ sample: 90, lost: 30, ended: 0, waiting: 30 });
    });
    it("a small sample is only chosen when no larger one has a drop-off, and is marked directional", () => {
        const small = biggestLeak([stage("added", 30, 0, 0), stage("profile_viewed", 10, 6, 0), stage("request_sent", 4, 1, 0), stage("accepted", 3, 0, 0), stage("first_message", 2, 0, 0), stage("replied", 1, 0, 0)]);
        expect(small).toMatchObject({ from_stage: "profile_viewed", directional: true, sample: 10 });
        const none = biggestLeak([stage("added", 3, 0, 0), stage("profile_viewed", 3, 3, 0), stage("request_sent", 0, 0, 0), stage("accepted", 0, 0, 0), stage("first_message", 0, 0, 0), stage("replied", 0, 0, 0)]);
        expect(none).toBeNull();
    });
    it("returns nothing when nothing is lost", () => {
        expect(biggestLeak([stage("added", 50, 0, 0), stage("profile_viewed", 50, 0, 0), stage("request_sent", 50, 0, 0), stage("accepted", 50, 0, 0), stage("first_message", 50, 0, 0), stage("replied", 50, 0, 0)])).toBeNull();
    });
});
