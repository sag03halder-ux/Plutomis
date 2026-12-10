/**
 * The {{deck_link}} message variable, pure and mocked parts (no database): both spellings, the personaliser (fills it, never blanks it, never returns the raw
 * token), the resolver (no deck, suite off, foreign lead, per-lead reuse, the public base URL), the template checks, and the InMail sender holding a message.
 * The real database, the crons and the other senders are in deck-link-realdb.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryOne: vi.fn(), execute: vi.fn(), getUnipileConfig: vi.fn(), incrementCampaignMetric: vi.fn(), linkForLead: vi.fn(), suite: vi.fn() }));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, query: vi.fn(async () => []), execute: mocks.execute, getPool: vi.fn(() => ({})) }));
vi.mock("../lib/unipile.js", () => ({ getUnipileConfig: mocks.getUnipileConfig }));
vi.mock("../services/increment-campaign-metric.service.js", () => ({ incrementCampaignMetric: mocks.incrementCampaignMetric }));
vi.mock("../services/generate-groq-response.service.js", () => ({ generateGroqResponse: vi.fn(async () => ({ generatedText: "AI TEXT" })) }));
vi.mock("../services/funding-raise/flag.js", () => ({ fundingSuiteEnabled: (...a: any[]) => mocks.suite(...a) }));
vi.mock("../services/funding-raise/deck.service.js", async (orig) => ({ ...(await orig<any>()), linkForLead: (...a: any[]) => mocks.linkForLead(...a) }));

import { CrmError, notFound } from "../services/crm/common.js";
import { DECK_LINK_LENGTH, DeckLinkUnavailableError, hasUnresolvedDeckLink, usesDeckLink } from "../lib/deck-link.js";
import { normaliseVariables } from "../lib/normalise-variables.js";
import { personalizeMessage } from "../lib/personalize-message.js";
import { checkTemplate, templateErrors } from "../lib/template-checks.js";
import { appOrigin, deckLinkResolver, publicDeckUrl } from "../services/funding-raise/deck-link.service.js";
import { sendInMail } from "../services/send-inmail.service.js";

const TOKEN = "a".repeat(43);
const URL1 = `https://app.plutomis.com/deck/${TOKEN}`;
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.APP_URL;
    mocks.suite.mockReturnValue(true);
});

describe("the variable in text", () => {
    it("is found in every spelling", () => {
        for (const t of ["{{deck_link}}", "{deck_link}", "{{ deck_link }}", "{{Deck Link}}", "{{DECK_LINK}}", "{{pitch deck link}}", "{pitchDeck}", "x {{deck_link}} y"]) expect(usesDeckLink(t), t).toBe(true);
        for (const t of ["", "deck_link", "[deck_link]", "{{deck}}", "{{first_name}}", "the deck", "{{AI:p:use {deck_link}}}x"]) expect(usesDeckLink(t) && !t.includes("AI:"), t).toBe(false);
        expect(usesDeckLink(null)).toBe(false);
        expect(usesDeckLink(undefined)).toBe(false);
    });
    it("normalises {deck_link} and {{deck_link}} to the same standard form", () => {
        expect(normaliseVariables("a {deck_link} b")).toBe("a {{deck_link}} b");
        expect(normaliseVariables("a {{deck_link}} b")).toBe("a {{deck_link}} b");
        expect(normaliseVariables("a {{ Deck Link }} b")).toBe("a {{deck_link}} b");
    });
    it("hasUnresolvedDeckLink is the last line of defence on any text", () => {
        expect(hasUnresolvedDeckLink("Hi", "see {deck_link}")).toBe(true);
        expect(hasUnresolvedDeckLink("Hi", `see ${URL1}`)).toBe(false);
        expect(hasUnresolvedDeckLink(undefined, null)).toBe(false);
    });
});

describe("personalizeMessage with {{deck_link}}", () => {
    const run = (template: string, deckLink?: () => Promise<string>) => personalizeMessage({ template, lead: { firstName: "Jordan" }, account: { firstName: "Priya" }, deckLink, log });
    it("fills both spellings, more than once, with the link", async () => {
        const resolver = vi.fn(async () => URL1);
        expect(await run("Hi {{first_name}}, deck: {{deck_link}} and again {deck_link}.", resolver)).toBe(`Hi Jordan, deck: ${URL1} and again ${URL1}.`);
        expect(resolver).toHaveBeenCalledTimes(1);
    });
    it("asks for the link only when the text uses it", async () => {
        const resolver = vi.fn(async () => URL1);
        expect(await run("Hi {{first_name}}", resolver)).toBe("Hi Jordan");
        expect(await run("Hi {{first_name}}")).toBe("Hi Jordan");
        expect(resolver).not.toHaveBeenCalled();
    });
    it("never blanks it: no resolver, an unavailable deck or an empty link throws, so the raw token is never returned", async () => {
        await expect(run("Deck: {{deck_link}}")).rejects.toMatchObject({ name: "DeckLinkUnavailableError", reason: "no_resolver" });
        await expect(run("Deck: {deck_link}")).rejects.toBeInstanceOf(DeckLinkUnavailableError);
        await expect(run("Deck: {{deck_link}}", async () => { throw new DeckLinkUnavailableError("no_deck"); })).rejects.toMatchObject({ reason: "no_deck" });
        await expect(run("Deck: {{deck_link}}", async () => "  ")).rejects.toMatchObject({ reason: "link_failed" });
    });
    it("leaves the other variables and the gap handling alone", async () => {
        expect(await run("Hi {{first_name}} {{last_name}}, {{deck_link}}", async () => URL1)).toBe(`Hi Jordan, ${URL1}`);
    });
});

describe("the resolver", () => {
    const link = (token = TOKEN) => ({ link: { token }, created: true });
    it("returns the public URL of the lead's link: APP_URL first entry, no trailing slash, /deck/<token>", async () => {
        mocks.linkForLead.mockResolvedValue(link());
        expect(await deckLinkResolver("ws1", "lead1")()).toBe(URL1);
        expect(mocks.linkForLead).toHaveBeenCalledWith("ws1", "lead1");
        process.env.APP_URL = "https://acme.example/, https://other.example";
        expect(appOrigin()).toBe("https://acme.example");
        expect(publicDeckUrl(TOKEN)).toBe(`https://acme.example/deck/${TOKEN}`);
    });
    it("reports when the shared workspace link was used (the workspace is at its link cap) and logs it at info level", async () => {
        mocks.linkForLead.mockResolvedValue({ link: { token: TOKEN }, created: false, shared: true });
        const info = vi.fn();
        const r = deckLinkResolver("ws1", "lead1", { info, warn: vi.fn() });
        expect(r.shared).toBeUndefined();
        expect(await r()).toBe(URL1);
        expect(r.shared).toBe(true);
        expect(info).toHaveBeenCalledWith(expect.objectContaining({ workspace_id: "ws1", lead_id: "lead1" }), expect.stringContaining("shared workspace link"));
        mocks.linkForLead.mockResolvedValue({ link: { token: TOKEN }, created: true, shared: false });
        const own = deckLinkResolver("ws1", "lead2", { info });
        await own();
        expect(own.shared).toBe(false);
        expect(info).toHaveBeenCalledTimes(1);
    });
    it("asks the service once per resolver even when called twice (subject and body)", async () => {
        mocks.linkForLead.mockResolvedValue(link());
        const r = deckLinkResolver("ws1", "lead1");
        await Promise.all([r(), r()]);
        expect(mocks.linkForLead).toHaveBeenCalledTimes(1);
    });
    it("no deck: unavailable with reason no_deck", async () => {
        mocks.linkForLead.mockRejectedValue(new CrmError(409, "no_deck", "Upload your deck first"));
        await expect(deckLinkResolver("ws1", "lead1")()).rejects.toMatchObject({ reason: "no_deck" });
    });
    it("the Funding suite off for the workspace: unavailable (its public page would answer 404), and no link is made", async () => {
        mocks.suite.mockReturnValue(false);
        await expect(deckLinkResolver("ws1", "lead1")()).rejects.toMatchObject({ reason: "no_deck" });
        expect(mocks.linkForLead).not.toHaveBeenCalled();
    });
    it("a lead of another workspace, a missing id, or a database failure: unavailable with reason link_failed", async () => {
        mocks.linkForLead.mockRejectedValue(notFound("Lead"));
        await expect(deckLinkResolver("ws1", "lead-of-ws2", log)()).rejects.toMatchObject({ reason: "link_failed" });
        mocks.linkForLead.mockRejectedValue(new Error("ECONNRESET"));
        await expect(deckLinkResolver("ws1", "lead1", log)()).rejects.toMatchObject({ reason: "link_failed" });
        await expect(deckLinkResolver("ws1", null)()).rejects.toMatchObject({ reason: "link_failed" });
        await expect(deckLinkResolver(undefined, "lead1")()).rejects.toMatchObject({ reason: "link_failed" });
    });
});

describe("template checks", () => {
    it("accept both spellings and offer {{deck_link}} as the standard form", () => {
        expect(checkTemplate({ message: "Hi {{first_name}}, deck: {{deck_link}}", type: "follow_up" })).toEqual([]);
        const single = checkTemplate({ message: "deck: {deck_link}", type: "follow_up" });
        expect(templateErrors(single)).toEqual([]);
        expect(single[0]).toMatchObject({ level: "info", fix: { from: "{deck_link}", to: "{{deck_link}}" } });
    });
    it("count the variable as the length of a real link", () => {
        const base = "x".repeat(300 - DECK_LINK_LENGTH);
        expect(templateErrors(checkTemplate({ message: `${base}{{deck_link}}`, type: "connection_request" }))).toEqual([]);
        expect(templateErrors(checkTemplate({ message: `${base}y{{deck_link}}`, type: "connection_request" })).map((c) => c.id)).toEqual(["length"]);
    });
});

describe("InMail sender", () => {
    const ACCOUNT_ID = "6fbf2d19-0000-4000-8000-000000000001";
    const LEAD_ID = "6a798f59-0000-4000-8000-000000000004";
    beforeEach(() => {
        mocks.getUnipileConfig.mockReturnValue({ apiKey: "k", apiUrl: "https://unipile.test" });
        mocks.incrementCampaignMetric.mockResolvedValue({ success: true });
        mocks.queryOne.mockImplementation(async (sql: string) => {
            if (sql.includes("SELECT daily_metrics FROM linkedin_accounts")) return { daily_metrics: "{}" };
            if (sql.includes("FROM linkedin_accounts")) return { id: ACCOUNT_ID, workspace_id: "ws1", account_id: "unipile-acc-1", account_name: "Priya Shah", first_name: "Priya", last_name: "Shah", linkedin_account_type: "sales_navigator", is_premium: 1, weekly_inmail_limit: 100 };
            if (sql.includes("SELECT * FROM leads")) return { id: LEAD_ID, workspace_id: "ws1", first_name: "Jordan", last_name: "Lee", name: "Jordan Lee", current_company: "Northwind" };
            if (sql.includes("SELECT id, status FROM leads")) return { id: LEAD_ID, status: "pending" };
            return null;
        });
        mocks.execute.mockResolvedValue({ affectedRows: 1 });
    });
    const send = () => sendInMail({}, { profile_id: "ACoTest", account_id: ACCOUNT_ID, lead_id: LEAD_ID, campaign_id: "c1", subject: "Hi {{first_name}}", message: "Deck: {{deck_link}}" }, log);
    it("puts the lead's link in the text that is sent", async () => {
        mocks.linkForLead.mockResolvedValue({ link: { token: TOKEN }, created: true });
        const fetchMock = vi.fn(async (_u: string, _i: any) => ({ ok: true, status: 201, text: async () => JSON.stringify({ chat_id: "c", message_id: "m" }) }));
        vi.stubGlobal("fetch", fetchMock);
        expect((await send()).success).toBe(true);
        expect((fetchMock.mock.calls[0]![1].body as URLSearchParams).get("text")).toBe(`Deck: ${URL1}`);
        expect(mocks.linkForLead).toHaveBeenCalledWith("ws1", LEAD_ID);
        vi.unstubAllGlobals();
    });
    it("holds the InMail when there is no deck: nothing is sent and the raw variable never leaves", async () => {
        mocks.linkForLead.mockRejectedValue(new CrmError(409, "no_deck", "Upload your deck first"));
        const fetchMock = vi.fn();
        vi.stubGlobal("fetch", fetchMock);
        const out: any = await send();
        expect(out).toMatchObject({ success: false, skipped: true, held: true, skip_reason: "deck_link_unavailable" });
        expect(fetchMock).not.toHaveBeenCalled();
        vi.unstubAllGlobals();
    });
});
