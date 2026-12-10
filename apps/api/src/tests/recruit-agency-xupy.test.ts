/**
 * Xupy and Recruit agency mode: the agency tools are offered only to a workspace in agency mode (with the suite off nothing is even looked up), run only
 * with the suite on, are reads or confirm-first drafts, never external, and are in the work focus set (day-to-day agency work).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryOne: vi.fn() }));
vi.mock("@plutomis/db", async (orig) => ({ ...(await orig<any>()), queryOne: mocks.queryOne }));

import { TOOL_DEFS } from "../services/agent/tools.js";
import { SUITE_TOOLS, executeSuiteTool } from "../services/agent/suite/index.js";
import { AGENCY_TOOL_NAMES, recruitToolAllowed } from "../services/agent/suite/tools-recruit.js";
import { AGENCY_TOOLS, applyAgencyFlag } from "../services/agent/suite/tools-recruit-agency.js";
import { FOCUS_TOOL_SETS } from "../services/agent/tool-focus.js";

const OLD = process.env.RECRUITER_SUITE;
const names = (defs: any[]) => defs.map((d) => String(d?.function?.name ?? d?.name));
beforeEach(() => mocks.queryOne.mockReset());
afterEach(() => {
    if (OLD === undefined) delete process.env.RECRUITER_SUITE;
    else process.env.RECRUITER_SUITE = OLD;
});

describe("agency tools for Xupy", () => {
    it("are registered once each, read or confirm-first, never external, in the work focus set", () => {
        expect(SUITE_TOOLS.filter((t) => (AGENCY_TOOL_NAMES as readonly string[]).includes(t.name)).length).toBe(AGENCY_TOOL_NAMES.length);
        expect(AGENCY_TOOLS.map((t) => t.name)).toEqual([...AGENCY_TOOL_NAMES]);
        for (const t of AGENCY_TOOLS) {
            expect(t.effect, t.name).not.toBe("external_action");
            if (t.effect !== "read") expect(typeof t.confirm, t.name).toBe("function");
            expect(FOCUS_TOOL_SETS.work.has(t.name), t.name).toBe(true);
        }
        expect(AGENCY_TOOLS.filter((t) => t.effect !== "read").map((t) => t.name)).toEqual(["draft_recruit_client"]);
    });
    it("suite off: not offered (no lookup at all) and unknown when called", async () => {
        delete process.env.RECRUITER_SUITE;
        const offered = await applyAgencyFlag(TOOL_DEFS as any[], "ws1");
        expect(names(offered).some((n) => (AGENCY_TOOL_NAMES as readonly string[]).includes(n))).toBe(false);
        expect(offered.length).toBe((TOOL_DEFS as any[]).length - AGENCY_TOOL_NAMES.length);
        expect(mocks.queryOne).not.toHaveBeenCalled();
        for (const n of AGENCY_TOOL_NAMES) {
            expect(recruitToolAllowed(n, { workspaceId: "ws1" })).toBe(false);
            expect(await executeSuiteTool(n, {}, { workspaceId: "ws1", userId: "u1", role: "owner", db: {} as any })).toBeNull();
        }
    });
    it("suite on, agency mode off: not offered; agency mode on: offered", async () => {
        process.env.RECRUITER_SUITE = "ws1";
        mocks.queryOne.mockResolvedValue({ agency_mode: 0 });
        expect(names(await applyAgencyFlag(TOOL_DEFS as any[], "ws1")).includes("list_recruit_clients")).toBe(false);
        mocks.queryOne.mockResolvedValue({ agency_mode: 1 });
        expect(names(await applyAgencyFlag(TOOL_DEFS as any[], "ws1"))).toEqual(expect.arrayContaining([...AGENCY_TOOL_NAMES]));
        // a list without agency tools is returned as is, without a lookup
        mocks.queryOne.mockClear();
        const plain = [{ function: { name: "list_tasks" } }];
        expect(await applyAgencyFlag(plain, "ws1")).toBe(plain);
        expect(mocks.queryOne).not.toHaveBeenCalled();
    });
});
