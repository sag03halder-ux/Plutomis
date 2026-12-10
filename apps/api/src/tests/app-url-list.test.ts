/**
 * APP_URL may be a comma list (first = the address links are written with, all = allowed browser origins). Before 2026-12-04 several places read the
 * whole variable as one address, so a list would have produced broken links.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@plutomis/db", () => ({ queryOne: vi.fn(), query: vi.fn(), execute: vi.fn(), getPool: vi.fn(() => ({})) }));
vi.mock("../lib/unipile.js", () => ({ getUnipileConfig: () => ({ apiKey: "k", apiUrl: "https://unipile.test" }), applyUnipileAuthDomain: (u: string) => u, unipileFetch: vi.fn() }));
vi.mock("../middleware/workspace-guard.js", () => ({ userCanAccessWorkspace: vi.fn(), verifyWorkspaceAccess: vi.fn() }));
vi.mock("../services/seat-assignments.service.js", () => ({ checkConnectAllowed: vi.fn(), resolveWorkspaceOrgId: vi.fn() }));

import { appUrlList, primaryAppUrl } from "../lib/app-url.js";
import { buildInviteUrl } from "../lib/invitation-email.js";
import { getCalendarConfig } from "../services/calendar/config.js";
import { inviteUrl } from "../services/linkedin-connect-invites.service.js";

const LIST = "https://app.plutomis.com/, https://app.plutomis.com";
const saved = process.env.APP_URL;
beforeEach(() => { process.env.APP_URL = LIST; });
afterEach(() => { if (saved === undefined) delete process.env.APP_URL; else process.env.APP_URL = saved; });

describe("APP_URL as a list", () => {
    it("the first address builds links; every address is listed; slashes and spaces are cleaned", () => {
        expect(appUrlList()).toEqual(["https://app.plutomis.com", "https://app.plutomis.com"]);
        expect(primaryAppUrl()).toBe("https://app.plutomis.com");
    });
    it("a single address, nothing set and empty entries behave as before", () => {
        expect(primaryAppUrl({ APP_URL: "https://app.plutomis.com" } as any)).toBe("https://app.plutomis.com");
        expect(primaryAppUrl({} as any)).toBe("http://localhost:3000");
        expect(primaryAppUrl({} as any, "")).toBe("");
        expect(appUrlList({ APP_URL: " , ," } as any)).toEqual([]);
    });
    it("invitation links and connect links use the first address only", () => {
        expect(buildInviteUrl({ custom_domain: null, domain_verified_at: null } as any, "tok")).toBe("https://app.plutomis.com/invite?token=tok");
        expect(inviteUrl("T".repeat(32))).toBe(`https://app.plutomis.com/connect-linkedin/${"T".repeat(32)}`);
    });
    it("a white-label organisation's own domain still wins", () => {
        expect(buildInviteUrl({ custom_domain: "go.agency.test", domain_verified_at: new Date() } as any, "t")).toBe("https://go.agency.test/invite?token=t");
    });
    it("calendar sign-in: appUrl is the first address and every listed address is an allowed return origin", () => {
        const cfg = getCalendarConfig();
        expect(cfg.appUrl).toBe("https://app.plutomis.com");
        expect(cfg.allowedReturnOrigins).toEqual(expect.arrayContaining(["https://app.plutomis.com", "https://app.plutomis.com"]));
    });
});
