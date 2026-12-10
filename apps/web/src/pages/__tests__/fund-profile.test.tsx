// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { installIntersectionStub } from "@/components/ds/__tests__/io-stub";

const api = vi.hoisted(() => ({ getFund: vi.fn(), getFundPeoplePage: vi.fn(), canWrite: true }));
vi.mock("@/lib/api/fundraising-api", () => ({ getFund: api.getFund, getFundPeoplePage: api.getFundPeoplePage, saveFundsAsList: vi.fn() }));
vi.mock("@/lib/api/accounts-api", () => ({ accountsApi: { listLinkedInAccounts: vi.fn().mockResolvedValue({ data: [], error: null }) } }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));
vi.mock("@/hooks/useCrm", () => ({ useWorkspaceRole: () => ({ canWrite: api.canWrite }) }));
vi.mock("@/components/ds", async (orig) => ({ ...(await orig<any>()), PageHeader: ({ title, status, actions }: any) => (<header><h1>{title}</h1>{status}{actions}</header>) }));

let Page: any;
beforeAll(async () => { Page = (await import("../FundProfile")).default; }, 120_000);

const base: any = {
  contact_email: null, twitter_url: null, contact_method: null, cold_outreach: null, has_email: false,
  id: "1", slug: "x", name: "Example", website: null, description: null, hq_city: null, fund_type: "vc", fund_type_label: "Venture capital", country: "India", stages: [], sectors: [],
  cheque_min_usd: null, cheque_max_usd: null, investing: "unknown", people_count: 0, decision_makers: 0, verified: false, linkedin_url: null, source_url: "https://example.com/src", reviewed_at: null, people: [],
};

function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={["/funds/x"]}><Routes><Route path="/funds/:slug" element={<Page />} /></Routes></MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => { api.canWrite = true; api.getFund.mockReset(); api.getFundPeoplePage.mockReset(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("fund profile contact details", () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  beforeEach(() => { writeText.mockClear(); Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true }); });

  it("shows the contact method and cold outreach chips, the email with a copy button, and the Twitter link", async () => {
    api.getFund.mockResolvedValue({ ...base, contact_email: "hello@example.com", twitter_url: "https://x.com/example_vc", contact_method: "intros", cold_outreach: "never" });
    mount();
    await screen.findByTestId("fund-email");
    expect(screen.getByTestId("contact-method").textContent).toBe("Prefers warm intros");
    expect(screen.getByTestId("cold-outreach").textContent).toBe("No cold outreach");
    expect(screen.getByRole("link", { name: "hello@example.com" }).getAttribute("href")).toBe("mailto:hello@example.com");
    const tw = screen.getByRole("link", { name: /x\.com\/example_vc/ });
    expect(tw.getAttribute("href")).toBe("https://x.com/example_vc");
    expect(tw.getAttribute("rel")).toContain("noopener");
    await userEvent.click(screen.getByRole("button", { name: "Copy the fund email" }));
    expect(writeText).toHaveBeenCalledWith("hello@example.com");
  });

  it("shows no Contact section when nothing is on file", async () => {
    api.getFund.mockResolvedValue({ ...base });
    mount();
    await screen.findByRole("heading", { name: "Example" });
    expect(screen.queryByText("Contact")).toBeNull();
    expect(screen.queryByTestId("fund-email")).toBeNull();
  });

  it("each person shows an email with a copy button and a Twitter link when on file, and nothing made up when not", async () => {
    api.getFund.mockResolvedValue({
      ...base, people_count: 2, decision_makers: 1,
      people: [
        { id: "p1", name: "Asha", title: "Partner", kind: "partner", decision_maker: true, linkedin_url: null, email: "asha@example.com", twitter_url: "https://twitter.com/asha", has_linkedin: false, source_url: null, verified: false },
        { id: "p2", name: "Bo", title: null, kind: "other", decision_maker: true, linkedin_url: null, email: null, twitter_url: null, has_linkedin: false, source_url: null, verified: false },
      ],
    });
    mount();
    await screen.findByText("Asha");
    expect(screen.getAllByTestId("person-email")).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: "Copy email of Asha" }));
    expect(writeText).toHaveBeenCalledWith("asha@example.com");
    expect(screen.getByRole("link", { name: /^Twitter/ }).getAttribute("href")).toBe("https://twitter.com/asha");
  });
});

describe("fund profile", () => {
  it("shows the type, Unverified, and Not stated for what a venture fund has not given", async () => {
    api.getFund.mockResolvedValue({ ...base });
    mount();
    await screen.findByRole("heading", { name: "Example" });
    expect(screen.getByTestId("fund-type").textContent).toBe("Venture capital");
    expect(screen.getByText("Unverified")).toBeTruthy();
    expect(screen.getByText("Cheque size")).toBeTruthy();
    expect(screen.getAllByText("Not stated").length).toBeGreaterThan(0);
    expect(screen.getByText("No people on file yet")).toBeTruthy();
  });

  it("an individual angel investor shows no empty stage, sector, cheque or city rows, and says nothing is added by saving it", async () => {
    api.getFund.mockResolvedValue({ ...base, name: "Jane Angel", fund_type: "angel_investor", fund_type_label: "Angel investor", description: "Early backer." });
    mount();
    await screen.findByRole("heading", { name: "Jane Angel" });
    expect(screen.getByTestId("fund-type").textContent).toBe("Angel investor");
    expect(screen.getByText("Early backer.")).toBeTruthy();
    for (const label of ["Stages", "Sectors", "Cheque size", "Based in"]) expect(screen.queryByText(label)).toBeNull();
    expect(screen.queryByText("Not stated")).toBeNull();
    expect(screen.getByText("An individual investor")).toBeTruthy();
    expect(screen.getByText(/adds nobody unless a person with a LinkedIn profile is on file/)).toBeTruthy();
  });

  it("an angel investor shows the rows it does have", async () => {
    api.getFund.mockResolvedValue({ ...base, fund_type: "angel_investor", fund_type_label: "Angel investor", cheque_min_usd: 25_000, cheque_max_usd: 100_000, hq_city: "Mumbai", stages: ["pre_seed"] });
    mount();
    await screen.findByText("Cheque size");
    expect(screen.getByText("$25k to $100k")).toBeTruthy();
    expect(screen.getByText("Mumbai, India")).toBeTruthy();
    expect(screen.getByText("Stages")).toBeTruthy();
    expect(screen.queryByText("Sectors")).toBeNull();
  });
});

describe("the people of a fund load 50 at a time", () => {
  const person = (i: number, over: Record<string, unknown> = {}) => ({ id: `p${i}`, name: `Person ${i}`, title: "Partner", kind: "partner", decision_maker: i < 70, linkedin_url: null, email: null, twitter_url: null, has_linkedin: i % 2 === 0, source_url: null, verified: false, ...over });
  const people = (from: number, n: number) => Array.from({ length: n }, (_, i) => person(from + i));

  it("shows the first 50 from the profile, loads the next 50 when the end scrolls into view, and says the end", async () => {
    const io = installIntersectionStub();
    api.getFund.mockResolvedValue({ ...base, people_count: 120, decision_makers: 70, people: people(0, 50), people_total: 120, people_without_linkedin: 35 });
    api.getFundPeoplePage
      .mockResolvedValueOnce({ items: people(50, 50), total: 120, next_offset: 100 })
      .mockResolvedValueOnce({ items: people(100, 20), total: 120, next_offset: null });
    mount();
    await screen.findByText("Person 0");
    expect(screen.getAllByTestId("fund-person")).toHaveLength(50);
    expect(api.getFundPeoplePage).not.toHaveBeenCalled(); // the first page came with the profile
    expect(screen.getByText("Showing 50 of 120")).toBeTruthy();
    // the warning counts the whole team (35 of 70), not the 50 on screen
    expect(screen.getByText("35 of 70 decision makers have no LinkedIn profile on file")).toBeTruthy();
    act(() => io.intersect());
    await screen.findByText("Person 99");
    expect(api.getFundPeoplePage).toHaveBeenLastCalledWith("x", 50, expect.anything(), false);
    await userEvent.click(screen.getByRole("button", { name: "Load more" }));
    await screen.findByText("Person 119");
    expect(api.getFundPeoplePage).toHaveBeenLastCalledWith("x", 100, expect.anything(), false);
    expect(screen.getAllByTestId("fund-person")).toHaveLength(120);
    expect(screen.getByTestId("list-end")).toBeTruthy();
  });

  it("keeps the people on screen when the next page fails, and Retry loads it", async () => {
    const io = installIntersectionStub();
    api.getFund.mockResolvedValue({ ...base, decision_makers: 0, people: people(0, 50), people_total: 60 });
    api.getFundPeoplePage.mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce({ items: people(50, 10), total: 60, next_offset: null });
    mount();
    await screen.findByText("Person 0");
    act(() => io.intersect());
    expect((await screen.findByRole("alert")).textContent).toMatch(/Could not load more people: down/);
    expect(screen.getAllByTestId("fund-person")).toHaveLength(50);
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.getAllByTestId("fund-person")).toHaveLength(60));
  });

  it("a short team shows no Load more and still says the end", async () => {
    api.getFund.mockResolvedValue({ ...base, people_count: 2, decision_makers: 1, people: people(0, 2), people_total: 2, people_without_linkedin: 0 });
    mount();
    await screen.findByText("Person 0");
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    expect(screen.getByTestId("list-end")).toBeTruthy();
  });
});
