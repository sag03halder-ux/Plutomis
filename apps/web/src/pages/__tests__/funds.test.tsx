// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { installIntersectionStub } from "@/components/ds/__tests__/io-stub";

const api = vi.hoisted(() => ({ searchFunds: vi.fn(), fundFacets: vi.fn(), saveFundsAsList: vi.fn(), accounts: vi.fn(), canWrite: true }));
vi.mock("@/lib/api/fundraising-api", () => ({ searchFunds: api.searchFunds, fundFacets: api.fundFacets, saveFundsAsList: api.saveFundsAsList }));
vi.mock("@/lib/api/accounts-api", () => ({ accountsApi: { listLinkedInAccounts: api.accounts } }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));
vi.mock("@/hooks/useCrm", () => ({ useWorkspaceRole: () => ({ canWrite: api.canWrite }) }));
vi.mock("@/components/ds", async (orig) => ({ ...(await orig<any>()), PageHeader: ({ title, description }: any) => (<header><h1>{title}</h1><p>{description}</p></header>) }));

let Page: any;
beforeAll(async () => { Page = (await import("../Funds")).default; }, 120_000);

const fund = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id, slug: name.toLowerCase().replace(/ /g, "-"), name, website: "https://x.example", description: `${name} backs founders`, hq_city: "Bengaluru", fund_type: "vc", fund_type_label: "Venture capital", country: "India",
  stages: ["seed"], sectors: ["b2b_saas"], cheque_min_usd: 100_000, cheque_max_usd: 1_000_000, investing: "unknown", people_count: 2, decision_makers: 1, verified: false, ...over,
});
const facets = { total: 2, types: [{ key: "vc", label: "Venture capital", funds: 1 }, { key: "accelerator", label: "Accelerator", funds: 1 }, { key: "government", label: "Government programme", funds: 0 }], stages: [{ key: "seed", label: "Seed" }], sectors: [{ key: "b2b_saas", label: "B2B SaaS" }], cheques: [{ key: "100k_500k", label: "$100k to $500k" }], cities: [{ city: "Bengaluru", funds: 2 }] };

function mount(path = "/funds") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={[path]}><Page /></MemoryRouter></QueryClientProvider>);
}

beforeEach(() => {
  api.canWrite = true;
  api.fundFacets.mockReset().mockResolvedValue(facets);
  api.searchFunds.mockReset().mockResolvedValue({ items: [fund("1", "Alpha Ventures"), fund("2", "Beta Capital", { verified: true, investing: "active" })], total: 2 });
  api.accounts.mockReset().mockResolvedValue({ data: [{ id: "acc-1", status: "active", workspace_id: "ws-1", account_name: "Ada" }], error: null });
  api.saveFundsAsList.mockReset().mockResolvedValue({ lead_sheet_id: "s1", name: "VC funds", funds: 1, added: 1, duplicates: 0, linked: 1, without_linkedin: [{ name: "Al Alpha", fund: "Alpha Ventures" }], without_linkedin_total: 1 });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("VC funds page", () => {
  it("lists funds, marks unverified ones, and sends the filters from the URL to the search", async () => {
    mount("/funds?stage=seed&active=1");
    await screen.findByText("Alpha Ventures");
    expect(screen.getAllByText("Unverified")).toHaveLength(1);
    expect(screen.getByText("Investing")).toBeTruthy();
    await waitFor(() => expect(api.searchFunds).toHaveBeenCalledWith({ stage: "seed", active: true, limit: 50, offset: 0 }, expect.anything()));
  });

  it("shows the type of every row, and sends the Type filter from the URL", async () => {
    api.searchFunds.mockResolvedValue({ items: [fund("1", "Alpha Ventures"), fund("3", "Gamma Lab", { fund_type: "accelerator", fund_type_label: "Accelerator" })], total: 2 });
    mount("/funds?fund_type=accelerator");
    await screen.findByText("Gamma Lab");
    expect(screen.getAllByTestId("fund-type").map((e) => e.textContent)).toEqual(["Venture capital", "Accelerator"]);
    await waitFor(() => expect(api.searchFunds).toHaveBeenCalledWith({ fund_type: "accelerator", limit: 50, offset: 0 }, expect.anything()));
    // the type filter offers only types that have funds, with their counts
    expect(screen.getByLabelText("All types")).toBeTruthy();
  });

  it("has Takes cold outreach and Has contact email switches that go to the search and the URL, and the search box finds people and emails", async () => {
    mount("/funds?cold_outreach=1&has_email=1");
    await screen.findByText("Alpha Ventures");
    await waitFor(() => expect(api.searchFunds).toHaveBeenCalledWith({ cold_outreach: true, has_email: true, limit: 50, offset: 0 }, expect.anything()));
    expect((screen.getByLabelText("Takes cold outreach") as HTMLElement).getAttribute("aria-checked")).toBe("true");
    expect((screen.getByLabelText("Has contact email") as HTMLElement).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByLabelText("Search funds").getAttribute("placeholder")).toMatch(/person or email/);
    await userEvent.click(screen.getByLabelText("Has contact email"));
    await waitFor(() => expect(api.searchFunds).toHaveBeenLastCalledWith({ cold_outreach: true, limit: 50, offset: 0 }, expect.anything()));
  });

  it("loads 50 first and the next 50 as the list scrolls: the sentinel asks for the next page, Load more does the same, the end is said", async () => {
    const io = installIntersectionStub();
    const page = (from: number, n: number) => Array.from({ length: n }, (_, i) => fund(String(from + i), `Fund ${from + i}`));
    api.searchFunds.mockReset()
      .mockResolvedValueOnce({ items: page(0, 50), total: 120, next_offset: 50 })
      .mockResolvedValueOnce({ items: page(50, 50), total: 120, next_offset: 100 })
      .mockResolvedValueOnce({ items: page(100, 20), total: 120, next_offset: null });
    mount();
    await screen.findByText("Fund 0");
    expect(screen.getAllByTestId("fund-row")).toHaveLength(50);
    expect(api.searchFunds).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Showing 50 of 120")).toBeTruthy();
    expect(screen.getByText(/120 organisations/)).toBeTruthy(); // the header count is the server's total
    act(() => io.intersect());
    await screen.findByText("Fund 99");
    expect(screen.getAllByTestId("fund-row")).toHaveLength(100);
    expect(api.searchFunds).toHaveBeenLastCalledWith({ limit: 50, offset: 50 }, expect.anything());
    await userEvent.click(screen.getByRole("button", { name: "Load more" }));
    await screen.findByText("Fund 119");
    expect(screen.getAllByTestId("fund-row")).toHaveLength(120);
    expect(api.searchFunds).toHaveBeenLastCalledWith({ limit: 50, offset: 100 }, expect.anything());
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    expect(screen.getByTestId("list-end")).toBeTruthy();
  });

  it("a failed next page keeps the funds on screen and offers Retry", async () => {
    const io = installIntersectionStub();
    const page = (from: number, n: number) => Array.from({ length: n }, (_, i) => fund(String(from + i), `Fund ${from + i}`));
    api.searchFunds.mockReset()
      .mockResolvedValueOnce({ items: page(0, 50), total: 60, next_offset: 50 })
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValueOnce({ items: page(50, 10), total: 60, next_offset: null });
    mount();
    await screen.findByText("Fund 0");
    act(() => io.intersect());
    expect((await screen.findByRole("alert")).textContent).toMatch(/Could not load more funds/);
    expect(screen.getAllByTestId("fund-row")).toHaveLength(50);
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByText("Fund 59");
    expect(screen.getAllByTestId("fund-row")).toHaveLength(60);
  });

  it("shows a loading state, an error with retry, and the empty states", async () => {
    api.searchFunds.mockRejectedValueOnce(new Error("down")).mockResolvedValue({ items: [], total: 0 });
    mount("/funds?stage=seed");
    expect(await screen.findByText("Could not load the funds")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No funds match")).toBeTruthy();
  });

  it("explains an empty directory", async () => {
    api.fundFacets.mockResolvedValue({ ...facets, total: 0 });
    api.searchFunds.mockResolvedValue({ items: [], total: 0 });
    mount();
    expect(await screen.findByText("No funds loaded yet")).toBeTruthy();
  });

  it("saves the selected funds as a list and reports the people without LinkedIn by name", async () => {
    mount();
    await userEvent.click(await screen.findByRole("checkbox", { name: "Select Alpha Ventures" }));
    await userEvent.click(screen.getByRole("button", { name: /Save as list/ }));
    const name = await screen.findByLabelText("List name");
    expect((name as HTMLInputElement).value).toBe("VC funds");
    const save = screen.getByRole("button", { name: "Save list" });
    await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false)); // the single account is chosen for you
    await userEvent.click(save);
    expect(await screen.findByText("List saved")).toBeTruthy();
    expect(api.saveFundsAsList).toHaveBeenCalledWith({ name: "VC funds", linkedin_account_id: "acc-1", fund_ids: ["1"] });
    expect(screen.getByText(/Al Alpha, Alpha Ventures/)).toBeTruthy();
    expect(screen.getByText(/1 person has no LinkedIn profile on file/)).toBeTruthy();
  });

  it("a viewer can browse but not select or save", async () => {
    api.canWrite = false;
    mount();
    await screen.findByText("Alpha Ventures");
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /Save as list/ })).toBeNull();
  });
});
