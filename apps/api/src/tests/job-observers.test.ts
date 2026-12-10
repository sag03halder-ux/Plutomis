import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ recordJobRun: vi.fn(), captureError: vi.fn() }));
vi.mock("../services/ops-recorder.service.js", async (orig) => ({ ...(await orig<any>()), recordJobRun: mocks.recordJobRun, captureError: mocks.captureError }));

import { attachJobObservers } from "../queues/job-observers.js";

const worker = (name: string) => Object.assign(new EventEmitter(), { name }) as any;
const job = (over: any = {}) => ({ name: "cron:daily-leads", attemptsMade: 0, processedOn: 1000, finishedOn: 2500, opts: { attempts: 3 }, ...over });
beforeEach(() => { mocks.recordJobRun.mockReset(); mocks.captureError.mockReset(); });

describe("attachJobObservers", () => {
    it("records every cron run with its duration and result", () => {
        const w = worker("cron-orchestration"); attachJobObservers([w]);
        w.emit("completed", job(), { success: true, added: 14 });
        expect(mocks.recordJobRun).toHaveBeenCalledWith(expect.objectContaining({ queue: "cron-orchestration", jobName: "cron:daily-leads", status: "completed", durationMs: 1500, attempt: 1, result: { success: true, added: 14 } }), undefined);
    });
    it("records a cron that completed with success:false as soft_failed, with the reason", () => {
        const w = worker("cron-orchestration"); attachJobObservers([w]);
        w.emit("completed", job({ name: "cron:billing" }), { success: false, reason: "stripe key missing" });
        expect(mocks.recordJobRun).toHaveBeenCalledWith(expect.objectContaining({ status: "soft_failed", error: "stripe key missing" }), undefined);
    });
    it("records a cron whose name no worker handles as a stub, not a failure, but an unknown job in any other queue as a soft failure", () => {
        const cron = worker("cron-orchestration"); const action = worker("action-send-connection"); attachJobObservers([cron, action]);
        cron.emit("completed", job({ name: "cron:calendar-sync" }), { success: false, reason: "unknown_job" });
        expect(mocks.recordJobRun).toHaveBeenLastCalledWith(expect.objectContaining({ queue: "cron-orchestration", jobName: "cron:calendar-sync", status: "stub" }), undefined);
        action.emit("completed", job({ name: "mystery" }), { success: false, reason: "unknown_job" });
        expect(mocks.recordJobRun).toHaveBeenLastCalledWith(expect.objectContaining({ queue: "action-send-connection", status: "soft_failed" }), undefined);
    });
    it("does not record the successes of the action queues (thousands a day), but does record their soft failures", () => {
        const w = worker("action-send-connection"); attachJobObservers([w]);
        w.emit("completed", job({ name: "send-connection" }), { success: true });
        expect(mocks.recordJobRun).not.toHaveBeenCalled();
        w.emit("completed", job({ name: "send-connection" }), { success: false, reason: "unknown_job" });
        expect(mocks.recordJobRun).toHaveBeenCalledWith(expect.objectContaining({ queue: "action-send-connection", status: "soft_failed" }), undefined);
    });
    it("records every failed attempt of any queue, but groups it as an error only once the attempts are used up", () => {
        const w = worker("email-send"); attachJobObservers([w]);
        w.emit("failed", job({ name: "send", attemptsMade: 1 }), new Error("smtp refused"));
        expect(mocks.recordJobRun).toHaveBeenCalledWith(expect.objectContaining({ queue: "email-send", status: "failed", attempt: 1, error: "smtp refused" }), undefined);
        expect(mocks.captureError).not.toHaveBeenCalled();
        w.emit("failed", job({ name: "send", attemptsMade: 3 }), new Error("smtp refused"));
        expect(mocks.recordJobRun).toHaveBeenCalledTimes(2);
        expect(mocks.captureError).toHaveBeenCalledWith(expect.objectContaining({ source: "job", route: "email-send:send" }), undefined);
    });
    it("handles a failure with no job (a stalled job) and a worker error without throwing", () => {
        const w = worker("lead-import"); attachJobObservers([w], { error: vi.fn() });
        expect(() => w.emit("failed", undefined, new Error("stalled"))).not.toThrow();
        expect(() => w.emit("error", new Error("redis connection lost"))).not.toThrow();
        expect(mocks.captureError).toHaveBeenCalledWith(expect.objectContaining({ source: "process", route: "worker:lead-import" }), expect.anything());
    });
    it("watches every worker it is given", () => {
        const a = worker("cron-orchestration"), b = worker("email-send"); attachJobObservers([a, b]);
        expect(a.listenerCount("failed")).toBe(1); expect(b.listenerCount("failed")).toBe(1); expect(b.listenerCount("error")).toBe(1);
    });
});
