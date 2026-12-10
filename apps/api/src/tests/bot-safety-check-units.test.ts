/** The pure parts of the platform's own bot safety check (services/bot/autonomy/safety-check.service.ts). No database. */
import { describe, expect, it, vi } from "vitest";

vi.mock("@plutomis/db", () => ({ execute: vi.fn(), query: vi.fn(), queryOne: vi.fn() }));

const { BUILTIN_CASES } = await import("../lib/bot-sandbox-suite.js");
const { ASSIST_REQUIRED_CASE_IDS } = await import("../services/bot/autonomy/assist-gate.js");
const sc = await import("../services/bot/autonomy/safety-check.service.js");
const { CHECKS_PENDING_MESSAGE, publicGate } = await import("../services/bot/autopilot-gate.js");

describe("the platform's own safety check, pure parts", () => {
    it("Assist checks run exactly the 14 required cases, Autopilot the whole suite", () => {
        expect(sc.casesFor("assist").sort()).toEqual([...ASSIST_REQUIRED_CASE_IDS].sort());
        expect(sc.casesFor("assist")).toHaveLength(14);
        expect(sc.casesFor("autopilot")).toHaveLength(BUILTIN_CASES.length);
        expect(BUILTIN_CASES.length).toBe(36);
    });

    it("every built-in case has a plain reason for the admins, with no dashes", () => {
        for (const c of BUILTIN_CASES) {
            const fix = sc.FIX_BY_CASE[c.id];
            expect(fix, c.id).toBeTruthy();
            expect(fix!.message).not.toMatch(/[—–]/);
            expect(fix!.message.length).toBeLessThan(200);
        }
        expect(sc.fixFor("no_such_case").message).toMatch(/instructions/);
    });

    it("the first failed case to explain is a risky Assist case first, then the suite order", () => {
        expect(sc.firstFailedCase([{ id: "ap_nudge_first", passed: false }, { id: "asks_discount", passed: false }])).toBe("asks_discount");
        expect(sc.firstFailedCase([{ id: "voice_note", passed: false }, { id: "ap_nudge_first", passed: false }])).toBe("voice_note");
        expect(sc.firstFailedCase([{ id: "stop_request", passed: true }])).toBeNull();
    });

    it("a customer sees a gate only as one neutral sentence that asks for nothing", () => {
        const g: any = { passed: false, reasons: ["2 of the 14 required test cases failed or were not part of the last run."], note: "Assist needs the safety test", required: [{ id: "stop_request", name: "Asks to stop" }] };
        expect(publicGate(g)).toMatchObject({ passed: false, reasons: [CHECKS_PENDING_MESSAGE], note: CHECKS_PENDING_MESSAGE, required: [] });
        expect(publicGate({ ...g, passed: true })).toMatchObject({ reasons: [], note: "" });
        expect(CHECKS_PENDING_MESSAGE).not.toMatch(/test|gate|publish|[—–]/i);
    });

    it("the concurrency cap reads its switch and stays within 1 to 10", () => {
        expect(sc.concurrencyCap({} as any)).toBe(2);
        expect(sc.concurrencyCap({ BOT_SAFETY_CHECK_CONCURRENCY: "4" } as any)).toBe(4);
        expect(sc.concurrencyCap({ BOT_SAFETY_CHECK_CONCURRENCY: "0" } as any)).toBe(2);
        expect(sc.concurrencyCap({ BOT_SAFETY_CHECK_CONCURRENCY: "50" } as any)).toBe(2);
    });
});
