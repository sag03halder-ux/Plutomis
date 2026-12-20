/**
 * "Build a new one from my ICP" on Pluto's lead sheet question is the Daily ICP leads sheet whenever that feature is on.
 *
 * 2026-11-15: a person asked Pluto to "build the ICP lead list", picked "Build a new one from my ICP", and Pluto built a one-time LinkedIn search sheet.
 * The option read "Nothing is imported until you press Import" (a LinkedIn search sheet's wording) and the answer reached the model as "build a new one
 * from my ICP", so the model guessed. Now: the option and the answer name Daily ICP leads, the prompt says what an ICP list is, and create_lead_sheet
 * refuses any other source type while that choice is the person's latest message.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { icpChoiceLine, resolveAnswers } from "../services/agent/answers.js";
import { assertIcpChoiceHonoured } from "../services/agent/suite/tools-copilot-build.js";
import { SETUP_FLOW_PROMPT } from "../services/agent/suite/copilot-prompt.js";

const db = { query: async () => [], queryOne: async () => null };
const who = { workspaceId: "ws-1", userId: "u-1" };

let saved: string | undefined;
beforeEach(() => { saved = process.env.DAILY_LEADS_ENABLED; });
afterEach(() => { if (saved === undefined) delete process.env.DAILY_LEADS_ENABLED; else process.env.DAILY_LEADS_ENABLED = saved; });

describe("the answer Pluto receives for 'from my ICP'", () => {
    it("with Daily ICP leads on, it names the Daily ICP leads sheet and how to create it", async () => {
        process.env.DAILY_LEADS_ENABLED = "true";
        const out = await resolveAnswers(db as any, who, [{ topic: "lead_sheet", id: "__icp__" } as any]);
        expect(out.text).toContain("- Lead sheet: build a new Daily ICP leads sheet from my ICP");
        expect(out.text).toContain("source_type icp_daily");
        expect(out.text).toContain("not a LinkedIn search sheet");
        expect(out.answers[0].label).toBe("Daily ICP leads from my ICP");
    });
    it("with Daily ICP leads off, it says no ICP list can be built and what to ask for instead (Pluto makes no keyword search sheets)", async () => {
        delete process.env.DAILY_LEADS_ENABLED;
        expect(icpChoiceLine().line).toBe("- Lead sheet: a new one from my ICP (Daily ICP leads is not switched on: ask for a post link, a search link, or my connections, invitations or sent requests)");
        expect(icpChoiceLine().label).toBe("Build a new one from my ICP");
    });
});

describe("the prompt", () => {
    it("says an ICP list is a Daily ICP leads sheet (icp_daily), with hiring roles as job_keywords", () => {
        const p = String(SETUP_FLOW_PROMPT);
        expect(p).toMatch(/"ICP list", "ICP lead list", "Daily ICP leads"/);
        expect(p).toMatch(/source_type icp_daily and the icp object/);
        expect(p).toMatch(/It is never a keyword search sheet/);
        // creating a lead list: only from a post link, a search link, the three sync sources, or the ICP sheet; ask when no source was given
        expect(p).toMatch(/ONLY from a LinkedIn post link \(post_engagers\), a LinkedIn people search link \(linkedin_url_search\), the account's existing connections, incoming invitations or sent connection requests/);
        expect(p).toMatch(/A CSV upload, a classic LinkedIn search with filters and a Sales Navigator list are made by the person themselves on the Lists page for better results/);
        expect(p).toMatch(/\/lists\?new=true/);
        expect(p).toMatch(/ask them in one short question/);
    });
});

describe("create_lead_sheet honours the 'from my ICP' choice", () => {
    const ctxWith = (lastUserParts: any, extra: Record<string, any> = {}) => ({
        workspaceId: "ws-1", userId: "u-1", conversationId: "conv-1",
        db: { queryOne: async (sql: string) => (/FROM agent_messages/.test(sql) ? (lastUserParts === undefined ? null : { parts_json: JSON.stringify(lastUserParts) }) : null), query: async () => [] },
        ...extra,
    }) as any;
    const icpChoice = [{ type: "text", text: "My answers:\n- Lead sheet: build a new Daily ICP leads sheet from my ICP" }, { type: "choice", question_id: "q1", answers: [{ topic: "lead_sheet", id: "__icp__", label: "Daily ICP leads from my ICP" }] }];

    it("refuses a LinkedIn search sheet right after the person chose Daily ICP leads, and says what to build", async () => {
        process.env.DAILY_LEADS_ENABLED = "true";
        await expect(assertIcpChoiceHonoured({ source_type: "linkedin_search" }, ctxWith(icpChoice))).rejects.toThrow(/source_type icp_daily and the icp object/);
        await expect(assertIcpChoiceHonoured({ source_type: "sales_navigator" }, ctxWith(icpChoice))).rejects.toThrow(/not a sales_navigator sheet/);
    });
    it("lets the icp_daily sheet through", async () => {
        process.env.DAILY_LEADS_ENABLED = "true";
        await expect(assertIcpChoiceHonoured({ source_type: "icp_daily" }, ctxWith(icpChoice))).resolves.toBeUndefined();
    });
    it("follows a later message (\"make it a LinkedIn search instead\"): only the latest message counts", async () => {
        process.env.DAILY_LEADS_ENABLED = "true";
        await expect(assertIcpChoiceHonoured({ source_type: "linkedin_search" }, ctxWith([{ type: "text", text: "make it a LinkedIn search instead" }]))).resolves.toBeUndefined();
    });
    it("does nothing when another sheet was chosen, with no history, without a conversation, or with Daily ICP leads off", async () => {
        process.env.DAILY_LEADS_ENABLED = "true";
        const other = [{ type: "choice", answers: [{ topic: "lead_sheet", id: "sheet-123" }] }];
        await expect(assertIcpChoiceHonoured({ source_type: "linkedin_search" }, ctxWith(other))).resolves.toBeUndefined();
        await expect(assertIcpChoiceHonoured({ source_type: "linkedin_search" }, ctxWith(undefined))).resolves.toBeUndefined();
        await expect(assertIcpChoiceHonoured({ source_type: "linkedin_search" }, ctxWith(icpChoice, { conversationId: null }))).resolves.toBeUndefined();
        delete process.env.DAILY_LEADS_ENABLED;
        await expect(assertIcpChoiceHonoured({ source_type: "linkedin_search" }, ctxWith(icpChoice))).resolves.toBeUndefined();
    });
    it("never blocks when the history cannot be read", async () => {
        process.env.DAILY_LEADS_ENABLED = "true";
        const broken = { workspaceId: "ws-1", userId: "u-1", conversationId: "conv-1", db: { queryOne: async () => { throw new Error("db down"); }, query: async () => [] } } as any;
        await expect(assertIcpChoiceHonoured({ source_type: "linkedin_search" }, broken)).resolves.toBeUndefined();
    });
});

describe("the lead lists Pluto may create (owner's rule, 2026-11-15)", () => {
    it("are a post link, a search link (LinkedIn or Sales Navigator), the three sync sources and the Daily ICP sheet: never a keyword search or a CSV list", async () => {
        const { SHEET_SOURCES, SYNC_SOURCES, SELF_SERVE_SOURCES, SELF_SERVE_MESSAGE } = await import("../services/agent/suite/tools-copilot-build.js");
        expect([...SHEET_SOURCES].sort()).toEqual(["existing_connections", "icp_daily", "incoming_invitations", "linkedin_url_search", "post_engagers", "sent_connection_requests"]);
        // CSV, a classic search and Sales Navigator: the person makes them on the Lists page for better results
        expect(Object.keys(SELF_SERVE_SOURCES).sort()).toEqual(["custom_list", "linkedin_search", "sales_navigator"]);
        for (const t of Object.keys(SELF_SERVE_SOURCES)) expect(SHEET_SOURCES as readonly string[]).not.toContain(t);
        expect(SELF_SERVE_MESSAGE("a CSV upload")).toMatch(/makes it themselves on the Lists page for better results.*\/lists\?new=true/);
        expect([...SYNC_SOURCES].sort()).toEqual(["existing_connections", "incoming_invitations", "sent_connection_requests"]);
    });
});
