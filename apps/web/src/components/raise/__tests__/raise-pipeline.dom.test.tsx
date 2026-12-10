// @vitest-environment jsdom
/**
 * The Pipeline page: board columns, the Move menu (only the stages a person may mark), the pass reason, rollback on a failed move, viewers, the drawer
 * (snapshot, warm intro, notes, intro path or the honest "needs a person" note), the list, and the funnel cuts. The API is a recorder.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { ApiError } from "@/lib/api/http";
import { installIntersectionStub } from "@/components/ds/__tests__/io-stub";

const api = vi.hoisted(() => ({ getTargetsPage: vi.fn(), getBoard: vi.fn(), getRaiseSummary: vi.fn(), getRaiseProfile: vi.fn(), getMatches: vi.fn(), getTarget: vi.fn(), patchTarget: vi.fn(), getFunnelCuts: vi.fn(), undoTargetStage: vi.fn(), deleteTarget: vi.fn(), getFundPeople: vi.fn(), canWrite: true }));
vi.mock("@/lib/api/funding-raise-api", () => ({
  getTargetsPage: api.getTargetsPage, getBoard: api.getBoard, getRaiseSummary: api.getRaiseSummary, getRaiseProfile: api.getRaiseProfile, getMatches: api.getMatches, getTarget: api.getTarget, patchTarget: api.patchTarget,
  getFunnelCuts: api.getFunnelCuts, undoTargetStage: api.undoTargetStage, deleteTarget: api.deleteTarget, getFundPeople: api.getFundPeople,
}));
// the pitch deck section of the drawer reads its own client; with no deck it points to the profile
const deckApi = vi.hoisted(() => ({ getDeck: vi.fn(), getTargetDeckLink: vi.fn() }));
vi.mock("@/lib/api/funding-raise-deck-api", () => ({ getDeck: deckApi.getDeck, getTargetDeckLink: deckApi.getTargetDeckLink }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));
vi.mock("@/hooks/useCrm", () => ({ useWorkspaceRole: () => ({ canWrite: api.canWrite }) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), toast) }));
vi.mock("@/components/crm/IntroPathCard", () => ({ IntroPathCard: ({ leadId }: { leadId?: string }) => <div data-testid="intro-card">intro for {leadId}</div> }));
vi.mock("@/components/raise/AddInvestorTemplatesButton", () => ({ AddInvestorTemplatesButton: () => <button type="button">Add investor messages to Message library</button> }));

import RaisePipeline from "@/pages/RaisePipeline";
// the page loads the drawer and the cuts lazily; load them up front so a test does not wait for the first compile
import "@/components/raise/InvestorDrawer";
import "@/components/raise/FunnelCuts";
import { boardOf, mockCuts, mockFundPeople, mockSummary, mockTargets } from "@/lib/funding-raise-mock";

function mount(url = "/raise/pipeline") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={[url]}><RaisePipeline /></MemoryRouter></QueryClientProvider>);
}
// jsdom has no ResizeObserver (the scroll hint of the board uses it)
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
const col = (key: string) => screen.getByTestId(`col-${key}`);

/** A small stand in for the server: targets in stage order, 50 a page, a stage filter with its own total. */
let store = mockTargets();
async function serve(q: { stage?: string; cursor?: string | null; limit?: number } = {}) {
  const all = store.filter((t) => !q.stage || t.stage === q.stage);
  const at = q.cursor ? Number(q.cursor) : 0;
  const limit = Math.min(q.limit ?? 50, 50);
  return { items: all.slice(at, at + limit), next_cursor: at + limit < all.length ? String(at + limit) : null, total: all.length };
}
const manyTargets = (n: number, stage: "added" | "contacted" = "added") => Array.from({ length: n }, (_, i) => ({ ...mockTargets()[0], id: `t-${stage}-${i}`, stage, fund: { ...mockTargets()[0].fund, id: `fund-${stage}-${i}`, name: `Fund ${stage} ${String(i).padStart(3, "0")}` } }));

beforeEach(() => {
  api.canWrite = true;
  // a small stand in for the server: the list follows the saved changes
  store = mockTargets();
  api.getTargetsPage.mockReset().mockImplementation(serve);
  // the first page of every column comes from ONE board answer; later pages of a column from getTargetsPage
  api.getBoard.mockReset().mockImplementation(async () => boardOf(store));
  api.getRaiseSummary.mockReset().mockImplementation(async () => mockSummary());
  api.getRaiseProfile.mockReset().mockImplementation(async () => mockSummary().profile);
  api.getMatches.mockReset().mockResolvedValue({ items: [], next_cursor: null, total: 0, counts: { strong: 0, good: 0, stretch: 0 }, missing: [] });
  api.getTarget.mockReset().mockImplementation(async (id: string) => { const t = store.find((x) => x.id === id); if (!t) throw new ApiError("Not found", 404); return t; });
  api.patchTarget.mockReset().mockImplementation(async (id: string, patch: object) => {
    store = store.map((t) => (t.id === id ? { ...t, ...patch } : t));
    return store.find((t) => t.id === id)!;
  });
  api.getFunnelCuts.mockReset().mockResolvedValue(mockCuts());
  api.undoTargetStage.mockReset().mockImplementation(async (id: string) => store.find((t) => t.id === id)!);
  api.deleteTarget.mockReset().mockImplementation(async (id: string) => { store = store.filter((t) => t.id !== id); });
  api.getFundPeople.mockReset().mockResolvedValue(mockFundPeople());
  deckApi.getDeck.mockReset().mockResolvedValue({ deck: null, links: [], limits: { max_upload_mb: 50, kinds: ["pdf", "pptx"] } });
  deckApi.getTargetDeckLink.mockReset();
  Object.values(toast).forEach((f) => f.mockReset());
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Pipeline board", () => {
  it("shows a loading state, then seven columns with the investors in the right ones", async () => {
    mount();
    expect(screen.getByLabelText("Loading your pipeline")).toBeTruthy();
    expect(await screen.findByTestId("col-added", {}, { timeout: 5000 })).toBeTruthy();
    for (const k of ["added", "contacted", "replied", "intro_call", "partner_meeting", "term_sheet", "passed"]) expect(col(k)).toBeTruthy();
    expect(within(col("added")).getByText("Northwind Ventures")).toBeTruthy();
    expect(within(col("contacted")).getByText("Lakeside Capital")).toBeTruthy();
    expect(within(col("contacted")).getByText("Warm intro asked")).toBeTruthy();
    expect(within(col("passed")).getByText("They do not lead")).toBeTruthy();
    expect(within(col("term_sheet")).getByText("Drop an investor here")).toBeTruthy();
    expect(within(col("replied")).getByText("Harbor Seed Fund")).toBeTruthy();
    expect(within(col("contacted")).getByText("You, or your outreach")).toBeTruthy();
  });

  it("an empty pipeline points at Matches", async () => {
    store = [];
    mount();
    expect(await screen.findByTestId("board-empty")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Find more investors" }).getAttribute("href")).toBe("/raise/matches");
  });

  it("shows an error with Retry, never an empty board", async () => {
    api.getBoard.mockRejectedValue(new Error("boom"));
    const user = userEvent.setup();
    mount();
    expect(await screen.findByText("Could not load your pipeline")).toBeTruthy();
    expect(screen.queryByTestId("board-empty")).toBeNull();
    api.getBoard.mockImplementation(async () => boardOf(store));
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByTestId("col-added")).toBeTruthy();
  });

  it("moves a card with the Move menu, which offers every other stage and Undo", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByTestId("col-added");
    await user.click(screen.getByRole("button", { name: "Move Northwind Ventures to another stage" }));
    expect(screen.getAllByRole("menuitem").map((i) => i.textContent?.trim())).toEqual([
      "Move to contacted", "Move to replied", "Move to intro call", "Move to partner meeting", "Move to term sheet", "Move to passed", "Undo the latest mark",
    ]);
    await user.click(screen.getByRole("menuitem", { name: "Move to term sheet" }));
    await waitFor(() => expect(api.patchTarget).toHaveBeenCalledWith("target-1", { stage: "term_sheet" }));
    expect(await within(col("term_sheet")).findByText("Northwind Ventures")).toBeTruthy();
  });

  it("undoes the latest mark from the Move menu", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByTestId("col-added");
    await user.click(screen.getByRole("button", { name: "Move Ridge Partners to another stage" }));
    await user.click(screen.getByRole("menuitem", { name: "Undo the latest mark" }));
    await waitFor(() => expect(api.undoTargetStage).toHaveBeenCalledWith("target-4"));
  });

  it("asks why before marking passed, and sends stage and reason together", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByTestId("col-added");
    await user.click(screen.getByRole("button", { name: "Move Northwind Ventures to another stage" }));
    await user.click(screen.getByRole("menuitem", { name: "Move to passed" }));
    expect(await screen.findByText("Why did Northwind Ventures pass?")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Mark as passed" }) as HTMLButtonElement).disabled).toBe(true);
    expect(api.patchTarget).not.toHaveBeenCalled();
    await user.click(screen.getByRole("radio", { name: "Wrong sector" }));
    await user.click(screen.getByRole("button", { name: "Mark as passed" }));
    await waitFor(() => expect(api.patchTarget).toHaveBeenCalledWith("target-1", { stage: "passed", pass_reason: "wrong_sector" }));
  });

  it("cancelling the pass reason changes nothing", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByTestId("col-added");
    await user.click(screen.getByRole("button", { name: "Move Northwind Ventures to another stage" }));
    await user.click(screen.getByRole("menuitem", { name: "Move to passed" }));
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(api.patchTarget).not.toHaveBeenCalled();
    expect(within(col("added")).getByText("Northwind Ventures")).toBeTruthy();
  });

  it("puts the card back and says so when the move fails", async () => {
    api.patchTarget.mockRejectedValue(new Error("Could not save"));
    const user = userEvent.setup();
    mount();
    await screen.findByTestId("col-added");
    await user.click(screen.getByRole("button", { name: "Move Northwind Ventures to another stage" }));
    await user.click(screen.getByRole("menuitem", { name: "Move to intro call" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    await waitFor(() => expect(within(col("added")).getByText("Northwind Ventures")).toBeTruthy());
  });

  it("moves a card one stage on in one click, and with Shift and the right arrow on a focused card", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByTestId("col-added");
    await user.click(screen.getByRole("button", { name: "Move Northwind Ventures to contacted" }));
    await waitFor(() => expect(api.patchTarget).toHaveBeenCalledWith("target-1", { stage: "contacted" }));
    expect(await within(col("contacted")).findByText("Northwind Ventures")).toBeTruthy();
    // the keyboard: focus the card, Shift + Right arrow
    const card = screen.getByRole("button", { name: "Open Lakeside Capital" });
    expect(card.getAttribute("aria-keyshortcuts")).toBe("Shift+ArrowRight");
    card.focus();
    await user.keyboard("{Shift>}{ArrowRight}{/Shift}");
    await waitFor(() => expect(api.patchTarget).toHaveBeenCalledWith("target-2", { stage: "replied" }));
    // no quick move past a term sheet or out of passed (those are chosen from the Move menu)
    expect(screen.queryByRole("button", { name: /^Move .* to passed$/ })).toBeNull();
  });

  it("a viewer sees the board but cannot move or drag anything", async () => {
    api.canWrite = false;
    mount();
    await screen.findByTestId("col-added");
    expect(screen.queryByRole("button", { name: /to another stage/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Drag / })).toBeNull();
    expect(screen.queryByTestId("next-stage")).toBeNull();
    expect(screen.getByText(/You can view the pipeline/)).toBeTruthy();
  });
});

describe("Investor drawer", () => {
  it("opens from a card with the saved match, stage, warm intro and notes", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByTestId("col-added");
    await user.click(screen.getByRole("button", { name: "Open Ridge Partners" }));
    const drawer = await screen.findByTestId("investor-drawer");
    expect(within(drawer).getByText("Ridge Partners")).toBeTruthy();
    expect(within(drawer).getByTestId("drawer-snapshot").textContent).toMatch(/Saved on the day you added them/);
    expect(within(drawer).getByText("Takes cold outreach.")).toBeTruthy();
    expect((within(drawer).getByLabelText("Notes") as HTMLTextAreaElement).value).toBe("Call booked for Thursday.");
    expect(within(drawer).getByRole("switch", { name: "Warm intro asked" })).toBeTruthy();
  });

  it("shows the pitch deck section: a pointer to the profile without a deck, and the two draft buttons with one (for the investor's own link)", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByTestId("col-added");
    await user.click(screen.getByRole("button", { name: "Open Ridge Partners" }));
    const drawer = await screen.findByTestId("investor-drawer");
    expect(await within(drawer).findByTestId("deck-share-none")).toBeTruthy();
    expect(within(drawer).queryByRole("button", { name: /Attach deck/ })).toBeNull();
    cleanup();
    deckApi.getDeck.mockResolvedValue({ deck: { name: "Deck.pdf", kind: "pdf", mime: "application/pdf", size_bytes: 1000, uploaded_at: "2026-11-02T08:00:00.000Z", uploaded_by: "u-1" }, links: [], limits: { max_upload_mb: 50, kinds: ["pdf", "pptx"] } });
    deckApi.getTargetDeckLink.mockResolvedValue({ created: true, link: { id: "l-1", token: "T".repeat(43), path: `/deck/${"T".repeat(43)}`, label: "Ridge Partners", target_id: "t-1", status: "active", created_at: "2026-11-02T08:00:00.000Z", expires_at: null, revoked_at: null, view_count: 0, last_viewed_at: null } });
    mount();
    await screen.findByTestId("col-added");
    await user.click(screen.getByRole("button", { name: "Open Ridge Partners" }));
    const drawer2 = await screen.findByTestId("investor-drawer");
    await user.click(await within(drawer2).findByRole("button", { name: /Add deck link \(LinkedIn draft\)/ }));
    expect(await within(drawer2).findByTestId("deck-draft")).toBeTruthy();
    // the call carries the id of the investor that is open, and nothing is sent
    expect(deckApi.getTargetDeckLink).toHaveBeenCalledTimes(1);
    expect(deckApi.getTargetDeckLink.mock.calls[0][0]).toBe(mockTargets().find((t) => t.fund.name === "Ridge Partners")!.id);
    expect(api.patchTarget).not.toHaveBeenCalled();
  });

  it("saves notes only when asked, and the warm intro flag at once", async () => {
    const user = userEvent.setup();
    mount("/raise/pipeline?investor=target-1");
    const drawer = await screen.findByTestId("investor-drawer");
    const notes = within(drawer).getByLabelText("Notes");
    const save = within(drawer).getByRole("button", { name: "Save notes" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await user.type(notes, "Met at the demo day");
    expect(within(drawer).getByText("Unsaved notes")).toBeTruthy();
    await user.click(save);
    await waitFor(() => expect(api.patchTarget).toHaveBeenCalledWith("target-1", { notes: "Met at the demo day" }));
    await user.click(within(drawer).getByRole("switch", { name: "Warm intro asked" }));
    await waitFor(() => expect(api.patchTarget).toHaveBeenCalledWith("target-1", { warm_intro_asked: true }));
  });

  it("shows the intro path card (#191) for an investor with a saved person, and the honest note for one without", async () => {
    const { unmount } = mount("/raise/pipeline?investor=target-1");
    expect((await screen.findByTestId("intro-card")).textContent).toBe("intro for lead-1");
    expect(api.getFundPeople).toHaveBeenCalledWith("fund-1", expect.anything());
    unmount();
    cleanup();
    mount("/raise/pipeline?investor=target-2");
    expect(await screen.findByTestId("intro-needs-lead")).toBeTruthy();
    expect(screen.queryByTestId("intro-card")).toBeNull();
    expect(api.getFundPeople).toHaveBeenCalledTimes(1);
  });

  it("shows the pass reason of a passed investor and lets a member change it", async () => {
    const user = userEvent.setup();
    mount("/raise/pipeline?investor=target-5");
    const drawer = await screen.findByTestId("investor-drawer");
    expect(within(drawer).getByTestId("pass-reason").textContent).toMatch(/Passed: They do not lead/);
    await user.click(within(drawer).getByRole("button", { name: "Change reason" }));
    await user.click(await screen.findByRole("radio", { name: "Fund is full" }));
    await user.click(screen.getByRole("button", { name: "Mark as passed" }));
    await waitFor(() => expect(api.patchTarget).toHaveBeenCalledWith("target-5", { stage: "passed", pass_reason: "fund_full" }));
  });

  it("lets a person choose which saved person the intro path is for", async () => {
    api.getFundPeople.mockResolvedValue([...mockFundPeople(), { lead_id: "lead-9", name: "Bo Beta", headline: null }]);
    mount("/raise/pipeline?investor=target-1");
    expect((await screen.findByTestId("intro-card")).textContent).toBe("intro for lead-1");
    expect(screen.getByLabelText("Intro path to")).toBeTruthy();
  });

  it("says when the people saved from the fund cannot be loaded", async () => {
    api.getFundPeople.mockRejectedValue(new Error("no"));
    mount("/raise/pipeline?investor=target-1");
    expect(await screen.findByText(/Could not load the people saved from this fund/)).toBeTruthy();
  });

  it("removes an investor only after a confirmation, then closes the drawer", async () => {
    const user = userEvent.setup();
    mount("/raise/pipeline?investor=target-1");
    const drawer = await screen.findByTestId("investor-drawer");
    await user.click(within(drawer).getByRole("button", { name: /Remove from pipeline/ }));
    expect(api.deleteTarget).not.toHaveBeenCalled();
    await user.click(await screen.findByRole("button", { name: "Remove" }));
    await waitFor(() => expect(api.deleteTarget).toHaveBeenCalledWith("target-1"));
    await waitFor(() => expect(screen.queryByTestId("investor-drawer")).toBeNull());
  });

  it("offers the one step forward in the drawer", async () => {
    const user = userEvent.setup();
    mount("/raise/pipeline?investor=target-2");
    const drawer = await screen.findByTestId("investor-drawer");
    await user.click(within(drawer).getByTestId("drawer-next-stage"));
    await waitFor(() => expect(api.patchTarget).toHaveBeenCalledWith("target-2", { stage: "replied" }));
  });

  it("undoes the latest stage mark from the drawer and says how the stage moves", async () => {
    const user = userEvent.setup();
    mount("/raise/pipeline?investor=target-3");
    const drawer = await screen.findByTestId("investor-drawer");
    expect(within(drawer).getByText(/You saved 2 people from this fund: 2 contacted, 1 replied/)).toBeTruthy();
    await user.click(within(drawer).getByRole("button", { name: /Undo the latest stage mark/ }));
    await waitFor(() => expect(api.undoTargetStage).toHaveBeenCalledWith("target-3"));
  });

  it("shows a saved match without a tier as plain reasons", async () => {
    store = [{ ...mockTargets()[0], snapshot: { score: null, tier: null, signals_used: null, reasons: [], warnings: [] } }];
    mount("/raise/pipeline?investor=target-1");
    const drawer = await screen.findByTestId("investor-drawer");
    expect(within(drawer).getByText("No reasons were saved.")).toBeTruthy();
    expect(within(drawer).queryByText(/Strong match|Good match/)).toBeNull();
  });

  it("is read only for a viewer", async () => {
    api.canWrite = false;
    mount("/raise/pipeline?investor=target-1");
    const drawer = await screen.findByTestId("investor-drawer");
    expect((within(drawer).getByLabelText("Notes") as HTMLTextAreaElement).readOnly).toBe(true);
    expect(within(drawer).queryByRole("button", { name: "Save notes" })).toBeNull();
    expect((within(drawer).getByRole("switch", { name: "Warm intro asked" }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(drawer).queryByRole("button", { name: /Remove from pipeline|Undo the latest stage mark/ })).toBeNull();
  });

  it("answers a missing or foreign investor like a missing one", async () => {
    mount("/raise/pipeline?investor=someone-elses");
    // the board loads first, then the one investor is asked for by id (and the drawer code loads): give a busy machine time
    expect(await screen.findByText("This investor is no longer in your pipeline.", {}, { timeout: 5000 })).toBeTruthy();
  });
});

describe("List and funnel", () => {
  it("lists the investors by stage and opens the drawer", async () => {
    const user = userEvent.setup();
    mount("/raise/pipeline?view=list");
    const list = await screen.findByTestId("targets-list");
    expect(within(list).getAllByRole("listitem")).toHaveLength(5);
    expect(within(list).getByText(/Passed: They do not lead/)).toBeTruthy();
    await user.click(within(list).getByRole("button", { name: "Open Harbor Seed Fund" }));
    expect(await screen.findByTestId("investor-drawer")).toBeTruthy();
  });

  it("shows the four cuts with counts and shares, the stage funnel, and says small counts are hints", async () => {
    mount("/raise/pipeline?view=funnel");
    const cuts = await screen.findByTestId("funnel-cuts");
    expect(within(cuts).getByText("By match tier")).toBeTruthy();
    expect(within(cuts).getByText("Cold or warm")).toBeTruthy();
    expect(within(cuts).getByText("Why they passed")).toBeTruthy();
    expect(within(cuts).getByText("Strong")).toBeTruthy();
    expect(within(cuts).getByText("Cold")).toBeTruthy();
    expect(within(cuts).getByText("They do not lead")).toBeTruthy();
    expect(within(cuts).getByText("Angel network")).toBeTruthy();
    expect(within(cuts).getByTestId("cut-strong").textContent).toContain("3 (60%)");
    expect(within(cuts).getByTestId("cut-strong").textContent).toContain("2 contacted, 1 replied, 0 meetings, 0 term sheets, 0 passed");
    expect(within(cuts).queryByTestId("cut-none")).toBeNull();
    expect(within(cuts).getByTestId("stage-intro_call").textContent).toContain("1");
    expect(screen.getByText(/Read these as hints, not findings/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Fundraising tab of Funnels" }).getAttribute("href")).toBe("/funnels?tab=fundraising");
  });

  it("explains an empty funnel instead of showing zeros", async () => {
    api.getFunnelCuts.mockResolvedValue({ total: 0, by_tier: [], by_fund_type: [], by_approach: [], by_pass_reason: [], by_stage: [] });
    mount("/raise/pipeline?view=funnel");
    expect(await screen.findByTestId("cuts-empty")).toBeTruthy();
  });

  it("shows an error with Retry when the cuts fail", async () => {
    api.getFunnelCuts.mockRejectedValueOnce(new Error("no")).mockRejectedValueOnce(new Error("no")).mockResolvedValue(mockCuts());
    const user = userEvent.setup();
    mount("/raise/pipeline?view=funnel");
    expect(await screen.findByText("Could not load the funnel cuts")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByTestId("funnel-cuts")).toBeTruthy();
  });

  it("does not ask for the cuts on the board", async () => {
    mount();
    await screen.findByTestId("col-added");
    expect(api.getFunnelCuts).not.toHaveBeenCalled();
  });
});

describe("Pipeline lists load 50 at a time", () => {
  it("the whole board arrives in ONE request (first 50 of every column with its total), and a column's next 50 when its end scrolls into view", async () => {
    const io = installIntersectionStub();
    store = [...manyTargets(120, "added"), ...manyTargets(3, "contacted")];
    mount();
    await screen.findByTestId("col-added");
    await waitFor(() => expect(within(col("added")).getAllByTestId("board-card")).toHaveLength(50));
    // one board request for all seven columns; no per-column request and nothing asked for all the investors
    expect(api.getBoard).toHaveBeenCalledTimes(1);
    expect(api.getTargetsPage).not.toHaveBeenCalled();
    // the column count is the server's total, not the 50 on screen
    expect(within(col("added")).getByLabelText("120 investors")).toBeTruthy();
    expect(within(col("added")).getByText("Showing 50 of 120")).toBeTruthy();
    expect(within(col("contacted")).getAllByTestId("board-card")).toHaveLength(3);
    act(() => io.intersect());
    await waitFor(() => expect(within(col("added")).getAllByTestId("board-card")).toHaveLength(100));
    await userEvent.click(within(col("added")).getByRole("button", { name: "Load more" }));
    await waitFor(() => expect(within(col("added")).getAllByTestId("board-card")).toHaveLength(120));
    expect(api.getTargetsPage.mock.calls.filter((c) => c[0].stage === "added").map((c) => c[0].cursor)).toEqual(["50", "100"]);
    expect(api.getBoard).toHaveBeenCalledTimes(1);
    expect(within(col("added")).getByText("End of this column.")).toBeTruthy();
    expect(within(col("contacted")).getByText("End of this column.")).toBeTruthy();
  });

  it("a card moved to another column leaves the first, joins the second and both counts follow", async () => {
    store = [...manyTargets(60, "added"), ...manyTargets(2, "contacted")];
    const user = userEvent.setup();
    mount();
    await screen.findByTestId("col-added");
    await waitFor(() => expect(within(col("added")).getAllByTestId("board-card")).toHaveLength(50));
    expect(within(col("added")).getByLabelText("60 investors")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Move Fund added 000 to another stage" }));
    await user.click(screen.getByRole("menuitem", { name: "Move to contacted" }));
    await waitFor(() => expect(api.patchTarget).toHaveBeenCalledWith("t-added-0", { stage: "contacted" }));
    await waitFor(() => expect(within(col("contacted")).getByText("Fund added 000")).toBeTruthy());
    expect(within(col("added")).queryByText("Fund added 000")).toBeNull();
  });

  it("an API without the board (404) is asked column by column; a column that fails says so with Retry while the others stay", async () => {
    api.getBoard.mockRejectedValue(new ApiError("Not found", 404));
    api.getTargetsPage.mockImplementation(async (q: any) => { if (q.stage === "replied") throw new Error("replied is down"); return serve(q); });
    mount();
    await screen.findByTestId("col-added");
    expect(await within(col("replied")).findByRole("alert")).toBeTruthy();
    expect(within(col("added")).getByText("Northwind Ventures")).toBeTruthy();
    api.getTargetsPage.mockImplementation(serve);
    await userEvent.click(within(col("replied")).getByRole("button", { name: "Retry" }));
    expect(await within(col("replied")).findByText("Harbor Seed Fund")).toBeTruthy();
  });

  it("the list view pages 50 at a time in the server's order, and a failed page keeps the rows", async () => {
    const io = installIntersectionStub();
    store = manyTargets(120, "added");
    mount("/raise/pipeline?view=list");
    const list = await screen.findByTestId("targets-list");
    expect(within(list).getAllByRole("listitem")).toHaveLength(50);
    expect(api.getTargetsPage).toHaveBeenCalledTimes(1);
    expect(api.getTargetsPage.mock.calls[0][0]).toEqual({ cursor: null, limit: 50 }); // no stage: the whole list, one page
    expect(screen.getByText("Showing 50 of 120")).toBeTruthy();
    api.getTargetsPage.mockRejectedValueOnce(new Error("offline")).mockRejectedValueOnce(new Error("offline")); // the hook asks once more before it gives up
    act(() => io.intersect());
    expect((await screen.findByRole("alert", {}, { timeout: 5000 })).textContent).toMatch(/Could not load more investors: offline/);
    expect(within(list).getAllByRole("listitem")).toHaveLength(50);
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(within(screen.getByTestId("targets-list")).getAllByRole("listitem")).toHaveLength(100));
    act(() => io.intersect());
    await waitFor(() => expect(within(screen.getByTestId("targets-list")).getAllByRole("listitem")).toHaveLength(120));
    expect(screen.getByTestId("list-end")).toBeTruthy();
  });

  it("a link to an investor beyond the loaded cards asks for that one investor by id", async () => {
    store = manyTargets(80, "added");
    mount("/raise/pipeline?investor=t-added-75");
    const drawer = await screen.findByTestId("investor-drawer");
    expect(within(drawer).getByText("Fund added 075")).toBeTruthy();
    expect(api.getTarget).toHaveBeenCalledWith("t-added-75", expect.anything());
  });
});
