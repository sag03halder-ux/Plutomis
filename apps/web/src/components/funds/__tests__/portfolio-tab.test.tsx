// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import type { FundPortfolio } from "@/lib/api/fundraising-portfolio-api";
import { installIntersectionStub } from "@/components/ds/__tests__/io-stub";

const api = vi.hoisted(() => ({ get: vi.fn(), deals: vi.fn(), founders: vi.fn() }));
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const saved = vi.hoisted(() => ({ saveBlob: vi.fn() }));
vi.mock("@/lib/api/fundraising-portfolio-api", () => ({ fundraisingPortfolioApi: { get: api.get, deals: api.deals, founders: api.founders, summary: vi.fn() } }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: toasts.success, error: toasts.error }) }));
vi.mock("@/lib/saved-funnel", () => ({ saveBlob: saved.saveBlob }));

import { PortfolioTab } from "../PortfolioTab";

const deal = (id: string, company: string, year: number | null, extra: Record<string, unknown> = {}) => ({
  id, company, company_url: null, sector: null, stage: null, year, founders: [], source_url: null, verified: false, ...extra,
});

const data = (over: Partial<FundPortfolio> = {}): FundPortfolio => {
  const years = [
    { year: 2026, deals: [deal("1", "Aeria", 2026, { sector: "fintech", stage: "seed", company_url: "https://aeria.example", source_url: "https://src.example/aeria", founders: [{ name: "Priyanka Gera", linkedin_url: "https://www.linkedin.com/in/gera-priyanka/" }, { name: "No Link", linkedin_url: null }] })] },
    { year: 2025, deals: [deal("2", "Beta", 2025, { sector: "fintech", stage: "series_a", verified: true })] },
    { year: 2024, deals: [deal("3", "Gamma", 2024, { sector: "ai" })] },
    { year: 2020, deals: [deal("4", "Old Co", 2020, { sector: "ai" })] },
  ];
  return {
    fund: { slug: "fund-a", name: "Fund A" }, deals_total: 4, unverified_deals: 3, undated_deals: 0, last_deal_year: 2026,
    deals_by_year: years.map((y) => ({ year: y.year, count: y.deals.length })), years,
    actual_focus: {
      all: { deals: 4, sectors: [{ key: "fintech", count: 2, share: 0.5 }, { key: "ai", count: 2, share: 0.5 }], stages: [{ key: "seed", count: 1, share: 0.5 }, { key: "series_a", count: 1, share: 0.5 }], unlabelled_sector: 0, unlabelled_stage: 2, from_year: null },
      last_3_years: { deals: 3, sectors: [{ key: "fintech", count: 2, share: 0.667 }, { key: "ai", count: 1, share: 0.333 }], stages: [{ key: "seed", count: 1, share: 0.5 }, { key: "series_a", count: 1, share: 0.5 }], unlabelled_sector: 0, unlabelled_stage: 1, from_year: 2024 },
    },
    activity: { verdict: "active", last_deal_year: 2026, reason: "The latest deal on file is from 2026." },
    founders: [
      { name: "Priyanka Gera", linkedin_url: "https://www.linkedin.com/in/gera-priyanka/", company: "Aeria", year: 2026, fund_slug: "fund-a" },
      { name: "No Link", linkedin_url: null, company: "Aeria", year: 2026, fund_slug: "fund-a" },
    ],
    ...over,
  };
};

const renderTab = (props: Partial<React.ComponentProps<typeof PortfolioTab>> = {}) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><PortfolioTab fundSlug="fund-a" fundName="Fund A" {...props} /></QueryClientProvider>);
};

/** The server for one fund: the numbers from get(), and the deals and founders as flat lists of 50 per page (what the API does). */
function serve(d: FundPortfolio, over: { deals?: any[]; founders?: any[] } = {}) {
  const deals = over.deals ?? d.years.flatMap((y) => y.deals);
  const founders = over.founders ?? d.founders;
  const page = (all: any[]) => async (_slug: string, offset: number) => ({ items: all.slice(offset, offset + 50), total: all.length, next_offset: offset + 50 < all.length ? offset + 50 : null });
  api.get.mockResolvedValue({ ...d, years: [], founders: [], founders_total: founders.length });
  api.deals.mockImplementation(page(deals));
  api.founders.mockImplementation(page(founders));
}

beforeAll(() => {
  class RO { observe() {} unobserve() {} disconnect() {} }
  (globalThis as any).ResizeObserver ??= RO;
});
beforeEach(() => { api.get.mockReset(); api.deals.mockReset().mockResolvedValue({ items: [], total: 0, next_offset: null }); api.founders.mockReset().mockResolvedValue({ items: [], total: 0, next_offset: null }); toasts.success.mockReset(); toasts.error.mockReset(); saved.saveBlob.mockReset(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("PortfolioTab states", () => {
  it("shows a loading state first", () => {
    api.get.mockReturnValue(new Promise(() => {}));
    renderTab();
    expect(screen.getByText("Loading the portfolio")).toBeTruthy();
  });

  it("says plainly that no portfolio data is on file when the fund has no deals", async () => {
    api.get.mockResolvedValue(data({ deals_total: 0, unverified_deals: 0, last_deal_year: null, deals_by_year: [], years: [], founders: [], activity: { verdict: "unknown", last_deal_year: null, reason: "No deals." } }));
    renderTab();
    expect(await screen.findByText("No portfolio data is on file yet")).toBeTruthy();
    expect(screen.getByText(/does not mean the fund has made no investments/)).toBeTruthy();
    expect(screen.queryByText("Active now")).toBeNull();
  });

  it("shows the error and retries", async () => {
    api.get.mockRejectedValueOnce(new Error("Server is down")).mockResolvedValueOnce({ ...data(), years: [], founders: [] });
    renderTab();
    expect(await screen.findByText("Could not load the portfolio")).toBeTruthy();
    expect(screen.getByText("Server is down")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Active now")).toBeTruthy();
    expect(api.get).toHaveBeenCalledTimes(2);
  });
});

describe("PortfolioTab with data", () => {
  it("shows the active indicator with the last deal year", async () => {
    serve(data());
    renderTab();
    expect(await screen.findByText("Active now")).toBeTruthy();
    expect(screen.getByText("Latest deal on file: 2026")).toBeTruthy();
  });

  it("shows a quiet fund as Quiet, not Active", async () => {
    serve(data({ last_deal_year: 2020, activity: { verdict: "quiet", last_deal_year: 2020, reason: "The latest deal on file is from 2020." } }));
    renderTab();
    expect(await screen.findByText("Quiet")).toBeTruthy();
    expect(screen.queryByText("Active now")).toBeNull();
  });

  it("lists years newest first as headed sections, with the server's count for each year", async () => {
    serve(data());
    renderTab();
    await screen.findByText("Active now");
    await screen.findByText("Old Co");
    const headings = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent).filter((t) => /^\d{4}$/.test(t ?? ""));
    expect(headings).toEqual(["2026", "2025", "2024", "2020"]);
    expect(screen.queryByRole("button", { name: /older year/ })).toBeNull();
    expect(api.deals).toHaveBeenCalledWith("fund-a", 0, expect.anything(), false);
    expect(api.get).toHaveBeenCalledWith("fund-a", expect.anything(), { lists: false }); // the numbers only: the lists page themselves
  });

  it("marks unverified deals and not verified ones, with sector and stage chips", async () => {
    serve(data());
    renderTab();
    await screen.findByText("Active now");
    const aeria = (await screen.findByRole("heading", { level: 4, name: /Aeria/ })).closest("li")!;
    expect(within(aeria).getByText("Unverified")).toBeTruthy();
    expect(within(aeria).getByText("Fintech")).toBeTruthy();
    expect(within(aeria).getByText("Seed")).toBeTruthy();
    const beta = screen.getByRole("heading", { level: 4, name: "Beta" }).closest("li")!;
    expect(within(beta).queryByText("Unverified")).toBeNull();
    expect(screen.getByText(/3 of 4 deals are unverified/)).toBeTruthy();
  });

  it("links founders to LinkedIn in a new tab safely, and says when there is no link", async () => {
    serve(data());
    renderTab();
    await screen.findByText("Active now");
    const aeria = (await screen.findByRole("heading", { level: 4, name: /Aeria/ })).closest("li")!;
    const link = within(aeria).getByRole("link", { name: /Priyanka Gera on LinkedIn/ });
    expect(link.getAttribute("href")).toBe("https://www.linkedin.com/in/gera-priyanka/");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(within(aeria).getByText("No Link")).toBeTruthy();
    expect(within(aeria).getAllByRole("link", { name: /on LinkedIn/ })).toHaveLength(1);
  });

  it("compares what the fund really backs with its stated thesis", async () => {
    serve(data());
    renderTab({ statedSectors: ["fintech", "edtech"], statedStages: ["seed"] });
    await screen.findByText("Active now");
    const sectors = screen.getByRole("list", { name: "Sectors" });
    expect(within(sectors).getByText("Fintech").closest("li")!.textContent).toContain("In stated thesis");
    expect(within(sectors).getByText("AI").closest("li")!.textContent).not.toContain("In stated thesis");
    expect(within(sectors).getByText("Edtech").closest("li")!.textContent).toContain("Stated, no deals on file");
    expect(within(sectors).getByText("Fintech").closest("li")!.textContent).toContain("2 deals, 50% of the portfolio, 67% of the last 3 years");
    expect(screen.getByText(/Only 2 deals on file carry this label/)).toBeTruthy();
  });

  it("does not talk about a thesis when none is passed", async () => {
    serve(data());
    renderTab();
    await screen.findByText("Active now");
    expect(screen.queryByText("In stated thesis")).toBeNull();
  });
});

describe("Portfolio founders to contact", () => {
  it("copies only the LinkedIn links", async () => {
    serve(data());
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    renderTab();
    await screen.findByText("Active now");
    await user.click(await screen.findByRole("button", { name: /Copy LinkedIn links/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("https://www.linkedin.com/in/gera-priyanka/"));
    expect(toasts.success).toHaveBeenCalled();
    expect(screen.getAllByRole("status").map((s) => s.textContent).join(" ")).toContain("Copied 1 LinkedIn link.");
  });

  it("tells the person when the browser blocks the clipboard", async () => {
    serve(data());
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("denied"));
    renderTab();
    await screen.findByText("Active now");
    await user.click(screen.getByRole("button", { name: /Copy LinkedIn links/ }));
    await waitFor(() => expect(toasts.error).toHaveBeenCalled());
  });

  it("downloads a CSV with every founder", async () => {
    serve(data());
    renderTab();
    await screen.findByText("Active now");
    await userEvent.click(screen.getByRole("button", { name: /Download CSV/ }));
    expect(saved.saveBlob).toHaveBeenCalledTimes(1);
    const [blob, filename] = saved.saveBlob.mock.calls[0];
    expect(filename).toMatch(/^fund-a-portfolio-founders-\d{4}-\d{2}-\d{2}\.csv$/);
    const text = await new Promise<string>((res) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.readAsText(blob); });
    expect(text.split("\n")[0]).toBe("name,linkedin_url,company,year,fund");
    expect(text).toContain("No Link,,Aeria,2026,Fund A");
  });

  it("says so, and copies nothing, when no founder has a LinkedIn link", async () => {
    serve(data({ founders: [{ name: "No Link", linkedin_url: null, company: "Aeria", year: 2026, fund_slug: "fund-a" }] }));
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    writeText.mockClear();
    renderTab();
    await screen.findByText("Active now");
    await screen.findByText("No LinkedIn link on file");
    await userEvent.click(screen.getByRole("button", { name: /Copy LinkedIn links/ }));
    await waitFor(() => expect(screen.getAllByRole("status").map((s) => s.textContent).join(" ")).toContain("No founder here has a LinkedIn link on file."));
    expect(writeText).not.toHaveBeenCalled();
  });

  it("loads 50 founders first and 50 more on scroll, and copy and CSV cover every founder, not only those on screen", async () => {
    const io = installIntersectionStub();
    const everyone = Array.from({ length: 120 }, (_, i) => ({ name: `Founder ${String(i).padStart(3, "0")}`, linkedin_url: `https://www.linkedin.com/in/f${i}/`, company: `Co ${i}`, year: 2024, fund_slug: "fund-a" }));
    serve(data(), { founders: everyone });
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    writeText.mockClear();
    renderTab();
    await screen.findByText("Founder 000");
    const section = screen.getByRole("heading", { name: "Portfolio founders to contact" }).closest("section")!;
    expect(within(section).getAllByRole("listitem")).toHaveLength(50);
    expect(within(section).getByText("Showing 50 of 120")).toBeTruthy();
    act(() => io.intersect());
    await within(section).findByText("Founder 099");
    expect(api.founders).toHaveBeenLastCalledWith("fund-a", 50, expect.anything(), false);
    // copy reads the pages not yet on screen, then copies all 120
    await userEvent.click(within(section).getByRole("button", { name: /Copy LinkedIn links/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(String(writeText.mock.calls[0][0]).split("\n")).toHaveLength(120);
    await userEvent.click(within(section).getByRole("button", { name: /Download CSV/ }));
    await waitFor(() => expect(saved.saveBlob).toHaveBeenCalled());
    const text = await new Promise<string>((res) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.readAsText(saved.saveBlob.mock.calls[0][0]); });
    expect(text.trim().split("\n")).toHaveLength(121);
  });
});

describe("deals with no stated year", () => {
  const withUndated = () => {
    const base = data();
    const undated = [
      deal("u1", "Undated Alpha", null, { sector: "ai", company_url: "https://alpha.example", founders: [{ name: "Una Undated", linkedin_url: "https://www.linkedin.com/in/una/" }] }),
      deal("u2", "Undated Beta", null),
    ];
    return data({
      deals_total: 6, undated_deals: 2, unverified_deals: 5,
      years: [...base.years, { year: null, deals: undated }],
      deals_by_year: [...base.deals_by_year, { year: null, count: 2 }],
      founders: [...base.founders, { name: "Una Undated", linkedin_url: "https://www.linkedin.com/in/una/", company: "Undated Alpha", year: null, fund_slug: "fund-a" }],
    });
  };

  it("shows 'Year not stated' as the last section, after every year", async () => {
    serve(withUndated());
    renderTab();
    await screen.findByText("Active now");
    await screen.findByText("Undated Alpha");
    const headings = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent).filter((t) => /^\d{4}$|Year not stated/.test(t ?? ""));
    expect(headings).toEqual(["2026", "2025", "2024", "2020", "Year not stated"]);
    expect(screen.getByText("Undated Alpha")).toBeTruthy();
    expect(screen.getByText("The source lists these companies without a year.")).toBeTruthy();
  });

  it("says how many deals have no year, and keeps the activity indicator on the dated ones", async () => {
    serve(withUndated());
    renderTab();
    expect(await screen.findByText("Active now")).toBeTruthy();
    expect(screen.getByText(/2 without a stated year/)).toBeTruthy();
    expect(screen.getByText(/2 deals on file has no stated year|2 deals on file have no stated year/)).toBeTruthy();
  });

  it("lists their founders in the founders-to-contact list, without a year", async () => {
    serve(withUndated());
    renderTab();
    await screen.findByText("Active now");
    const list = screen.getByRole("heading", { name: "Portfolio founders to contact" }).closest("section")!;
    const row = (await within(list).findByText("Una Undated")).closest("li")!;
    expect(row.textContent).toContain(", Undated Alpha");
    expect(row.textContent).not.toMatch(/\(\d{4}\)/);
    expect(within(list).getByRole("button", { name: /Copy LinkedIn links/ })).toBeTruthy();
  });

  it("exports them with a blank year cell", async () => {
    serve(withUndated());
    renderTab();
    await screen.findByText("Active now");
    await userEvent.click(screen.getByRole("button", { name: /Download CSV/ }));
    const [blob] = saved.saveBlob.mock.calls[0];
    const text = await new Promise<string>((res) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.readAsText(blob); });
    expect(text).toContain("Una Undated,https://www.linkedin.com/in/una/,Undated Alpha,,Fund A");
  });

  it("a fund whose deals all lack a year is 'Not enough data', not Active or Quiet, and still lists the companies", async () => {
    serve(data({
      deals_total: 2, undated_deals: 2, unverified_deals: 2, last_deal_year: null, deals_by_year: [{ year: null, count: 2 }],
      years: [{ year: null, deals: [deal("u1", "Only One", null), deal("u2", "Only Two", null)] }],
      activity: { verdict: "unknown", last_deal_year: null, reason: "None of the deals on file has a year, so we cannot tell whether this fund is investing now." },
      actual_focus: { all: { deals: 2, sectors: [], stages: [], unlabelled_sector: 2, unlabelled_stage: 2, from_year: null }, last_3_years: { deals: 0, sectors: [], stages: [], unlabelled_sector: 0, unlabelled_stage: 0, from_year: 2024 } },
      founders: [],
    }));
    renderTab();
    expect(await screen.findByText("Not enough data")).toBeTruthy();
    expect(screen.getByText("2 deals on file, none with a stated year")).toBeTruthy();
    expect(screen.queryByText("Active now")).toBeNull();
    expect(screen.queryByText("Quiet")).toBeNull();
    expect(await screen.findByText("Only One")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 3, name: "Year not stated" })).toBeTruthy();
  });

  it("loads 50 deals first and the next 50 as the list scrolls, a year carrying on across pages, with the server's count and an end line", async () => {
    const io = installIntersectionStub();
    const many = Array.from({ length: 120 }, (_, i) => deal(`m${i}`, `Many ${String(i).padStart(3, "0")}`, 2024));
    serve(data({ deals_total: 120, deals_by_year: [{ year: 2024, count: 120 }], founders: [] }), { deals: many, founders: [] });
    renderTab();
    await screen.findByText("Many 000");
    expect(screen.getAllByRole("heading", { level: 4 })).toHaveLength(50);
    expect(screen.getByRole("heading", { level: 3, name: "2024" }).parentElement!.textContent).toContain("120"); // the whole year, not the part loaded
    expect(screen.getByText("Showing 50 of 120")).toBeTruthy();
    act(() => io.intersect());
    await screen.findByText("Many 099");
    expect(screen.getAllByRole("heading", { level: 4 })).toHaveLength(100);
    expect(screen.getAllByRole("heading", { level: 3, name: "2024" })).toHaveLength(1); // still one section
    await userEvent.click(screen.getByRole("button", { name: "Load more" }));
    await screen.findByText("Many 119");
    expect(screen.getAllByRole("heading", { level: 4 })).toHaveLength(120);
    expect(api.deals.mock.calls.map((c) => c[1])).toEqual([0, 50, 100]);
    expect(screen.getAllByTestId("list-end").length).toBeGreaterThan(0);
  });

  it("keeps the deals on screen when the next page fails, and Retry loads it", async () => {
    const io = installIntersectionStub();
    const many = Array.from({ length: 70 }, (_, i) => deal(`m${i}`, `Many ${String(i).padStart(3, "0")}`, 2024));
    serve(data({ deals_total: 70, deals_by_year: [{ year: 2024, count: 70 }], founders: [] }), { deals: many, founders: [] });
    renderTab();
    await screen.findByText("Many 000");
    const real = api.deals.getMockImplementation()!;
    api.deals.mockRejectedValueOnce(new Error("offline"));
    act(() => io.intersect());
    expect((await screen.findAllByRole("alert"))[0].textContent).toMatch(/Could not load more companies: offline/);
    expect(screen.getAllByRole("heading", { level: 4 })).toHaveLength(50);
    api.deals.mockImplementation(real);
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByText("Many 069");
  });
});

describe("copy rules", () => {
  it("has no em dash or en dash in the component text", () => {
    const dir = resolve(__dirname, "..");
    for (const file of readdirSync(dir).filter((f) => /^Portfolio.*\.tsx$/.test(f))) {
      const src = readFileSync(resolve(dir, file), "utf8");
      expect(/[–—]/.test(src), file).toBe(false);
    }
  });
});
