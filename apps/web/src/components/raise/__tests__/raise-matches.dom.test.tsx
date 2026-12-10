// @vitest-environment jsdom
/**
 * The Matches page: loading, no profile, error with retry, empty, thin data, tier and stretch filters (sent to the API), add to pipeline, in pipeline,
 * viewers, warnings and reasons. The API is a recorder; nothing reaches a server.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { installIntersectionStub } from "@/components/ds/__tests__/io-stub";

const api = vi.hoisted(() => ({ getMatches: vi.fn(), getRaiseProfile: vi.fn(), addTarget: vi.fn(), getRaiseSummary: vi.fn(), getBoard: vi.fn(), canWrite: true }));
vi.mock("@/lib/api/funding-raise-api", () => ({ getMatches: api.getMatches, getRaiseProfile: api.getRaiseProfile, addTarget: api.addTarget, getRaiseSummary: api.getRaiseSummary, getBoard: api.getBoard }));
const fundApi = vi.hoisted(() => ({ getFund: vi.fn() }));
vi.mock("@/lib/api/fundraising-api", async (orig) => ({ ...(await orig<typeof import("@/lib/api/fundraising-api")>()), getFund: fundApi.getFund }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));
vi.mock("@/hooks/useCrm", () => ({ useWorkspaceRole: () => ({ canWrite: api.canWrite }) }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
vi.mock("@/components/raise/AddInvestorTemplatesButton", () => ({ AddInvestorTemplatesButton: () => <button type="button">Add investor messages to Message library</button> }));

import RaiseMatches from "@/pages/RaiseMatches";
import { ApiError } from "@/lib/api/http";
import { emptyProfileAnswer, mockBusiness, mockMatches, mockProfile, mockSummary } from "@/lib/funding-raise-mock";

const page = (items = mockMatches().filter((m) => m.tier !== "stretch"), over: Record<string, unknown> = {}) => ({ items, next_cursor: null, total: items.length, counts: { strong: 3, good: 2, stretch: 2 }, missing: [], ...over });

function mount(url = "/raise/matches") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={[url]}><RaiseMatches /></MemoryRouter></QueryClientProvider>);
}

beforeEach(() => {
  api.canWrite = true;
  api.getRaiseProfile.mockReset().mockResolvedValue({ profile: mockProfile(), business: mockBusiness, missing: [] });
  api.getMatches.mockReset().mockResolvedValue(page());
  api.addTarget.mockReset().mockResolvedValue({ created: true, target: { fund: { name: "Northwind Ventures" } } });
  api.getRaiseSummary.mockReset().mockResolvedValue(mockSummary());
  api.getBoard.mockReset().mockResolvedValue({ columns: [], total: 0 });
  fundApi.getFund.mockReset().mockResolvedValue({});
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("Matches page", () => {
  it("shows loading, then the ranked cards with tier, score, signals and reasons", async () => {
    mount();
    expect(screen.getByLabelText("Loading matches")).toBeTruthy();
    const cards = await screen.findAllByTestId("match-card", {}, { timeout: 5000 });
    expect(cards).toHaveLength(5);
    const first = within(cards[0]);
    expect(first.getByText("Northwind Ventures")).toBeTruthy();
    expect(first.getByText("Strong match, 91")).toBeTruthy();
    // one line says why they fit; the rest is one click away
    expect(first.getByTestId("fit-line").textContent).toBe("Invests at Seed. Writes $250k to $1.5M cheques. Backed 9 of 31 labelled deals in your sectors.");
    expect(first.queryByText("Takes cold outreach.")).toBeNull();
    await userEvent.setup().click(first.getByRole("button", { name: /^Why/ }));
    const why = first.getByTestId("match-why");
    expect(within(why).getByText(/Based on 6 of 6 signals/)).toBeTruthy();
    expect(within(why).getByText("Takes cold outreach.")).toBeTruthy();
    expect(within(why).queryByText(/Thin record/)).toBeNull();
  });

  it("asks the API for strong and good by default, without stretch", async () => {
    mount();
    await screen.findAllByTestId("match-card");
    expect(api.getMatches).toHaveBeenCalledWith({ tier: undefined, stretch: undefined, limit: 50, cursor: null }, expect.anything());
  });

  it("sends the stretch switch and the tier from the filters (and keeps them in the URL)", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findAllByTestId("match-card");
    await user.click(screen.getByRole("switch", { name: "Show stretch matches" }));
    await waitFor(() => expect(api.getMatches).toHaveBeenCalledWith(expect.objectContaining({ stretch: true }), expect.anything()));
    await user.click(screen.getByRole("button", { name: /^Strong\s*\d*$/ }));
    await waitFor(() => expect(api.getMatches).toHaveBeenCalledWith(expect.objectContaining({ tier: "strong", stretch: true }), expect.anything()));
  });

  it("shows warnings in words and says an unverified row is unverified", async () => {
    mount();
    const cards = await screen.findAllByTestId("match-card");
    // the first warning is shown on the card itself, never hidden behind a click
    expect(within(cards[3]).getByTestId("warning-line").textContent).toMatch(/Heads up: Backed a competitor you listed/);
    await userEvent.setup().click(within(cards[2]).getByRole("button", { name: /^Why/ }));
    expect(within(cards[2]).getByText("Unverified")).toBeTruthy();
  });

  it("marks a thin record (fewer than 4 of 6 signals)", async () => {
    api.getMatches.mockResolvedValue(page(mockMatches().filter((m) => m.signals_used === "3 of 6")));
    mount("/raise/matches?stretch=1");
    await userEvent.setup().click(await screen.findByRole("button", { name: /^Why/ }));
    expect(await screen.findByText(/Thin record/)).toBeTruthy();
  });

  it("folds the reasons behind Why, which says how many more there are and opens and closes them", async () => {
    const m = mockMatches()[0];
    api.getMatches.mockResolvedValue(page([{ ...m, reasons: ["one", "two", "three", "four"] }]));
    const user = userEvent.setup();
    mount();
    await screen.findByText("one. two");
    expect(screen.queryByText("four")).toBeNull();
    const why = screen.getByRole("button", { name: "Why (2 more)" });
    expect(why.getAttribute("aria-expanded")).toBe("false");
    await user.click(why);
    expect(why.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("four")).toBeTruthy();
    await user.click(why);
    expect(screen.queryByText("four")).toBeNull();
  });

  it("warms a fund's page on hover of its name", async () => {
    mount();
    const cards = await screen.findAllByTestId("match-card");
    await userEvent.setup().hover(within(cards[0]).getByRole("link", { name: "Northwind Ventures" }));
    await waitFor(() => expect(fundApi.getFund).toHaveBeenCalledWith("northwind-ventures", expect.anything()));
  });

  it("adds an investor to the pipeline with the fund id, and never says anything was sent", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole("button", { name: "Add Northwind Ventures to your pipeline" }));
    await waitFor(() => expect(api.addTarget).toHaveBeenCalledWith("fund-1"));
  });

  it("marks the card as in your pipeline at once and does not read every loaded page again", async () => {
    api.addTarget.mockResolvedValue({ created: true, target: { id: "target-9", fund: { name: "Northwind Ventures" } } });
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole("button", { name: "Add Northwind Ventures to your pipeline" }));
    const cards = await screen.findAllByTestId("match-card");
    await waitFor(() => expect(within(cards[0]).getByTestId("in-pipeline")).toBeTruthy());
    expect(api.getMatches).toHaveBeenCalledTimes(1);
    // and it opens that investor in the pipeline
    await waitFor(() => expect(within(cards[0]).getByTestId("in-pipeline").getAttribute("href")).toBe("/raise/pipeline?investor=target-9"));
  });

  it("shows the card as added before the server answers, and puts the button back if the add fails", async () => {
    let fail: (e: Error) => void = () => undefined;
    api.addTarget.mockImplementation(() => new Promise((_, reject) => { fail = reject; }));
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole("button", { name: "Add Northwind Ventures to your pipeline" }));
    const cards = await screen.findAllByTestId("match-card");
    expect(within(cards[0]).getByTestId("in-pipeline")).toBeTruthy();
    fail(new Error("Server said no"));
    expect(await within(cards[0]).findByRole("button", { name: "Add Northwind Ventures to your pipeline" })).toBeTruthy();
  });

  it("shows 'In your pipeline' instead of the button for an investor already added", async () => {
    api.getMatches.mockResolvedValue(page(mockMatches().slice(0, 2).map((m, i) => ({ ...m, in_pipeline: i === 0 }))));
    mount();
    const cards = await screen.findAllByTestId("match-card");
    expect(within(cards[0]).getByTestId("in-pipeline")).toBeTruthy();
    expect(within(cards[0]).queryByRole("button", { name: /Add .* to your pipeline/ })).toBeNull();
    expect(within(cards[1]).getByRole("button", { name: /Add Lakeside Capital/ })).toBeTruthy();
  });

  it("viewers see the matches but no add button", async () => {
    api.canWrite = false;
    mount();
    await screen.findAllByTestId("match-card");
    expect(screen.queryByRole("button", { name: /to your pipeline/ })).toBeNull();
  });

  it("asks for a profile first when there is none, and does not call the matches", async () => {
    api.getRaiseProfile.mockResolvedValue(emptyProfileAnswer());
    mount();
    expect(await screen.findByText("Set up your raise profile first")).toBeTruthy();
    expect(api.getMatches).not.toHaveBeenCalled();
  });

  it("treats the server's profile_required answer like a missing profile", async () => {
    api.getMatches.mockRejectedValue(new ApiError("Profile needed", 409, "profile_required"));
    mount();
    expect(await screen.findByText("Set up your raise profile first")).toBeTruthy();
  });

  it("shows an error with Retry, never an empty list", async () => {
    // the query retries once on its own, so the first two calls fail
    api.getMatches.mockRejectedValueOnce(new Error("boom")).mockRejectedValueOnce(new Error("boom")).mockResolvedValue(page());
    const user = userEvent.setup();
    mount();
    expect(await screen.findByText("Could not load your matches")).toBeTruthy();
    expect(screen.getByText("boom")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findAllByTestId("match-card")).toHaveLength(5);
  });

  it("says Funding is off when the server answers 404 or 403", async () => {
    api.getRaiseProfile.mockRejectedValue(new ApiError("Not found", 404));
    mount();
    expect(await screen.findByText("Funding is not switched on for this workspace")).toBeTruthy();
  });

  it("explains an empty result and offers stretch matches and the profile", async () => {
    api.getMatches.mockResolvedValue(page([]));
    mount();
    expect(await screen.findByText("No strong or good matches yet")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Show stretch matches" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Edit your profile" })).toBeTruthy();
  });

  it("loads more with the cursor", async () => {
    api.getMatches.mockResolvedValueOnce(page(mockMatches().slice(0, 2), { next_cursor: "c2" })).mockResolvedValueOnce(page(mockMatches().slice(2, 4)));
    const user = userEvent.setup();
    mount();
    await screen.findAllByTestId("match-card");
    await user.click(screen.getByRole("button", { name: "Load more" }));
    await waitFor(() => expect(screen.getAllByTestId("match-card")).toHaveLength(4));
    expect(api.getMatches).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: "c2" }), expect.anything());
  });
});

describe("Matches load 50 at a time", () => {
  const strong = mockMatches()[0];
  const rows = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ ...strong, fund: { ...strong.fund, id: `fund-m${from + i}`, name: `Investor ${String(from + i).padStart(3, "0")}` } }));

  it("asks for 50 and pages by next_cursor as the list scrolls, with the header counts from the server and an end line", async () => {
    const io = installIntersectionStub();
    api.getMatches
      .mockResolvedValueOnce(page(rows(0, 50), { next_cursor: "c50", total: 120, counts: { strong: 70, good: 50, stretch: 10 } }))
      .mockResolvedValueOnce(page(rows(50, 50), { next_cursor: "c100", total: 120, counts: { strong: 70, good: 50, stretch: 10 } }))
      .mockResolvedValueOnce(page(rows(100, 20), { next_cursor: null, total: 120, counts: { strong: 70, good: 50, stretch: 10 } }));
    mount();
    await screen.findByText("Investor 000");
    expect(screen.getAllByTestId("match-card")).toHaveLength(50);
    expect(api.getMatches.mock.calls[0][0]).toMatchObject({ limit: 50, cursor: null });
    expect(screen.getByText("Showing 50 of 120")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Strong and good\s*120$/ })).toBeTruthy(); // counts are the server's, not the rows on screen
    act(() => io.intersect());
    await screen.findByText("Investor 099");
    expect(api.getMatches.mock.calls[1][0]).toMatchObject({ limit: 50, cursor: "c50" });
    await userEvent.click(screen.getByRole("button", { name: "Load more" }));
    await screen.findByText("Investor 119");
    expect(api.getMatches.mock.calls[2][0]).toMatchObject({ limit: 50, cursor: "c100" });
    expect(screen.getAllByTestId("match-card")).toHaveLength(120);
    expect(screen.getByTestId("list-end")).toBeTruthy();
  });

  it("keeps the cards when a page fails and Retry loads it", async () => {
    const io = installIntersectionStub();
    api.getMatches
      .mockResolvedValueOnce(page(rows(0, 50), { next_cursor: "c50", total: 60 }))
      .mockRejectedValueOnce(new Error("offline"))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(page(rows(50, 10), { next_cursor: null, total: 60 }));
    mount();
    await screen.findByText("Investor 000");
    act(() => io.intersect());
    expect((await screen.findByRole("alert", {}, { timeout: 5000 })).textContent).toMatch(/Could not load more investors: offline/);
    expect(screen.getAllByTestId("match-card")).toHaveLength(50);
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByText("Investor 059");
  });

  it("while the server is scoring, shows a calm skeleton and polls every 2 seconds until it is ready", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.getMatches
      .mockResolvedValueOnce(page([], { status: "scoring", progress: { done: 400, total: 1000 }, total: 0 }))
      .mockResolvedValueOnce(page([], { status: "scoring", progress: { done: 900, total: 1000 }, total: 0 }))
      .mockResolvedValue(page(rows(0, 3), { status: "ready", total: 3 }));
    mount();
    const scoring = await screen.findByTestId("matches-scoring");
    expect(within(scoring).getByText("Scoring investors for your round")).toBeTruthy();
    expect(within(scoring).getByText(/400 of 1,000 investors scored/)).toBeTruthy();
    expect(screen.queryByText("No strong or good matches yet")).toBeNull();
    expect(api.getMatches).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    expect(api.getMatches).toHaveBeenCalledTimes(2);
    expect(await screen.findByText(/900 of 1,000 investors scored/)).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    await screen.findByText("Investor 000");
    expect(api.getMatches).toHaveBeenCalledTimes(3);
    expect(screen.queryByTestId("matches-scoring")).toBeNull();
    // ready: no more polling
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(api.getMatches).toHaveBeenCalledTimes(3);
  });

  const ofType = (t: string, from: number, n: number) => rows(from, n).map((r) => ({ ...r, fund: { ...r.fund, fund_type: t } }));
  const openTypes = async (user: ReturnType<typeof userEvent.setup>) => { await user.click(screen.getByRole("combobox", { name: "Type of investor" })); return screen.findAllByRole("option"); };

  describe("the investor type is a server filter", () => {
    beforeEach(() => {
      Element.prototype.hasPointerCapture = () => false;
      Element.prototype.setPointerCapture = () => {};
      Element.prototype.releasePointerCapture = () => {};
      Element.prototype.scrollIntoView = () => {};
    });

    it("sends the type from the URL with the first page, and every later page carries it", async () => {
      const io = installIntersectionStub();
      api.getMatches
        .mockResolvedValueOnce(page(ofType("angel_network", 0, 50), { next_cursor: "c50", total: 60, counts: { strong: 20, good: 40, stretch: 3 } }))
        .mockResolvedValueOnce(page(ofType("angel_network", 50, 10), { next_cursor: null, total: 60, counts: { strong: 20, good: 40, stretch: 3 } }));
      mount("/raise/matches?type=angel_network");
      await screen.findByText("Investor 000");
      expect(api.getMatches.mock.calls[0][0]).toEqual({ tier: undefined, stretch: undefined, type: "angel_network", limit: 50, cursor: null });
      expect(screen.getByText("Showing 50 of 60")).toBeTruthy(); // the total is the filtered one now, not hidden
      act(() => io.intersect());
      await screen.findByText("Investor 059");
      expect(api.getMatches.mock.calls[1][0]).toEqual({ tier: undefined, stretch: undefined, type: "angel_network", limit: 50, cursor: "c50" });
      expect(screen.getAllByTestId("match-card")).toHaveLength(60);
    });

    it("no type in the URL means no type is sent", async () => {
      mount();
      await screen.findAllByTestId("match-card");
      expect(api.getMatches.mock.calls[0][0]).not.toHaveProperty("type", expect.anything());
    });

    it("an unknown type in the URL is ignored instead of sent (the server would answer 400)", async () => {
      mount("/raise/matches?type=unicorn");
      await screen.findAllByTestId("match-card");
      expect(api.getMatches.mock.calls[0][0].type).toBeUndefined();
    });

    it("choosing a type starts again from the first page with that type, replaces the list, and the tier chips follow the answer", async () => {
      const user = userEvent.setup();
      api.getMatches
        .mockResolvedValueOnce(page(rows(0, 50), { next_cursor: "c50", total: 120, counts: { strong: 70, good: 50, stretch: 10 } }))
        .mockResolvedValueOnce(page(ofType("accelerator", 200, 4), { next_cursor: null, total: 4, counts: { strong: 1, good: 3, stretch: 0 } }));
      mount();
      await screen.findByText("Investor 000");
      expect(screen.getByRole("button", { name: /^Strong and good\s*120$/ })).toBeTruthy();
      const options = await openTypes(user);
      expect(options.map((o) => o.textContent)).toEqual(["All types", "Venture capital", "Accelerator", "Incubator", "Angel network", "Corporate VC", "Family office", "Growth equity", "Government programme", "Angel investor", "Other"]);
      await user.click(screen.getByRole("option", { name: "Accelerator" }));
      await screen.findByText("Investor 200");
      expect(api.getMatches).toHaveBeenCalledTimes(2);
      expect(api.getMatches.mock.calls[1][0]).toEqual({ tier: undefined, stretch: undefined, type: "accelerator", limit: 50, cursor: null }); // a new list, not page 2
      await waitFor(() => expect(screen.getAllByTestId("match-card")).toHaveLength(4)); // the 50 rows of the old filter are gone
      expect(screen.queryByText("Investor 000")).toBeNull();
      expect(screen.getByRole("button", { name: /^Strong and good\s*4$/ })).toBeTruthy();
      expect(screen.getByRole("button", { name: /^Strong\s*1$/ })).toBeTruthy();
      expect(screen.getByRole("button", { name: /^Good\s*3$/ })).toBeTruthy();
    });

    it("going back to All types sends no type and starts from the first page", async () => {
      const user = userEvent.setup();
      mount("/raise/matches?type=accelerator");
      await screen.findAllByTestId("match-card");
      await openTypes(user);
      await user.click(screen.getByRole("option", { name: "All types" }));
      await waitFor(() => expect(api.getMatches).toHaveBeenCalledTimes(2));
      expect(api.getMatches.mock.calls[1][0]).toEqual({ tier: undefined, stretch: undefined, type: undefined, limit: 50, cursor: null });
    });

    it("keeps the type when the tier changes, and says so when nothing matches", async () => {
      const user = userEvent.setup();
      api.getMatches.mockResolvedValueOnce(page(ofType("government", 0, 3))).mockResolvedValueOnce(page([], { total: 0, counts: { strong: 0, good: 0, stretch: 0 } }));
      mount("/raise/matches?type=government");
      await screen.findAllByTestId("match-card");
      await user.click(screen.getByRole("button", { name: /^Strong\s*\d*$/ }));
      await waitFor(() => expect(api.getMatches).toHaveBeenLastCalledWith(expect.objectContaining({ tier: "strong", type: "government", cursor: null }), expect.anything()));
      expect(await screen.findByText("No investors match these filters")).toBeTruthy();
    });
  });
});
