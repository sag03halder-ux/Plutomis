// @vitest-environment jsdom
/**
 * The Lead sheets | Campaigns filter in the All people view: the request it sends, the URL state, the saved views, the
 * rail and the popover of the narrow layout. The Outreach view is checked for being unchanged. The API is a recorder.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router-dom";
import { TooltipProvider } from "@/components/ui/tooltip";

const api = vi.hoisted(() => ({
  listPeople: vi.fn(),
  listOptions: vi.fn(),
  listViews: vi.fn(),
  outreachSummary: vi.fn(),
}));
vi.mock("@/lib/api/crm-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/api/crm-api")>()),
  crmApi: { ...api, listProperties: async () => [], listTags: async () => [] },
}));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "u-1" } }) }));
vi.mock("@/hooks/useWorkspaceMembers", () => ({ useWorkspaceMembers: () => ({ data: [] }) }));

import { CrmPeopleTab } from "@/pages/Crm";

const person = (id: string, name: string) => ({
  id, full_name: name, headline: "CTO", location: null, avatar_url: null, primary_email: null, company: null, company_name: "Acme", owner_user_id: null,
  tags: [], properties: {}, lead_count: 1, last_interaction_at: null, created_at: "2026-10-01T00:00:00Z", unlinked: false,
});
const OPTIONS = {
  lists: [
    { id: "s1", name: "Q4 founders", lead_count: 120, campaigns: [], state: "active", campaign: null, lead_sheet_id: "s1" },
    { id: "s2", name: "Conference list", lead_count: 48, campaigns: [], state: "no_campaign", campaign: null, lead_sheet_id: "s2" },
  ],
  campaigns: [
    { id: "c1", name: "Founders outreach", status: "active", lead_sheet_id: "s1", lead_count: 120 },
    { id: "c2", name: "Reactivation", status: "paused", lead_sheet_id: null, lead_count: 7 },
  ],
  states: { active: { leads: 120 }, not_active: { leads: 7 }, no_campaign: { leads: 48 } },
  truncated: false,
};

function Where() {
  const l = useLocation();
  return <span data-testid="where">{l.pathname + l.search}</span>;
}
function renderAt(url: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <MemoryRouter initialEntries={[url]}>
          <CrmPeopleTab />
          <Where />
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}
const url = () => screen.getByTestId("where").textContent ?? "";
const lastRequest = () => api.listPeople.mock.calls.at(-1)![0] as { filters: Record<string, unknown>; mode?: string };
const rail = () => screen.getByRole("complementary", { name: "Views" });

beforeEach(() => {
  for (const m of Object.values(api)) m.mockReset();
  api.listPeople.mockResolvedValue({ items: [person("p1", "Ada Lovelace"), person("p2", "Grace Hopper")], next_cursor: null, total: 2 });
  api.listOptions.mockResolvedValue(OPTIONS);
  api.listViews.mockResolvedValue([]);
  api.outreachSummary.mockResolvedValue({ totals: { leads: 0, people: 0, unlinked_leads: 0 }, counts: {} });
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia;
});
afterEach(cleanup);

describe("All people: the Lead sheets | Campaigns filter", () => {
  it("is in the rail with its switch and the names with their counts, and nothing is filtered at first", async () => {
    renderAt("/crm/people");
    const tabs = await within(rail()).findByRole("tablist", { name: "Filter by" });
    expect(within(tabs).getByRole("tab", { name: "Lead sheets", selected: true })).toBeTruthy();
    expect(within(tabs).getByRole("tab", { name: "Campaigns", selected: false })).toBeTruthy();
    const list = await within(rail()).findByRole("list", { name: "Lead sheets" });
    expect(within(list).getByRole("button", { name: /Q4 founders/ }).textContent).toContain("120");
    expect(within(list).getByRole("button", { name: /Conference list/ }).textContent).toContain("48");
    await waitFor(() => expect(api.listPeople).toHaveBeenCalled());
    expect(lastRequest().filters).not.toHaveProperty("lead_sheet_ids");
    expect(lastRequest().filters).not.toHaveProperty("campaign_id");
    expect(lastRequest().mode).toBeUndefined();
  });

  it("picking a lead sheet sends lead_sheet_ids, writes ?sheet= and shows a chip; clicking it again clears all three", async () => {
    renderAt("/crm/people");
    const list = await within(rail()).findByRole("list", { name: "Lead sheets" });
    await userEvent.click(within(list).getByRole("button", { name: /Q4 founders/ }));
    await waitFor(() => expect(lastRequest().filters.lead_sheet_ids).toEqual(["s1"]));
    expect(lastRequest().mode).toBeUndefined();
    expect(url()).toBe("/crm/people?sheet=s1");
    const chipRow = await screen.findByTestId("scope-chip-row");
    expect(chipRow.textContent).toContain("Lead sheet:");
    expect(chipRow.textContent).toContain("Q4 founders");
    expect((await screen.findByText(/Showing 2 of 2 people in Q4 founders/))).toBeTruthy();
    await userEvent.click(within(list).getByRole("button", { name: /Q4 founders/ }));
    await waitFor(() => expect(lastRequest().filters).not.toHaveProperty("lead_sheet_ids"));
    expect(url()).toBe("/crm/people");
    expect(screen.queryByTestId("scope-chip-row")).toBeNull();
  });

  it("the Campaigns option lists the campaigns; picking one sends campaign_id and ?campaign=, and the chip removes it", async () => {
    renderAt("/crm/people");
    await userEvent.click(await within(rail()).findByRole("tab", { name: "Campaigns" }));
    expect(url()).toBe("/crm/people?by=campaigns");
    const list = await within(rail()).findByRole("list", { name: "Campaigns" });
    expect(within(list).getByRole("button", { name: /Founders outreach/ }).textContent).toContain("Active");
    await userEvent.click(within(list).getByRole("button", { name: /Reactivation/ }));
    await waitFor(() => expect(lastRequest().filters.campaign_id).toBe("c2"));
    expect(lastRequest().filters).not.toHaveProperty("lead_sheet_ids");
    expect(url()).toBe("/crm/people?campaign=c2");
    await userEvent.click(await screen.findByRole("button", { name: "Remove the campaign filter" }));
    await waitFor(() => expect(lastRequest().filters).not.toHaveProperty("campaign_id"));
    expect(url()).toBe("/crm/people");
  });

  it("switching the option clears the selection of the other one (single select)", async () => {
    renderAt("/crm/people?sheet=s2");
    await waitFor(() => expect(lastRequest().filters.lead_sheet_ids).toEqual(["s2"]));
    await userEvent.click(await within(rail()).findByRole("tab", { name: "Campaigns" }));
    await waitFor(() => expect(lastRequest().filters).not.toHaveProperty("lead_sheet_ids"));
    expect(url()).toBe("/crm/people?by=campaigns");
  });

  it("a deep link (?campaign=c1) loads filtered, on the Campaigns option, with the name in the chip", async () => {
    renderAt("/crm/people?campaign=c1");
    await waitFor(() => expect(lastRequest().filters.campaign_id).toBe("c1"));
    const tabs = await within(rail()).findByRole("tablist", { name: "Filter by" });
    expect(within(tabs).getByRole("tab", { name: "Campaigns", selected: true })).toBeTruthy();
    expect((await screen.findByTestId("scope-chip-row")).textContent).toContain("Founders outreach");
  });

  it("other People filters and the search are kept next to the selection", async () => {
    renderAt("/crm/people?sheet=s1");
    await userEvent.type(await screen.findByPlaceholderText(/Search name, headline/), "ada");
    await waitFor(() => expect(lastRequest().filters).toMatchObject({ q: "ada", lead_sheet_ids: ["s1"] }));
  });

  it("an empty result for a selection says so and has a way out", async () => {
    api.listPeople.mockResolvedValue({ items: [], next_cursor: null, total: 0 });
    renderAt("/crm/people?sheet=s2");
    expect(await screen.findByText(/Nobody in this lead sheet is in People yet/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect(url()).toBe("/crm/people"));
  });

  it("the narrow layout's popover has an obvious button and the same names; picking one filters and the button names it", async () => {
    renderAt("/crm/people");
    const button = await screen.findByRole("button", { name: "Filter by lead sheet or campaign" });
    expect(button.textContent).toContain("Lead sheet or campaign");
    await userEvent.click(button);
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(await within(dialog).findByRole("button", { name: /Conference list/ }));
    await waitFor(() => expect(lastRequest().filters.lead_sheet_ids).toEqual(["s2"]));
    expect(url()).toBe("/crm/people?sheet=s2");
    expect(await screen.findByRole("button", { name: "Lead sheet: Conference list" })).toBeTruthy();
  });

  it("a long list is searchable", async () => {
    api.listOptions.mockResolvedValue({ ...OPTIONS, lists: Array.from({ length: 9 }, (_, i) => ({ id: `s${i}`, name: i === 4 ? "Berlin meetup" : `Sheet ${i}`, lead_count: i, campaigns: [], state: "no_campaign", campaign: null, lead_sheet_id: `s${i}` })) });
    renderAt("/crm/people");
    await userEvent.type(await within(rail()).findByRole("textbox", { name: "Find a lead sheet" }), "berlin");
    const list = within(rail()).getByRole("list", { name: "Lead sheets" });
    expect(within(list).getAllByRole("button")).toHaveLength(1);
  });
});

describe("saved views in All people", () => {
  const view = (id: string, filters: Record<string, unknown>) => ({ id, object_type: "person", name: `View ${id}`, visibility: "workspace", owner_user_id: "u-1", filters, columns: null, sort: null, editable: true });

  it("a view with a lead sheet applies right here: no jump to Outreach, the selection is the view's", async () => {
    api.listViews.mockResolvedValue([view("v1", { lead_sheet_ids: ["s1"], has_email: true })]);
    renderAt("/crm/people");
    await userEvent.click(await within(rail()).findByRole("button", { name: "View v1" }));
    await waitFor(() => expect(lastRequest().filters).toMatchObject({ lead_sheet_ids: ["s1"], has_email: true }));
    expect(lastRequest().mode).toBeUndefined();
    expect(url()).toBe("/crm/people?sheet=s1");
  });

  it("a view with a campaign selects it on the Campaigns option", async () => {
    api.listViews.mockResolvedValue([view("v2", { campaign_id: "c2" })]);
    renderAt("/crm/people");
    await userEvent.click(await within(rail()).findByRole("button", { name: "View v2" }));
    await waitFor(() => expect(lastRequest().filters.campaign_id).toBe("c2"));
    expect(url()).toBe("/crm/people?campaign=c2");
  });

  it("picking a view without a selection clears the selection; All people clears it too", async () => {
    api.listViews.mockResolvedValue([view("v3", { has_email: true })]);
    renderAt("/crm/people?sheet=s1");
    await userEvent.click(await within(rail()).findByRole("button", { name: "View v3" }));
    await waitFor(() => expect(lastRequest().filters).not.toHaveProperty("lead_sheet_ids"));
    expect(url()).toBe("/crm/people");
  });

  it("only a view with a campaign status (which All people has no control for) still opens in the Outreach view", async () => {
    api.listViews.mockResolvedValue([view("v4", { campaign_state: "active", lead_sheet_ids: ["s1"] })]);
    renderAt("/crm/people");
    await userEvent.click(await within(rail()).findByRole("button", { name: "View v4" }));
    await waitFor(() => expect(url()).toContain("view=outreach"));
    expect(url()).toContain("sheet=s1");
    await waitFor(() => expect(lastRequest().mode).toBe("outreach"));
  });
});

describe("the Outreach view is unchanged", () => {
  it("sends mode outreach with the same scope filters and the same rail", async () => {
    renderAt("/crm/people?view=outreach&sheet=s1");
    await waitFor(() => expect(lastRequest()).toMatchObject({ mode: "outreach", filters: { lead_sheet_ids: ["s1"] } }));
    expect(url()).toBe("/crm/people?view=outreach&sheet=s1");
    expect(screen.queryByTestId("scope-chip-row")).toBeNull();
    await userEvent.click(await within(rail()).findByRole("tab", { name: "Campaigns" }));
    await userEvent.click(await within(rail()).findByRole("button", { name: /Reactivation/ }));
    await waitFor(() => expect(lastRequest()).toMatchObject({ mode: "outreach", filters: { campaign_id: "c2" } }));
    expect(url()).toBe("/crm/people?view=outreach&campaign=c2");
  });

});
