// @vitest-environment jsdom
/**
 * Raise overview (the cockpit): ONE request fills it (GET /summary); the one next step in the order a raise goes, the funnel (cumulative, never a zero
 * for a failed load), the deck views, the matches, the setup checklist and the investor messages. The step bar on top shows the three steps.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { ApiError } from "@/lib/api/http";

const api = vi.hoisted(() => ({ getRaiseSummary: vi.fn(), getRaiseProfile: vi.fn(), getFunnelCuts: vi.fn(), getMatches: vi.fn(), getBoard: vi.fn(), list: vi.fn(), create: vi.fn(), update: vi.fn(), canWrite: true }));
vi.mock("@/lib/api/funding-raise-api", () => ({ getRaiseSummary: api.getRaiseSummary, getRaiseProfile: api.getRaiseProfile, getFunnelCuts: api.getFunnelCuts, getMatches: api.getMatches, getBoard: api.getBoard }));
vi.mock("@/lib/api/templates-api", () => ({ templatesApi: { list: api.list, create: api.create, update: api.update } }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));
vi.mock("@/hooks/useCrm", () => ({ useWorkspaceRole: () => ({ canWrite: api.canWrite }) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), toast) }));

import RaiseHome from "@/pages/RaiseHome";
import { INVESTOR_TEMPLATES, PREVIOUS_INVESTOR_BODIES, addInvestorTemplates, addInvestorTemplatesSummary } from "@/lib/funding-raise";
import { emptyProfileAnswer, mockDeckAnswer, mockSummary } from "@/lib/funding-raise-mock";
import type { RaiseSummary } from "@/lib/api/funding-raise-api";
import { queryKeys } from "@/lib/query";

let qc: QueryClient;
function mount() {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={["/raise"]}><RaiseHome /></MemoryRouter></QueryClientProvider>);
}
const check = (id: string) => screen.getByTestId(`check-${id}`);
const EMPTY_CUTS = { total: 0, by_tier: [], by_fund_type: [], by_approach: [], by_pass_reason: [], by_stage: [] };
const summary = (over: Partial<RaiseSummary> = {}) => mockSummary(over);

beforeEach(() => {
  api.canWrite = true;
  api.getRaiseSummary.mockReset().mockResolvedValue(summary());
  for (const f of [api.getRaiseProfile, api.getFunnelCuts, api.getMatches, api.getBoard]) f.mockReset().mockRejectedValue(new Error("not used"));
  api.list.mockReset().mockResolvedValue({ data: [], error: null });
  api.create.mockReset().mockResolvedValue({ data: {}, error: null });
  api.update.mockReset().mockResolvedValue({ data: {}, error: null });
  Object.values(toast).forEach((f) => f.mockReset());
});
afterEach(cleanup);

describe("Raise overview", () => {
  it("is filled by ONE request: no separate profile, cuts or Message library calls", async () => {
    mount();
    await screen.findByTestId("next-step");
    expect(api.getRaiseSummary).toHaveBeenCalledTimes(1);
    expect(api.getRaiseProfile).not.toHaveBeenCalled();
    expect(api.getFunnelCuts).not.toHaveBeenCalled();
    expect(api.list).not.toHaveBeenCalled();
    // the parts are put where the other pages read them, so the next page opens without asking again
    expect(qc.getQueryData(queryKeys.fundingRaise.profile("ws-1"))).toEqual(summary().profile);
    expect(qc.getQueryData(queryKeys.fundingRaise.cuts("ws-1"))).toEqual(summary().cuts);
    expect(qc.getQueryData(queryKeys.fundingRaise.deck("ws-1"))).toEqual(summary().deck);
  });

  it("shows the round in a line, the status, and the funnel counted cumulatively", async () => {
    mount();
    expect((await screen.findByTestId("profile-line")).textContent).toBe("Seed, $2M, B2B SaaS and AI. Looking for a lead investor");
    expect(screen.getByText("Live")).toBeTruthy();
    const funnel = screen.getByTestId("funnel");
    expect(within(funnel).getByTestId("bar-total").textContent).toContain("5");
    // contacted = the sum over the tiers (a pass keeps what was reached before it): 2 strong + 1 good
    expect(within(funnel).getByTestId("bar-contacted").textContent).toContain("3");
    expect(within(funnel).getByTestId("bar-contacted").textContent).toContain("60% of the step before");
    expect(within(funnel).getByTestId("bar-meeting").textContent).toContain("1");
    expect(screen.getByTestId("funnel-passed").textContent).toBe("1 passed. Most often: They do not lead (1).");
  });

  it("before a profile exists: the next step is to set up the round, the steps are not done and the checklist is unticked", async () => {
    api.getRaiseSummary.mockResolvedValue(summary({ profile: emptyProfileAnswer(), cuts: EMPTY_CUTS, deck: mockDeckAnswer(false), matches: { state: "needs_profile", counts: null, progress: { done: 0, total: 0 } } }));
    mount();
    const next = await screen.findByTestId("next-step");
    expect(next.getAttribute("data-action")).toBe("profile");
    expect(within(next).getByText("Tell us about your round")).toBeTruthy();
    expect(within(next).getByRole("link", { name: /Set up your round/ }).getAttribute("href")).toBe("/raise/profile");
    expect(screen.getByTestId("funnel-empty")).toBeTruthy();
    expect(check("profile").getAttribute("data-done")).toBe("false");
    expect(check("deck").getAttribute("data-done")).toBe("false");
    expect(screen.getByText("0 of 7 done")).toBeTruthy();
    expect(screen.getByTestId("step-round").getAttribute("data-done")).toBe("false");
    expect(screen.getByTestId("step-round-detail").textContent).toBe("Start here");
    expect(screen.getByTestId("step-matches-detail").textContent).toBe("Needs your round");
  });

  it("the next step follows the raise: deck, then matches, then more investors, then reach out, then keep it moving", async () => {
    const cases: Array<[Partial<RaiseSummary>, string]> = [
      [{ deck: mockDeckAnswer(false) }, "deck"],
      [{ cuts: EMPTY_CUTS }, "matches"],
      [{ cuts: { ...EMPTY_CUTS, total: 4, by_stage: [{ key: "added", label: "Added", total: 4 }] } }, "more"],
      [{ cuts: { ...EMPTY_CUTS, total: 12, by_stage: [{ key: "added", label: "Added", total: 12 }] } }, "reach"],
      [{ cuts: { ...EMPTY_CUTS, total: 12, by_stage: [{ key: "added", label: "Added", total: 9 }, { key: "contacted", label: "Contacted", total: 3 }] } }, "work"],
    ];
    for (const [over, id] of cases) {
      api.getRaiseSummary.mockResolvedValue(summary(over));
      mount();
      expect((await screen.findByTestId("next-step")).getAttribute("data-action")).toBe(id);
      cleanup();
    }
  });

  it("shows the deck views across the share links and the match counts", async () => {
    mount();
    const deck = await screen.findByTestId("deck-summary");
    expect(deck.textContent).toContain("Seed deck.pdf");
    expect(deck.textContent).toContain("15views");
    expect(deck.textContent).toContain("Last opened 6 Nov 2026. 2 active links.");
    expect(screen.getByTestId("match-counts").textContent).toBe("Strong3Good2Stretch2");
    expect(screen.getByTestId("step-matches-detail").textContent).toBe("5 good fits");
    expect(screen.getByTestId("step-pipeline-detail").textContent).toBe("5 investors");
    expect(screen.getByTestId("step-round-detail").textContent).toBe("Seed, $2M");
  });

  it("while matches are being ranked it says so instead of showing zeros", async () => {
    api.getRaiseSummary.mockResolvedValue(summary({ matches: { state: "scoring", counts: null, progress: { done: 10, total: 100 } } }));
    mount();
    expect(await screen.findByText("Ranking investors for your round")).toBeTruthy();
    expect(screen.queryByTestId("match-counts")).toBeNull();
  });

  it("ticks the checklist from what is saved and marks the first open step as next", async () => {
    mount();
    await screen.findByTestId("profile-line");
    expect(check("profile").getAttribute("data-done")).toBe("true");
    expect(check("deck").getAttribute("data-done")).toBe("true");
    expect(check("business").getAttribute("data-done")).toBe("true");
    expect(check("matches").getAttribute("data-done")).toBe("true");
    expect(check("pipeline").getAttribute("data-done")).toBe("false");
    expect(within(check("pipeline")).getByText("(next)")).toBeTruthy();
    expect(check("reach").getAttribute("data-done")).toBe("true");
    expect(check("templates").getAttribute("data-done")).toBe("false");
  });

  it("shows an error with Retry when the summary cannot load, never zeros", async () => {
    // the hook asks once more before it gives up
    api.getRaiseSummary.mockRejectedValueOnce(new Error("down")).mockRejectedValueOnce(new Error("down")).mockResolvedValue(summary());
    const user = userEvent.setup();
    mount();
    expect(await screen.findAllByText("Could not load your raise")).toBeTruthy();
    expect(screen.queryByTestId("funnel")).toBeNull();
    await user.click(screen.getAllByRole("button", { name: "Retry" })[0]);
    expect(await screen.findByTestId("funnel")).toBeTruthy();
  });

  it("says calmly when the Funding suite is off for the workspace", async () => {
    api.getRaiseSummary.mockRejectedValue(new ApiError("Not found", 404));
    mount();
    expect(await screen.findByText("Funding is not switched on for this workspace")).toBeTruthy();
  });

  it("adds the investor messages only on a click, says nothing was sent, and reads the summary again", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByTestId("profile-line");
    expect(api.create).not.toHaveBeenCalled();
    await user.click(within(check("templates")).getByRole("button", { name: /Add investor messages/ }));
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(INVESTOR_TEMPLATES.length));
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining("Added 5 investor messages"), expect.objectContaining({ description: expect.stringContaining("Nothing is sent") }));
    await waitFor(() => expect(api.getRaiseSummary).toHaveBeenCalledTimes(2));
  });

  it("hides the add action from a viewer", async () => {
    api.canWrite = false;
    mount();
    await screen.findByTestId("profile-line");
    expect(within(check("templates")).queryByRole("button")).toBeNull();
  });

  it("uses no em or en dash in what it shows", async () => {
    mount();
    await screen.findByTestId("funnel");
    expect(document.body.textContent).not.toMatch(/[\u2013\u2014]/);
  });
});

describe("addInvestorTemplates", () => {
  it("creates each message as an ordinary template with its subject, and skips the ones already there (matched by name)", async () => {
    api.list.mockResolvedValue({ data: [{ name: "investor: connection note" }], error: null });
    const r = await addInvestorTemplates("ws-1");
    expect(r.existing).toEqual(["Investor: connection note"]);
    expect(r.added).toHaveLength(4);
    expect(api.create).toHaveBeenCalledTimes(4);
    const email = api.create.mock.calls.map((c) => c[0]).find((c) => c.type === "email");
    expect(email).toMatchObject({ workspace_id: "ws-1", subject: expect.any(String) });
    expect(api.create.mock.calls.every((c) => c[0].is_default === undefined)).toBe(true);
  });
  it("adds nothing the second time", async () => {
    api.list.mockResolvedValue({ data: INVESTOR_TEMPLATES.map((t) => ({ name: t.name })), error: null });
    const r = await addInvestorTemplates("ws-1");
    expect(r.added).toEqual([]);
    expect(api.create).not.toHaveBeenCalled();
  });
  describe("earlier defaults", () => {
    const FIRST = "Investor: first message after connecting";
    const NEW = INVESTOR_TEMPLATES.find((t) => t.name === FIRST)!.message;
    const OLD = PREVIOUS_INVESTOR_BODIES[FIRST]![0]!;
    const rows = (message: string) => INVESTOR_TEMPLATES.map((t) => ({ id: `id-${t.name}`, name: t.name, message: t.name === FIRST ? message : t.message }));
    it("the new default has the deck link and the earlier one did not", () => {
      expect(NEW).toContain("{{deck_link}}");
      expect(OLD).not.toContain("{{deck_link}}");
    });
    it("updates a template whose body is EXACTLY the earlier default, with only the message, and creates nothing", async () => {
      api.list.mockResolvedValue({ data: rows(OLD), error: null });
      const r = await addInvestorTemplates("ws-1");
      expect(r).toMatchObject({ added: [], updated: [FIRST], left_alone: [] });
      expect(r.existing).toHaveLength(INVESTOR_TEMPLATES.length);
      expect(api.create).not.toHaveBeenCalled();
      expect(api.update).toHaveBeenCalledTimes(1);
      expect(api.update).toHaveBeenCalledWith(`id-${FIRST}`, { message: NEW, workspace_id: "ws-1" });
    });
    it("never touches a template whose body differs in any way (a person edited it), not even a trailing space", async () => {
      for (const edited of [`${OLD} `, OLD.replace("We are raising", "We are now raising"), "My own text", ""]) {
        api.update.mockClear();
        api.list.mockResolvedValue({ data: rows(edited), error: null });
        const r = await addInvestorTemplates("ws-1");
        expect(r).toMatchObject({ added: [], updated: [], left_alone: [FIRST] });
        expect(api.update).not.toHaveBeenCalled();
        expect(api.create).not.toHaveBeenCalled();
      }
    });
    it("a template that already has the new default is not updated and not reported as edited; a second click does nothing", async () => {
      api.list.mockResolvedValue({ data: rows(NEW), error: null });
      const r = await addInvestorTemplates("ws-1");
      expect(r).toMatchObject({ added: [], updated: [], left_alone: [] });
      expect(api.update).not.toHaveBeenCalled();
    });
    it("throws with the server's message when the update fails", async () => {
      api.list.mockResolvedValue({ data: rows(OLD), error: null });
      api.update.mockResolvedValue({ data: null, error: { message: "Could not save" } });
      await expect(addInvestorTemplates("ws-1")).rejects.toThrow("Could not save");
    });
    it("the button's toast says how many were added, updated and left alone, in plain words", async () => {
      expect(addInvestorTemplatesSummary({ added: [], existing: ["a"], updated: [FIRST], left_alone: [] })).toEqual({ title: "Updated 1 message with the pitch deck link", description: "Find them under Templates. Edit them before you use them. Nothing is sent." });
      const mixed = addInvestorTemplatesSummary({ added: ["a", "b"], existing: [], updated: [FIRST], left_alone: ["x", "y"] });
      expect(mixed.title).toBe("Added 2 investor messages to your Message library, updated 1 message with the pitch deck link");
      expect(mixed.description).toContain("2 messages you edited were left as it is.");
      expect(addInvestorTemplatesSummary({ added: [], existing: ["a"], updated: [], left_alone: ["x"] })).toEqual({ title: "Already in your Message library", description: expect.stringContaining("1 message you edited was left as it is.") });
      for (const t of [mixed.title, mixed.description]) expect(t).not.toMatch(/[–—]/);
    });
    it("the click updates the never-edited one and the toast reports it", async () => {
      api.list.mockResolvedValue({ data: rows(OLD), error: null });
      const user = userEvent.setup();
      mount();
      await screen.findByTestId("profile-line");
      await user.click(within(check("templates")).getByRole("button", { name: /Add investor messages/ }));
      await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Updated 1 message with the pitch deck link", expect.objectContaining({ description: expect.stringContaining("Nothing is sent") })));
    });
  });
  it("throws with the server's message when one cannot be created", async () => {
    api.create.mockResolvedValue({ data: null, error: { message: "Template limit reached" } });
    await expect(addInvestorTemplates("ws-1")).rejects.toThrow("Template limit reached");
  });
});
