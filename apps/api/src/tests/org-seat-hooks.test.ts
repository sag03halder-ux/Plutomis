/**
 * The seat hook slots: no-op defaults, registration, and the guarantee that a failing hook never breaks the caller.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { getSeatHooks, resetSeatHooks, safely, setSeatHooks } from "../services/seat-hooks.js";

afterEach(() => resetSeatHooks());

describe("seat hooks", () => {
    it("defaults are harmless no-ops", async () => {
        const h = getSeatHooks();
        await expect(h.onMemberAccepted({ orgId: "o", userId: "u", assignSeat: true })).resolves.toBeUndefined();
        await expect(h.onMemberRemoved({ orgId: "o", userId: "u" })).resolves.toBeUndefined();
        await expect(h.reservedSeats("o")).resolves.toBe(0);
        await expect(h.checkSeatAvailable("o")).resolves.toBe(true);
        await expect(h.seatFor("o", "u")).resolves.toBe(false);
    });

    it("a registration replaces only what it provides", async () => {
        setSeatHooks({ seatFor: async (_o, u) => u === "holder", reservedSeats: async () => 2 });
        const h = getSeatHooks();
        expect(await h.seatFor("o", "holder")).toBe(true);
        expect(await h.seatFor("o", "other")).toBe(false);
        expect(await h.reservedSeats("o")).toBe(2);
        expect(await h.checkSeatAvailable("o")).toBe(true);
    });

    it("safely logs and falls back when a hook throws", async () => {
        const warn = vi.fn();
        const value = await safely("seatFor", async () => { throw new Error("db down"); }, false, { warn });
        expect(value).toBe(false);
        expect(warn).toHaveBeenCalledWith(expect.objectContaining({ hook: "seatFor", err: "db down" }), expect.any(String));
        expect(await safely("ok", async () => 7, 0)).toBe(7);
    });
});
