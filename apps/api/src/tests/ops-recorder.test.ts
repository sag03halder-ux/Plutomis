import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ execute: mocks.execute }));

import { captureError, classifyJobResult, recordJobRun, recordUnipileEvent, unipileAccountFromUrl } from "../services/ops-recorder.service.js";

beforeEach(() => { mocks.execute.mockReset(); mocks.execute.mockResolvedValue({ affectedRows: 1 }); });

describe("classifyJobResult", () => {
    it("calls a job that returned success:false soft_failed and keeps its reason, because BullMQ counts it as completed", () => {
        expect(classifyJobResult({ success: false, reason: "unknown_job" })).toEqual({ status: "soft_failed", reason: "unknown_job" });
        expect(classifyJobResult({ success: false, error: "smtp refused" })).toEqual({ status: "soft_failed", reason: "smtp refused" });
        expect(classifyJobResult({ success: false })).toEqual({ status: "soft_failed", reason: "success:false" });
    });
    it("calls everything else completed", () => {
        for (const r of [{ success: true }, undefined, null, "ok", 5, { processed: 3 }]) expect(classifyJobResult(r)).toEqual({ status: "completed", reason: null });
    });
});

describe("recordJobRun", () => {
    it("stores the run with a short result summary", async () => {
        await recordJobRun({ queue: "cron-orchestration", jobName: "cron:daily-leads", status: "completed", durationMs: 1200, result: { added: 14 } });
        const [sql, args] = mocks.execute.mock.calls[0];
        expect(sql).toContain("INSERT INTO job_runs");
        expect(args.slice(1, 7)).toEqual(["cron-orchestration", "cron:daily-leads", "completed", 1, 1200, null]);
        expect(args[7]).toBe('{"added":14}');
    });
    it("cuts a long error and a huge result, and never throws", async () => {
        await recordJobRun({ queue: "q", jobName: "j", status: "failed", error: "e".repeat(900), result: { big: "x".repeat(5000) } });
        expect(mocks.execute.mock.calls[0][1][6].length).toBe(500);
        expect(mocks.execute.mock.calls[0][1][7].length).toBe(800);
        mocks.execute.mockRejectedValueOnce(new Error("db down"));
        const warn = vi.fn();
        await expect(recordJobRun({ queue: "q", jobName: "j", status: "failed" }, { warn })).resolves.toBeUndefined();
        expect(warn).toHaveBeenCalled();
    });
});

describe("captureError", () => {
    it("groups by fingerprint, counts occurrences, and reopens a resolved bug that comes back", async () => {
        await captureError({ source: "http", error: { name: "Error", message: "Lead 12 not found", stack: "Error: x\n    at h (/app/dist/a.js:1:1)" }, method: "POST", route: "/api/v1/leads/:id", statusCode: 500, userId: "u1", workspaceId: "w1", requestId: "req-9" });
        const [sql, args] = mocks.execute.mock.calls[0];
        expect(sql).toContain("ON DUPLICATE KEY UPDATE occurrences = occurrences + 1");
        expect(sql).toContain("state = IF(state = 'resolved', 'open', state)");
        expect(args[0]).toMatch(/^[0-9a-f]{40}$/);
        expect(args[5]).toBe("Lead <n> not found");                  // the message is stored normalised, so the line reads the same for every record
        expect(args.slice(-3)).toEqual(["u1", "w1", "req-9"]);
    });
    it("never throws", async () => {
        mocks.execute.mockRejectedValueOnce(new Error("db down"));
        await expect(captureError({ source: "job", error: { message: "x" } })).resolves.toBeUndefined();
    });
});

describe("unipile events", () => {
    it("reads the account out of a URL", () => {
        expect(unipileAccountFromUrl("https://api1.unipile.com/api/v1/users/x?linkedin_sections=*&account_id=abc%2B1")).toBe("abc+1");
        expect(unipileAccountFromUrl("https://x/y")).toBeNull();
    });
    it("counts a failed call per account, day and status, and does nothing without an account", async () => {
        await recordUnipileEvent("acc-1", 429);
        const [sql, args] = mocks.execute.mock.calls[0];
        expect(sql).toContain("INSERT INTO unipile_events");
        expect(args[1]).toBe("acc-1"); expect(args[2]).toBe(429);
        expect(args[0]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        mocks.execute.mockClear();
        await recordUnipileEvent(null, 429);
        expect(mocks.execute).not.toHaveBeenCalled();
        mocks.execute.mockRejectedValueOnce(new Error("x"));
        await expect(recordUnipileEvent("a", 500)).resolves.toBeUndefined();
    });
});
