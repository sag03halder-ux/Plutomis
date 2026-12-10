import { beforeEach, describe, expect, it, vi } from "vitest";
import { recordOrganicSignup } from "../services/organic-signup-attribution.service.js";
import { execute } from "@plutomis/db";

vi.mock("@plutomis/db", () => ({ execute: vi.fn() }));

const now = 1796130000;

describe("recordOrganicSignup", () => {
    beforeEach(() => vi.clearAllMocks());

    it("uses the authenticated ID and signup timestamp and preserves attribution on retry", async () => {
        await recordOrganicSignup("current-account", {
            landing: "/compare/heyreach",
            seenAt: now - 60,
            userId: "untrusted-account",
        }, now);
        expect(execute).toHaveBeenCalledWith(expect.stringContaining("AND createdAt >= TIMESTAMPADD(SECOND, ?,"), [
            "/compare/heyreach", "current-account", now - 60,
        ]);
        expect(execute).toHaveBeenCalledWith(expect.stringContaining("ON DUPLICATE KEY UPDATE"), expect.any(Array));
    });

    it("ignores unsuited paths and stale, missing, or future timestamps", async () => {
        for (const value of [
            null,
            { landing: "/compare/heyreach?private=1", seenAt: now },
            { landing: "https://plutomis.com/", seenAt: now },
            { landing: "/compare/heyreach", seenAt: now - 86401 },
            { landing: "/compare/heyreach", seenAt: now + 1 },
            { landing: "/compare/heyreach", seenAt: String(now) },
        ]) {
            await recordOrganicSignup("current-account", value, now);
        }
        expect(execute).not.toHaveBeenCalled();
    });
});
describe("organic signup origins", () => {
    it("accepts the app's production addresses, the new one and the old one, and nothing else", async () => {
        const { isOrganicAttributionOrigin } = await import("../services/organic-signup-attribution.service.js");
        expect(isOrganicAttributionOrigin("https://app.plutomis.com")).toBe(true);
        expect(isOrganicAttributionOrigin("https://app.plutomis.com")).toBe(true);
        for (const o of ["https://dev.plutomis.com", "http://app.plutomis.com", "https://app.plutomis.com.evil.example", undefined, null, ""]) expect(isOrganicAttributionOrigin(o)).toBe(false);
    });
});
