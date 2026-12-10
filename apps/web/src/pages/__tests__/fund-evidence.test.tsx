// @vitest-environment jsdom
/**
 * Rows whose name was not found on the fund's own page (evidence "unconfirmed"): the fund profile People list and the Portfolio tab hide them by default, say how many
 * there are, show them (marked, with no actions) behind a switch that is off by default, and never export them.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const api = vi.hoisted(() => ({ getFund: vi.fn(), getFundPeoplePage: vi.fn(), get: vi.fn(), deals: vi.fn(), founders: vi.fn() }));
const saved = vi.hoisted(() => ({ saveBlob: vi.fn() }));
vi.mock("@/lib/api/fundraising-api", () => ({ getFund: api.getFund, getFundPeoplePage: api.getFundPeoplePage, saveFundsAsList: vi.fn() }));
vi.mock("@/lib/api/fundraising-portfolio-api", () => ({ fundraisingPortfolioApi: { get: api.get, deals: api.deals, founders: api.founders, summary: vi.fn() } }));
vi.mock("@/lib/api/accounts-api", () => ({ accountsApi: { listLinkedInAccounts: vi.fn().mockResolvedValue({ data: [], error: null }) } }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));
vi.mock("@/hooks/useCrm", () => ({ useWorkspaceRole: () => ({ canWrite: true }) }));
vi.mock("@/lib/saved-funnel", () => ({ saveBlob: saved.saveBlob }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
vi.mock("@/components/ds", async (orig) => ({ ...(await orig<any>()), PageHeader: ({ title, status, actions }: any) => (<header><h1>{title}</h1>{status}{actions}</header>) }));

let Page: any;
beforeAll(async () => {
  class RO { observe() {} unobserve() {} disconnect() {} }
  (globalThis as any).ResizeObserver ??= RO;
  Page = (await import("../FundProfile")).default;
}, 120_000);

const base: any = {
  contact_email: null, twitter_url: null, contact_method: null, cold_outreach: null, has_email: false,
  id: "1", slug: "x", name: "Example", website: null, description: null, hq_city: null, fund_type: "vc", fund_type_label: "Venture capital", country: "India", stages: [], sectors: [],
  cheque_min_usd: null, cheque_max_usd: null, investing: "unknown", decision_makers: 1, verified: false, linkedin_url: null, source_url: null, reviewed_at: null,
};
const person = (id: string, name: string, over: Record<string, unknown> = {}) => ({ id, name, title: "Partner", kind: "partner", decision_maker: true, linkedin_url: `https://www.linkedin.com/in/${id}/`, email: `${id}@example.com`, twitter_url: null, has_linkedin: true, source_url: null, verified: false, evidence: "page", ...over });

function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={["/funds/x"]}><Routes><Route path="/funds/:slug" element={<Page />} /></Routes></MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => { for (const f of Object.values(api)) f.mockReset(); saved.saveBlob.mockReset(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("the People list of a fund", () => {
  const confirmed = [person("ann", "Ann Page"), person("bo", "Bo Page", { decision_maker: false })];
  const withUnconfirmed = [...confirmed, person("uma", "Uma Unconfirmed", { evidence: "unconfirmed" }), person("una", "Una Unconfirmed", { evidence: "unconfirmed", has_linkedin: false, linkedin_url: null, email: null })];
  const profile = () => api.getFund.mockResolvedValue({ ...base, people_count: 2, people: confirmed, people_total: 2, people_unconfirmed: 2, people_without_linkedin: 0 });

  it("hides unconfirmed people by default, with the switch off and the count said", async () => {
    profile();
    mount();
    await screen.findByText("Ann Page");
    expect(screen.queryByText("Uma Unconfirmed")).toBeNull();
    expect(screen.queryByTestId("not-on-page")).toBeNull();
    const sw = screen.getByRole("switch", { name: "Show names not found on the fund's page" });
    expect(sw.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByTestId("unconfirmed-count").textContent).toBe("2 more not found on the fund's page");
    expect(api.getFundPeoplePage).not.toHaveBeenCalled(); // the first page came with the profile
  });

  it("the switch shows them with a badge and no actions, and asks the server for them", async () => {
    profile();
    api.getFundPeoplePage.mockResolvedValue({ items: withUnconfirmed, total: 4, unconfirmed_total: 2, next_offset: null });
    mount();
    await screen.findByText("Ann Page");
    await userEvent.click(screen.getByRole("switch", { name: "Show names not found on the fund's page" }));
    await screen.findByText("Uma Unconfirmed");
    expect(api.getFundPeoplePage).toHaveBeenCalledWith("x", 0, expect.anything(), true);
    expect(screen.getByTestId("unconfirmed-count").textContent).toBe("Showing 2 not found on the fund's page");
    const rows = screen.getAllByTestId("fund-person");
    expect(rows).toHaveLength(4);
    const uma = rows.find((r) => r.textContent?.includes("Uma Unconfirmed"))!;
    expect(uma.getAttribute("data-evidence")).toBe("unconfirmed");
    expect(within(uma).getByTestId("not-on-page").textContent).toBe("Not found on the fund's page");
    // no email, no LinkedIn link, no copy button: the reason is said instead
    expect(within(uma).queryByRole("link")).toBeNull();
    expect(within(uma).queryByRole("button")).toBeNull();
    expect(within(uma).queryByTestId("person-email")).toBeNull();
    expect(within(uma).getByTestId("person-no-actions").textContent).toMatch(/Not used for lists or outreach/);
    // a confirmed person keeps everything
    const ann = rows.find((r) => r.textContent?.includes("Ann Page"))!;
    expect(within(ann).getByTestId("person-email")).toBeTruthy();
    expect(within(ann).getByRole("link", { name: /LinkedIn profile/ })).toBeTruthy();
    expect(within(ann).queryByTestId("not-on-page")).toBeNull();
    // and the switch turns them off again
    await userEvent.click(screen.getByRole("switch", { name: "Show names not found on the fund's page" }));
    await waitFor(() => expect(screen.queryByText("Uma Unconfirmed")).toBeNull());
    expect(screen.getByText("Ann Page")).toBeTruthy();
  });

  it("no switch when the fund has none, and no em dash in the words", async () => {
    api.getFund.mockResolvedValue({ ...base, people_count: 2, people: confirmed, people_total: 2, people_unconfirmed: 0 });
    mount();
    await screen.findByText("Ann Page");
    expect(screen.queryByRole("switch")).toBeNull();
    api.getFund.mockReset();
    cleanup();
    profile();
    mount();
    await screen.findByText("Ann Page");
    expect(screen.getByTestId("unconfirmed-toggle").textContent).not.toMatch(/[—–]/);
  });

  it("a fund whose people were all not found on its page still offers the switch", async () => {
    api.getFund.mockResolvedValue({ ...base, people_count: 0, people: [], people_total: 0, people_unconfirmed: 3 });
    mount();
    expect(await screen.findByText("None of the people on file were found on the fund's page.")).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Show names not found on the fund's page" })).toBeTruthy();
    expect(screen.queryByText("No people on file yet")).toBeNull();
  });

  it("the layout wraps instead of overflowing at 375px (no fixed widths on the rows or the switch)", async () => {
    profile();
    api.getFundPeoplePage.mockResolvedValue({ items: withUnconfirmed, total: 4, next_offset: null });
    mount();
    await screen.findByText("Ann Page");
    await userEvent.click(screen.getByRole("switch"));
    await screen.findByText("Uma Unconfirmed");
    for (const el of [screen.getByTestId("unconfirmed-toggle"), ...screen.getAllByTestId("fund-person")]) {
      expect(el.className).toMatch(/flex-wrap/);
      expect(el.className).not.toMatch(/\bw-\[|\bmin-w-\[|whitespace-nowrap/);
    }
  });
});

describe("the Portfolio tab of a fund", () => {
  const deal = (id: string, company: string, over: Record<string, unknown> = {}) => ({ id, company, company_url: null, sector: "fintech", stage: "seed", year: 2022, founders: [], source_url: "https://src.example", verified: true, evidence: "page", ...over });
  const alpha = deal("1", "Alpha Co", { founders: [{ name: "Fay Founder", linkedin_url: "https://www.linkedin.com/in/fay-founder/" }] });
  const ghost = deal("2", "Ghost AI", { evidence: "unconfirmed", source_url: null, verified: false, founders: [{ name: "Gus Ghost", linkedin_url: "https://www.linkedin.com/in/gus-ghost/" }] });
  const fay = { name: "Fay Founder", linkedin_url: "https://www.linkedin.com/in/fay-founder/", company: "Alpha Co", year: 2022, fund_slug: "x", evidence: "page" };
  const gus = { name: "Gus Ghost", linkedin_url: "https://www.linkedin.com/in/gus-ghost/", company: "Ghost AI", year: 2022, fund_slug: "x", evidence: "unconfirmed" };
  const focus = { deals: 1, sectors: [{ key: "fintech", count: 1, share: 1 }], stages: [{ key: "seed", count: 1, share: 1 }], unlabelled_sector: 0, unlabelled_stage: 0, from_year: null };
  const summary = (over: Record<string, unknown> = {}) => ({
    fund: { slug: "x", name: "Example" }, deals_total: 1, founders_total: 1, unconfirmed_deals: 1, unconfirmed_founders: 1, unconfirmed_by_year: [{ year: 2022, count: 1 }], unverified_deals: 0, undated_deals: 0, last_deal_year: 2022,
    deals_by_year: [{ year: 2022, count: 1 }], years: [], founders: [], actual_focus: { all: focus, last_3_years: focus }, activity: { verdict: "quiet", last_deal_year: 2022, reason: "r" }, ...over,
  });
  const serve = (over: Record<string, unknown> = {}) => {
    api.getFund.mockResolvedValue({ ...base, people_count: 0, people: [], people_total: 0, people_unconfirmed: 0 });
    api.get.mockResolvedValue(summary(over));
    api.deals.mockImplementation(async (_s: string, _o: number, _sig: unknown, include?: boolean) => { const items = include ? [alpha, ghost] : [alpha]; return { items, total: items.length, unconfirmed_total: 1, next_offset: null }; });
    api.founders.mockImplementation(async (_s: string, _o: number, _sig: unknown, include?: boolean) => { const items = include ? [gus, fay] : [fay]; return { items, total: items.length, unconfirmed_total: 1, next_offset: null }; });
  };
  const openTab = async () => { await userEvent.click(await screen.findByRole("tab", { name: "Portfolio" })); };

  it("hides unconfirmed companies and founders by default and says how many", async () => {
    serve();
    mount();
    await openTab();
    await screen.findByText("Alpha Co");
    expect(screen.queryByText("Ghost AI")).toBeNull();
    expect(screen.queryByText("Gus Ghost")).toBeNull();
    expect(screen.queryByTestId("not-on-page")).toBeNull();
    expect(screen.getByRole("switch", { name: "Show names not found on the fund's page" }).getAttribute("aria-checked")).toBe("false");
    expect(screen.getByTestId("unconfirmed-count").textContent).toBe("1 more not found on the fund's page");
    expect(api.deals).toHaveBeenCalledWith("x", 0, expect.anything(), false);
    expect(api.founders).toHaveBeenCalledWith("x", 0, expect.anything(), false);
  });

  it("the switch shows them marked, with no LinkedIn link on the founder, and the year count adds up", async () => {
    serve();
    mount();
    await openTab();
    await screen.findByText("Alpha Co");
    await userEvent.click(screen.getByRole("switch", { name: "Show names not found on the fund's page" }));
    await screen.findByText("Ghost AI");
    const dealCards = screen.getAllByTestId("portfolio-deal");
    expect(dealCards).toHaveLength(2);
    const ghostCard = dealCards.find((c) => c.textContent?.includes("Ghost AI"))!;
    expect(ghostCard.getAttribute("data-evidence")).toBe("unconfirmed");
    expect(within(ghostCard).getByTestId("not-on-page")).toBeTruthy();
    expect(within(ghostCard).queryByRole("link", { name: /Source/ })).toBeNull();
    // the 2022 section counts both deals while they are shown
    const section = screen.getByRole("region", { name: "2022" });
    expect(within(section).getByText("2")).toBeTruthy();
    const rows = await screen.findAllByTestId("portfolio-founder");
    const gusRow = rows.find((r) => r.textContent?.includes("Gus Ghost"))!;
    expect(within(gusRow).getByTestId("not-on-page")).toBeTruthy();
    expect(within(gusRow).queryByRole("link")).toBeNull();
    expect(within(gusRow).getByText(/Not used for lists or outreach/)).toBeTruthy();
    const fayRow = rows.find((r) => r.textContent?.includes("Fay Founder"))!;
    expect(within(fayRow).getByRole("link", { name: /on LinkedIn/ })).toBeTruthy();
    expect(screen.getByTestId("unconfirmed-count").textContent).toBe("Showing 1 not found on the fund's page");
  });

  it("Copy LinkedIn links and Download CSV never include a founder that was not found on the fund's page", async () => {
    serve();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    api.founders.mockImplementation(async (_s: string, _o: number, _sig: unknown, include?: boolean) => { const items = include ? [gus, fay] : [fay]; return { items, total: items.length, next_offset: null }; });
    mount();
    await openTab();
    await screen.findByText("Alpha Co");
    await userEvent.click(screen.getByRole("switch", { name: "Show names not found on the fund's page" }));
    await waitFor(() => expect(screen.getAllByTestId("portfolio-founder")).toHaveLength(2));
    await userEvent.click(screen.getByRole("button", { name: /Copy LinkedIn links/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    const copied = String(writeText.mock.calls[0][0]);
    expect(copied).toContain("fay-founder");
    expect(copied).not.toContain("gus-ghost");
    await userEvent.click(screen.getByRole("button", { name: /Download CSV/ }));
    await waitFor(() => expect(saved.saveBlob).toHaveBeenCalled());
    const csv = await (saved.saveBlob.mock.calls[0][0] as Blob).text();
    expect(csv).toContain("Fay Founder");
    expect(csv).not.toContain("Gus Ghost");
    // the export read the confirmed founders only
    expect(api.founders.mock.calls.filter((c) => c[3] === true).length).toBeGreaterThan(0); // the list on screen
    expect(api.founders).toHaveBeenCalledWith("x", 0); // the export asks for the founders with no include flag
  });

  it("a fund with only unconfirmed companies says none were found on its page and still offers the switch", async () => {
    serve({ deals_total: 0, founders_total: 0, deals_by_year: [], last_deal_year: null, unconfirmed_by_year: [{ year: 2022, count: 1 }], unverified_deals: 0, activity: { verdict: "unknown", last_deal_year: null, reason: "none" } });
    mount();
    await openTab();
    expect(await screen.findByText("No deals found on the fund's page")).toBeTruthy();
    expect(screen.queryByText("No portfolio data is on file yet")).toBeNull();
    expect(screen.queryByText("What they really back")).toBeNull();
    await userEvent.click(screen.getByRole("switch", { name: "Show names not found on the fund's page" }));
    await screen.findByText("Ghost AI");
  });

  it("a fund with no deals at all keeps the old empty state and no switch", async () => {
    serve({ deals_total: 0, founders_total: 0, unconfirmed_deals: 0, unconfirmed_founders: 0, deals_by_year: [], last_deal_year: null, unverified_deals: 0, activity: { verdict: "unknown", last_deal_year: null, reason: "none" } });
    mount();
    await openTab();
    expect(await screen.findByText("No portfolio data is on file yet")).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
  });
});
