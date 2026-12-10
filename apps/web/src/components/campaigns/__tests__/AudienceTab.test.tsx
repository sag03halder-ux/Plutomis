// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { installBrowserStubs } from "./jsdom-stubs";

const api = vi.hoisted(() => ({ bulkAction: vi.fn() }));
const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock("@/lib/api/leads-api", () => ({ leadsApi: api }));
vi.mock("sonner", () => ({ toast }));

import AudienceTab from "../AudienceTab";

beforeAll(installBrowserStubs);
beforeEach(() => {
  api.bulkAction.mockReset();
  api.bulkAction.mockResolvedValue({ data: { affected_count: 1 }, error: null });
  Object.values(toast).forEach((f) => typeof f === "function" && (f as any).mockClear?.());
});
afterEach(cleanup);

const lead = (id: string, name: string, over: Record<string, unknown> = {}) => ({ id, name, headline: `${name} headline`, status: "pending", total_score: 72, score_grade: "hot", ...over });
const LEADS = [lead("1", "Ada Lovelace"), lead("2", "Grace Hopper", { status: "replied", total_score: undefined, score_grade: undefined }), lead("3", "Alan Turing", { status: "connection_sent" })];

function setup(props: Record<string, unknown> = {}) {
  const handlers = {
    onStatusFilterChange: vi.fn(),
    onSearchChange: vi.fn(),
    onLoadMore: vi.fn(),
    onRetry: vi.fn(),
    onOpenLead: vi.fn(),
    onLeadsChanged: vi.fn(),
    setLeadsSortBy: vi.fn(),
  };
  const utils = render(
    <AudienceTab leads={LEADS as any} totalLeads={3} statusCounts={{ pending: 1, replied: 1, connection_sent: 1 }} leadSheetId="sheet-1" leadSheetName="My list" {...handlers} {...(props as any)} />,
  );
  return { ...utils, ...handlers };
}

describe("AudienceTab list", () => {
  it("counts the audience from the status counts and shows every row with its status and score", () => {
    setup();
    expect(screen.getByText("Audience (3)")).toBeTruthy();
    expect(screen.getByText("Ada Lovelace")).toBeTruthy();
    const list = within(screen.getByTestId("audience-lead-list"));
    expect(list.getByText("Replied")).toBeTruthy();
    expect(list.getByText("Request sent")).toBeTruthy();
    expect(list.getAllByText("72")).toHaveLength(2);
    expect(list.getByText("n/a")).toBeTruthy();
    expect(screen.getByTestId("audience-showing").textContent).toContain("Showing 3 of 3 leads");
  });

  it("says how many of the audience a filter shows", () => {
    setup({ statusFilter: "replied", totalLeads: 1, leads: [LEADS[1]] });
    expect(screen.getByText("Audience (1 of 3)")).toBeTruthy();
  });

  it("opens a lead from its row and from the keyboard, but not when its checkbox is ticked", async () => {
    const { onOpenLead } = setup();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select Ada Lovelace" }));
    expect(onOpenLead).not.toHaveBeenCalled();
    await userEvent.click(screen.getByText("Grace Hopper"));
    expect(onOpenLead).toHaveBeenCalledWith(expect.objectContaining({ id: "2" }));
    screen.getByRole("button", { name: "Open Alan Turing" }).focus();
    await userEvent.keyboard("{Enter}");
    expect(onOpenLead).toHaveBeenLastCalledWith(expect.objectContaining({ id: "3" }));
  });

  it("offers Load more and calls onLoadMore", async () => {
    const { onLoadMore } = setup({ hasMore: true, totalLeads: 10 });
    expect(screen.getByTestId("audience-showing").textContent).toContain("scroll for more");
    await userEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(onLoadMore).toHaveBeenCalledOnce();
  });

  it("has a labelled sort control", () => {
    setup();
    expect(screen.getByRole("combobox", { name: "Sort leads" })).toBeTruthy();
  });
});

describe("AudienceTab search and filters", () => {
  it("asks the server for a search only once typing pauses", async () => {
    const { onSearchChange } = setup();
    await userEvent.type(screen.getByRole("textbox", { name: "Search leads" }), "ada");
    expect(onSearchChange).not.toHaveBeenCalled();
    await waitFor(() => expect(onSearchChange).toHaveBeenCalledWith("ada"), { timeout: 1500 });
    expect(onSearchChange).toHaveBeenCalledTimes(1);
  });

  it("clears the search with its X", async () => {
    const { onSearchChange } = setup({ search: "ada" });
    await userEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(onSearchChange).toHaveBeenCalledWith("");
  });

  it("filters by status, toggles it off again, and All resets", async () => {
    const { onStatusFilterChange, rerender } = setup();
    const group = screen.getByRole("group", { name: "Filter by status" });
    await userEvent.click(within(group).getByRole("button", { name: /Replied/ }));
    expect(onStatusFilterChange).toHaveBeenLastCalledWith("replied");
    await userEvent.click(within(group).getByRole("button", { name: /^All/ }));
    expect(onStatusFilterChange).toHaveBeenLastCalledWith("all");
    rerender(<AudienceTab leads={LEADS as any} totalLeads={1} statusFilter="replied" statusCounts={{ replied: 1 }} onStatusFilterChange={onStatusFilterChange} />);
    await userEvent.click(within(screen.getByRole("group", { name: "Filter by status" })).getByRole("button", { name: /Replied/ }));
    expect(onStatusFilterChange).toHaveBeenLastCalledWith("all");
  });

  it("orders status chips from the most advanced status down and hides empty ones", () => {
    setup({ statusCounts: { pending: 4, replied: 2, completed: 1, failed: 0 } });
    const names = within(screen.getByRole("group", { name: "Filter by status" })).getAllByRole("button").map((b) => b.textContent);
    expect(names.map((n) => n!.replace(/\d+$/, "").trim())).toEqual(["All", "Completed", "Replied", "Pending"]);
  });
});

describe("AudienceTab selection and bulk actions", () => {
  const openActions = async () => userEvent.click(screen.getByRole("button", { name: /^Actions/ }));

  it("counts ticked leads in the Actions button", async () => {
    setup();
    expect(screen.getByRole("button", { name: "Actions" })).toBeTruthy();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select Ada Lovelace" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Select Alan Turing" }));
    expect(screen.getByRole("button", { name: /Actions \(2\)/ })).toBeTruthy();
  });

  it("selects all loaded, then offers every matching lead when more exist on the server", async () => {
    setup({ totalLeads: 217 });
    await userEvent.click(screen.getByRole("checkbox", { name: "Select all loaded" }));
    const banner = screen.getByTestId("select-all-banner");
    expect(banner.textContent).toContain("All 3 loaded leads are selected.");
    await userEvent.click(within(banner).getByRole("button", { name: "Select all 217 leads in this audience" }));
    expect(screen.getByTestId("select-all-banner").textContent).toContain("All 217 leads in this audience are selected.");
    expect(screen.getByRole("button", { name: /Actions \(217\)/ })).toBeTruthy();
  });

  it("ignores the ticked leads with their ids", async () => {
    const { onLeadsChanged } = setup();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select Ada Lovelace" }));
    await openActions();
    await userEvent.click(await screen.findByRole("menuitem", { name: /Ignore selected \(1\)/ }));
    await waitFor(() => expect(api.bulkAction).toHaveBeenCalledWith({ lead_sheet_id: "sheet-1", action: "ignore", lead_ids: ["1"] }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("1 lead ignored", { description: "The campaign will skip them until you stop ignoring them." }));
    expect(onLeadsChanged).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Actions" })).toBeTruthy();
  });

  it("stops ignoring with the same payload shape", async () => {
    setup();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select Grace Hopper" }));
    await openActions();
    await userEvent.click(await screen.findByRole("menuitem", { name: /Stop ignoring selected/ }));
    await waitFor(() => expect(api.bulkAction).toHaveBeenCalledWith({ lead_sheet_id: "sheet-1", action: "unignore", lead_ids: ["2"] }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("1 lead back in the campaign"));
  });

  it("sends the filter, not ids, when every matching lead is selected", async () => {
    setup({ totalLeads: 40, statusFilter: "replied", search: "ada" });
    await userEvent.click(screen.getByRole("checkbox", { name: "Select all loaded" }));
    await userEvent.click(screen.getByRole("button", { name: /Select all 40 leads matching this filter/ }));
    await openActions();
    await userEvent.click(await screen.findByRole("menuitem", { name: /Ignore selected \(40\)/ }));
    await waitFor(() => expect(api.bulkAction).toHaveBeenCalledWith({ lead_sheet_id: "sheet-1", action: "ignore", all_matching: { status: "replied", q: "ada" } }));
  });

  it("asks before deleting and deletes only on the confirm", async () => {
    const { onLeadsChanged } = setup();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select Ada Lovelace" }));
    await openActions();
    await userEvent.click(await screen.findByRole("menuitem", { name: /Delete selected \(1\)/ }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Delete 1 lead?")).toBeTruthy();
    expect(dialog.textContent).toContain('"My list"');
    expect(dialog.textContent).toContain("This can't be undone.");
    expect(api.bulkAction).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(api.bulkAction).toHaveBeenCalledWith({ lead_sheet_id: "sheet-1", action: "delete", lead_ids: ["1"] }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("1 lead deleted"));
    expect(onLeadsChanged).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("cancelling the delete changes nothing", async () => {
    setup();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select Ada Lovelace" }));
    await openActions();
    await userEvent.click(await screen.findByRole("menuitem", { name: /Delete selected/ }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    expect(api.bulkAction).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /Actions \(1\)/ })).toBeTruthy();
  });

  it("keeps the selection and says so when an action fails", async () => {
    api.bulkAction.mockResolvedValue({ data: null, error: { message: "nope" } });
    const { onLeadsChanged } = setup();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select Ada Lovelace" }));
    await openActions();
    await userEvent.click(await screen.findByRole("menuitem", { name: /Ignore selected/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Action failed", { description: "nope" }));
    expect(onLeadsChanged).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /Actions \(1\)/ })).toBeTruthy();
  });

  it("does nothing without a lead sheet to act on", async () => {
    setup({ leadSheetId: undefined });
    await userEvent.click(screen.getByRole("checkbox", { name: "Select Ada Lovelace" }));
    await openActions();
    expect((await screen.findByRole("menuitem", { name: /Delete selected/ })).getAttribute("aria-disabled")).toBe("true");
  });

  it("drops the selection when the filter changes", async () => {
    const { rerender, onStatusFilterChange } = setup();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select Ada Lovelace" }));
    rerender(<AudienceTab leads={LEADS as any} totalLeads={3} statusFilter="pending" statusCounts={{ pending: 1 }} onStatusFilterChange={onStatusFilterChange} />);
    expect(screen.getByRole("button", { name: "Actions" })).toBeTruthy();
  });
});

describe("AudienceTab states", () => {
  it("says there are no leads yet", () => {
    setup({ leads: [], totalLeads: 0, statusCounts: {} });
    expect(screen.getByText("No leads imported yet")).toBeTruthy();
  });
  it("says nothing matches, and Clear filters resets search and status", async () => {
    const { onSearchChange, onStatusFilterChange } = setup({ leads: [], totalLeads: 0, statusFilter: "replied", statusCounts: { pending: 2 } });
    expect(screen.getByText("No leads match")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(onSearchChange).toHaveBeenCalledWith("");
    expect(onStatusFilterChange).toHaveBeenCalledWith("all");
  });
  it("shows loading", () => {
    setup({ leads: [], totalLeads: 0, isLoading: true, statusCounts: {} });
    expect(screen.getByText(/Loading leads/)).toBeTruthy();
  });
  it("shows an error with Retry and does not call an empty list empty", async () => {
    const { onRetry } = setup({ leads: [], totalLeads: 0, error: "Could not load leads", statusCounts: {} });
    expect(screen.getByText("Could not load leads")).toBeTruthy();
    expect(screen.queryByText("No leads imported yet")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
  it("keeps the rows on screen when a later page fails", () => {
    setup({ error: "Could not load more" });
    expect(screen.getByText("Could not load more")).toBeTruthy();
    expect(screen.getByText("Ada Lovelace")).toBeTruthy();
  });
});
