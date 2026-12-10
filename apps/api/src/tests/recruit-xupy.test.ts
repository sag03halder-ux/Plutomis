/**
 * Xupy and Recruit: with RECRUITER_SUITE off for the workspace the recruit tools are neither offered nor run (the tool list is exactly the one without
 * them); with it on they are offered, none of them sends or calls LinkedIn, and the only write (draft_recruit_job) waits for a confirm card.
 */
import { afterEach, describe, expect, it } from "vitest";
import { TOOL_DEFS } from "../services/agent/tools.js";
import { SUITE_TOOLS, executeSuiteTool } from "../services/agent/suite/index.js";
import { RECRUIT_TOOLS, RECRUIT_TOOL_NAMES, applyRecruitFlag, recruitToolAllowed } from "../services/agent/suite/tools-recruit.js";
import { FOCUS_TOOL_SETS } from "../services/agent/tool-focus.js";

const OLD = process.env.RECRUITER_SUITE;
afterEach(() => {
    if (OLD === undefined) delete process.env.RECRUITER_SUITE;
    else process.env.RECRUITER_SUITE = OLD;
});
const names = (defs: any[]) => defs.map((d) => String(d?.function?.name ?? d?.name));

describe("recruit tools for Xupy", () => {
    it("are registered once each, read or confirm-first, never external", () => {
        expect(SUITE_TOOLS.filter((t) => (RECRUIT_TOOL_NAMES as readonly string[]).includes(t.name)).length).toBe(RECRUIT_TOOL_NAMES.length);
        for (const t of RECRUIT_TOOLS) {
            expect(t.effect, t.name).not.toBe("external_action");
            if (t.effect !== "read") expect(typeof t.confirm, t.name).toBe("function");
        }
        expect(RECRUIT_TOOLS.find((t) => t.name === "draft_recruit_job")!.confirm!({ title: "x" } as any, {} as any)).toBeTruthy();
    });
    it("flag off: dropped from the offered list (which is then the list without them) and unknown when called", async () => {
        delete process.env.RECRUITER_SUITE;
        const offered = applyRecruitFlag(TOOL_DEFS as any[], "ws1");
        expect(names(offered).some((n) => (RECRUIT_TOOL_NAMES as readonly string[]).includes(n))).toBe(false);
        expect(offered.length).toBe((TOOL_DEFS as any[]).length - RECRUIT_TOOL_NAMES.length);
        expect(recruitToolAllowed("list_recruit_jobs", { workspaceId: "ws1" })).toBe(false);
        expect(recruitToolAllowed("list_tasks", { workspaceId: "ws1" })).toBe(true);
        for (const n of RECRUIT_TOOL_NAMES) expect(await executeSuiteTool(n, {}, { workspaceId: "ws1", userId: "u1", role: "owner", db: {} as any })).toBeNull();
    });
    it("flag on for the workspace: offered, and in the build focus set", () => {
        process.env.RECRUITER_SUITE = "ws2,ws1";
        expect(names(applyRecruitFlag(TOOL_DEFS as any[], "ws1"))).toEqual(expect.arrayContaining([...RECRUIT_TOOL_NAMES]));
        expect(names(applyRecruitFlag(TOOL_DEFS as any[], "ws3")).includes("draft_recruit_job")).toBe(false);
        for (const n of RECRUIT_TOOL_NAMES) expect(FOCUS_TOOL_SETS.build.has(n)).toBe(true);
    });
});
