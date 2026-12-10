/**
 * Recruit and Career side by side in Xupy: each suite's tools are offered by runAgentTurn only when ITS flag is on for the workspace, and with both off the
 * list is exactly the list a workspace without either suite always had (flag-off count of master).
 */
import { afterEach, describe, expect, it, vi } from "vitest";

// agency mode is a per-workspace setting read from the database: not in these tests (it is off, and only asked when an agency tool is in the list)
vi.mock("../services/recruit/agency-mode.js", () => ({ agencyModeOn: async () => false }));

import { TOOL_DEFS } from "../services/agent/tools.js";
import { filterToolDefsForRole } from "../services/agent/suite/index.js";
import { runAgentTurn } from "../services/agent/agent.service.js";
import { applyFlowFlag } from "../services/agent/setup-flow.js";
import { CAREER_TOOL_SET } from "../services/agent/suite/tools-career.js";
import { AGENCY_TOOL_NAMES, RECRUIT_TOOL_SET } from "../services/agent/suite/tools-recruit.js";

const AGENCY_SET: ReadonlySet<string> = new Set(AGENCY_TOOL_NAMES);

const OLD = { ...process.env };
afterEach(() => {
    process.env = { ...OLD };
});

const streamOf = (chunks: any[]) => (async function* () { for (const c of chunks) yield c; })();
async function offeredFor(workspaceId: string, message = "show my tasks"): Promise<string[]> {
    const calls: any[] = [];
    const create = vi.fn(async (params: any) => {
        calls.push(structuredClone(params));
        return streamOf([{ choices: [{ delta: { content: "ok" } }] }]);
    });
    await runAgentTurn({
        client: { chat: { completions: { create } } }, model: "gpt-5.4-mini", history: [], userMessage: message,
        ctx: { db: { query: async () => [], queryOne: async () => null, execute: async () => ({}) }, pool: {}, workspaceId, userId: "u1", role: "owner", log: { error() {} } },
        emit: () => {}, persist: async () => {},
    } as any);
    return calls[0].tools.map((t: any) => t.function.name as string);
}
const has = (names: string[], set: ReadonlySet<string>) => names.filter((n) => set.has(n));

describe("Xupy tool list with the Recruit and Career flags", () => {
    const all = filterToolDefsForRole(TOOL_DEFS as any[], "owner");
    const base = applyFlowFlag(all, false).filter((d: any) => !CAREER_TOOL_SET.has(d.function.name) && !RECRUIT_TOOL_SET.has(d.function.name) && !AGENCY_SET.has(d.function.name));

    it("both off: neither suite's tools, and exactly the old flag-off count", async () => {
        delete process.env.RECRUITER_SUITE;
        delete process.env.CAREERS_SUITE;
        const names = await offeredFor("ws-1");
        expect(has(names, CAREER_TOOL_SET)).toEqual([]);
        expect(has(names, RECRUIT_TOOL_SET)).toEqual([]);
        expect(has(names, AGENCY_SET)).toEqual([]);
        expect(names).toHaveLength(base.length);
    });
    it("Recruit on only: its tools, none of Career's", async () => {
        process.env.RECRUITER_SUITE = "ws-1";
        delete process.env.CAREERS_SUITE;
        const names = await offeredFor("ws-1", "find me a recruiter candidate for the open job and list recruit jobs");
        expect(has(names, CAREER_TOOL_SET)).toEqual([]);
        expect(has(names, RECRUIT_TOOL_SET).length).toBeGreaterThan(0);
    });
    it("Career on only: its tools (whatever the focus), none of Recruit's", async () => {
        delete process.env.RECRUITER_SUITE;
        process.env.CAREERS_SUITE = "ws-1";
        const names = await offeredFor("ws-1");
        expect(has(names, RECRUIT_TOOL_SET)).toEqual([]);
        expect(has(names, CAREER_TOOL_SET).sort()).toEqual([...CAREER_TOOL_SET].sort());
        expect(names).toHaveLength(base.length + CAREER_TOOL_SET.size);
    });
    it("both on: both suites' tools, no duplicates", async () => {
        process.env.RECRUITER_SUITE = "ws-1";
        process.env.CAREERS_SUITE = "ws-1";
        const names = await offeredFor("ws-1", "list recruit jobs and draft a recruit job");
        expect(has(names, CAREER_TOOL_SET).sort()).toEqual([...CAREER_TOOL_SET].sort());
        expect(has(names, RECRUIT_TOOL_SET).length).toBeGreaterThan(0);
        expect(new Set(names).size).toBe(names.length);
    });
    it("the flags are per workspace: a workspace not listed gets neither", async () => {
        process.env.RECRUITER_SUITE = "ws-1";
        process.env.CAREERS_SUITE = "ws-1";
        const names = await offeredFor("ws-2");
        expect(has(names, CAREER_TOOL_SET)).toEqual([]);
        expect(has(names, RECRUIT_TOOL_SET)).toEqual([]);
    });
});
