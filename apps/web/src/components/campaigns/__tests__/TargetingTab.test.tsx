// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { stubRadixDom } from "./jsdom-setup";

const api = vi.hoisted(() => ({
  search: vi.fn(),
  getFilterParams: vi.fn(),
  importLeads: vi.fn(),
  autoImport: vi.fn(),
  updateLeadSheet: vi.fn(),
}));
const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock("@/lib/api/leads-api", () => ({ leadsApi: api }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1", isLoading: false }) }));
vi.mock("sonner", () => ({ toast }));

import TargetingTab from "../TargetingTab";

const ACCOUNT = { id: "acc-1", name: "Ada Account" };
const PROFILES = [
  { id: "p1", profile_id: "p1", name: "Grace Hopper", headline: "Rear Admiral", current_company: "Navy", network_distance: "DISTANCE_2" },
  { id: "p2", profile_id: "p2", name: "Alan Turing", headline: "Mathematician" },
];

function renderTab(props: Partial<React.ComponentProps<typeof TargetingTab>> = {}) {
  const onLeadsImported = vi.fn();
  const utils = render(
    <MemoryRouter>
      <TargetingTab isLeadSheet leadSheetId="sheet-1" account={ACCOUNT} accounts={[ACCOUNT]} onLeadsImported={onLeadsImported} campaign={{ id: "sheet-1", keywords: [], selected_filters: {}, auto_import_count: 100 }} {...props} />
    </MemoryRouter>,
  );
  return { ...utils, onLeadsImported };
}

async function addKeyword(text: string) {
  const input = screen.getByPlaceholderText("Enter keyword here");
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: "Enter" });
}

beforeAll(stubRadixDom);
beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset());
  [toast, toast.success, toast.error, toast.info, toast.warning].forEach((f) => f.mockReset());
  api.updateLeadSheet.mockResolvedValue({ data: {}, error: null });
  api.search.mockResolvedValue({ data: { items: PROFILES, paging: { next_cursor: "c1" } }, error: null });
  api.importLeads.mockResolvedValue({ data: { imported: 1 }, error: null });
  api.autoImport.mockResolvedValue({ data: { message: "started" }, error: null });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("TargetingTab keywords", () => {
  it("adds a keyword with Enter and clears the box", async () => {
    renderTab();
    await addKeyword("ceo");
    expect(screen.getAllByText("ceo").length).toBeGreaterThan(0);
    expect((screen.getByPlaceholderText("Enter keyword here") as HTMLInputElement).value).toBe("");
    expect(screen.getByText("1/6 keywords added")).toBeTruthy();
  });

  it("stops at 6 keywords", async () => {
    renderTab();
    for (const k of ["a1", "b2", "c3", "d4", "e5", "f6"]) await addKeyword(k);
    expect(screen.getByText("6/6 keywords added")).toBeTruthy();
    const input = screen.getByPlaceholderText("Enter keyword here") as HTMLInputElement;
    expect(input.disabled).toBe(true);
    fireEvent.change(input, { target: { value: "g7" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.queryByText("g7")).toBeNull();
  });

  it("loads keywords saved on the sheet (a JSON string)", () => {
    renderTab({ campaign: { id: "sheet-1", keywords: JSON.stringify([{ type: "include", text: "founder" }]) as any, selected_filters: {} } });
    expect(screen.getAllByText("founder").length).toBeGreaterThan(0);
    expect(screen.getByText("1/6 keywords added")).toBeTruthy();
  });

  it("removes a keyword from its menu", async () => {
    renderTab();
    await addKeyword("ceo");
    await userEvent.click(screen.getAllByRole("button", { name: /ceo/ })[0]);
    await userEvent.click(await screen.findByRole("menuitem", { name: /Remove/ }));
    expect(screen.queryByText("ceo")).toBeNull();
    expect(screen.getByText("0/6 keywords added")).toBeTruthy();
  });
});

describe("TargetingTab search", () => {
  it("is disabled without an account", () => {
    renderTab({ account: null });
    expect((screen.getByRole("button", { name: /Search Profiles/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: /Auto Import/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("sends included keywords, excluded keywords and the workspace", async () => {
    renderTab();
    await addKeyword("ceo");
    await addKeyword("spam");
    await userEvent.click(screen.getAllByRole("button", { name: /spam/ })[0]);
    await userEvent.click(await screen.findByRole("menuitem", { name: /Must exclude/ }));
    await userEvent.click(screen.getByRole("button", { name: /Search Profiles/ }));
    await waitFor(() => expect(api.search).toHaveBeenCalledTimes(1));
    expect(api.search).toHaveBeenCalledWith({
      account_id: "acc-1",
      keywords: ["ceo"],
      excluded_keywords: ["spam"],
      selectedFilters: {},
      cursor_id: undefined,
      workspace_id: "ws-1",
    });
    expect(await screen.findByText("Grace Hopper")).toBeTruthy();
    expect(screen.getByText("Alan Turing")).toBeTruthy();
  });

  it("loads more with the cursor and appends", async () => {
    api.search.mockResolvedValueOnce({ data: { items: PROFILES, paging: { next_cursor: "c1" } }, error: null });
    api.search.mockResolvedValueOnce({ data: { items: [{ id: "p3", profile_id: "p3", name: "Ken Thompson", headline: "Unix" }], paging: {} }, error: null });
    renderTab();
    await userEvent.click(screen.getByRole("button", { name: /Search Profiles/ }));
    await screen.findByText("Grace Hopper");
    await userEvent.click(screen.getByRole("button", { name: /Load more results/i }));
    await waitFor(() => expect(api.search).toHaveBeenCalledTimes(2));
    expect(api.search.mock.calls[1][0].cursor_id).toBe("c1");
    expect(await screen.findByText("Ken Thompson")).toBeTruthy();
    expect(screen.getByText("Grace Hopper")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Load more results/i })).toBeNull();
  });

  it("shows a toast and no results when the search fails", async () => {
    api.search.mockResolvedValue({ data: null, error: { message: "boom" } });
    renderTab();
    await userEvent.click(screen.getByRole("button", { name: /Search Profiles/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Search failed", { description: "boom" }));
  });
});

describe("TargetingTab filters", () => {
  it("picks a static language and sends it in selectedFilters", async () => {
    renderTab();
    await userEvent.click(screen.getByRole("button", { name: /Profile Languages/ }));
    await userEvent.click(await screen.findByText("English"));
    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("button", { name: /Search Profiles/ }));
    await waitFor(() => expect(api.search).toHaveBeenCalled());
    expect(api.search.mock.calls[0][0].selectedFilters).toEqual({ profile_languages: [{ id: "en", name: "English", urn: "urn:li:fs_language:en" }] });
  });

  it("looks options up after typing and keeps the chosen one", async () => {
    api.getFilterParams.mockResolvedValue({ data: { parameters: { items: [{ id: "101", title: "London" }] } }, error: null });
    renderTab();
    await userEvent.click(screen.getByRole("button", { name: /Locations/ }));
    fireEvent.change(await screen.findByPlaceholderText("Search locations..."), { target: { value: "Lond" } });
    await waitFor(() => expect(api.getFilterParams).toHaveBeenCalledWith({ account_id: "acc-1", type: "LOCATION", keywords: "Lond", workspace_id: "ws-1" }), { timeout: 2000 });
    await userEvent.click(await screen.findByText("London"));
    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("button", { name: /Search Profiles/ }));
    await waitFor(() => expect(api.search).toHaveBeenCalled());
    expect(api.search.mock.calls[0][0].selectedFilters).toEqual({ locations: [{ id: "101", name: "London", urn: "101" }] });
  });
});

describe("TargetingTab import", () => {
  it("imports exactly the ticked rows", async () => {
    const { onLeadsImported } = renderTab();
    await userEvent.click(screen.getByRole("button", { name: /Search Profiles/ }));
    await userEvent.click(await screen.findByText("Grace Hopper"));
    await userEvent.click(screen.getByRole("button", { name: /Import Selected \(1\)/ }));
    await waitFor(() => expect(api.importLeads).toHaveBeenCalledTimes(1));
    expect(api.importLeads).toHaveBeenCalledWith({ profiles: [PROFILES[0]], lead_sheet_id: "sheet-1" });
    expect(toast.success).toHaveBeenCalledWith("1 leads imported");
    expect(onLeadsImported).toHaveBeenCalledWith(1);
    await waitFor(() => expect(screen.queryByText("Grace Hopper")).toBeNull());
  });

  it("has Import Selected off until something is ticked, and select all ticks every row", async () => {
    renderTab();
    await userEvent.click(screen.getByRole("button", { name: /Search Profiles/ }));
    await screen.findByText("Grace Hopper");
    // Nothing ticked: the import button is either absent or disabled, never usable.
    const idle = screen.queryByRole("button", { name: /Import Selected/ }) as HTMLButtonElement | null;
    expect(!idle || idle.disabled).toBe(true);
    await userEvent.click(screen.getByText(/^select all$/i));
    await userEvent.click(screen.getByRole("button", { name: /Import Selected \(2\)/ }));
    await waitFor(() => expect(api.importLeads).toHaveBeenCalled());
    expect(api.importLeads.mock.calls[0][0].profiles).toHaveLength(2);
  });

  it("auto import sends the same search the preview used and the count, capped at 800", async () => {
    const { onLeadsImported } = renderTab();
    await addKeyword("ceo");
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "5000" } });
    expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe("800");
    await userEvent.click(screen.getByRole("button", { name: /Auto Import/ }));
    await waitFor(() => expect(api.autoImport).toHaveBeenCalledTimes(1));
    expect(api.autoImport).toHaveBeenCalledWith({
      target_count: 800,
      search_params: { account_id: "acc-1", keywords: ["ceo"], excluded_keywords: [], selectedFilters: {} },
      lead_sheet_id: "sheet-1",
    });
    expect(toast.success).toHaveBeenCalledWith("Auto-import started", { description: "started" });
    expect(onLeadsImported).toHaveBeenCalledWith(0);
  });

  it("starts the count from the sheet's auto_import_count", () => {
    renderTab({ campaign: { id: "sheet-1", keywords: [], selected_filters: {}, auto_import_count: 250 } });
    expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe("250");
  });

  it("says how many searches an auto import will run", async () => {
    renderTab();
    await addKeyword("ceo");
    expect(screen.queryByText(/Will run/)).toBeNull();
    await addKeyword("cto");
    expect(screen.getByText(/Will run 2 searches/)).toBeTruthy();
  });

  it("reports an auto import failure", async () => {
    api.autoImport.mockResolvedValue({ data: null, error: { message: "quota" } });
    renderTab();
    await userEvent.click(screen.getByRole("button", { name: /Auto Import/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Auto-import failed", { description: "quota" }));
  });
});

describe("TargetingTab auto-save", () => {
  it("saves keywords and filters to the sheet 1500 ms after the last change", async () => {
    vi.useFakeTimers();
    renderTab();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      fireEvent.change(screen.getByPlaceholderText("Enter keyword here"), { target: { value: "ceo" } });
      fireEvent.keyDown(screen.getByPlaceholderText("Enter keyword here"), { key: "Enter" });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1400);
    });
    expect(api.updateLeadSheet).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(api.updateLeadSheet).toHaveBeenCalledTimes(1);
    expect(api.updateLeadSheet).toHaveBeenCalledWith("sheet-1", {
      keywords: JSON.stringify([{ type: "include", text: "ceo" }]),
      selected_filters: "{}",
      workspace_id: "ws-1",
    });
  });
});
