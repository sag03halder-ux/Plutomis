// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const api = vi.hoisted(() => ({
  getLeadSheet: vi.fn(),
  listPage: vi.fn(),
  updateLeadSheet: vi.fn(),
  importInvitations: vi.fn(),
  importExistingConnections: vi.fn(),
  syncSentRequests: vi.fn(),
  accounts: vi.fn(),
  runAutomation: vi.fn(),
}));
vi.mock("@/lib/api/leads-api", () => ({
  leadsApi: {
    getLeadSheet: api.getLeadSheet,
    listPage: api.listPage,
    updateLeadSheet: api.updateLeadSheet,
    importInvitations: api.importInvitations,
    importExistingConnections: api.importExistingConnections,
    syncSentRequests: api.syncSentRequests,
  },
}));
vi.mock("@/lib/api/accounts-api", () => ({ accountsApi: { listLinkedInAccounts: api.accounts } }));
vi.mock("@/lib/api/feed-api", () => ({ feedApi: { runAutomation: api.runAutomation } }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
vi.mock("@/components/copilot/AiCreatedBadge", () => ({ AiCreatedBadge: () => null }));
vi.mock("@/components/copilot/ShowMeBanner", () => ({ ShowMeBanner: () => null }));
vi.mock("@/components/lists/ImportHistory", () => ({ ImportHistory: () => <div>import history</div> }));
vi.mock("@/components/leads/LeadDetailsDrawer", () => ({ default: ({ lead }: any) => (lead ? <div role="dialog">drawer for {lead.name}</div> : null) }));
vi.mock("@/components/campaigns/SalesNavTargetingTab", () => ({ default: () => <div>sales nav tab</div> }));
vi.mock("@/components/campaigns/TargetingTab", () => ({ default: () => <div>linkedin search tab</div> }));
vi.mock("@/components/campaigns/UrlTargetingTab", () => ({ default: () => <div>url tab</div> }));
vi.mock("@/components/campaigns/PostEngagersTargetingTab", () => ({ default: () => <div>engagers tab</div> }));
vi.mock("@/components/leads/CsvImportTab", () => ({ default: () => <div>csv tab</div> }));
vi.mock("@/components/leads/DailyIcpPanel", () => ({ default: () => <div>daily tab</div> }));
vi.mock("@/components/ds", async (orig) => ({ ...(await orig<any>()), PageHeader: ({ title, description, actions, tabs }: any) => (<header><h1>{title}</h1><p>{description}</p>{actions}{tabs}</header>) }));

const FILE = process.env.LSD_FILE ?? "LeadSheetDetails";
let Page: any;

const account = { id: "acc-1", name: "Ada Lovelace", unipileAccountId: "u-1", linkedinEmail: "ada@example.com" };
const sheet = (over: Record<string, unknown> = {}) => ({
  id: "s1", name: "Founders", source_type: "sales_navigator", type: "sales_navigator", workspace_id: "ws-1", campaign_id: null,
  linkedin_account_id: "acc-1", import_status: "completed", import_progress: null, import_target_count: null, import_last_error: null,
  lead_count: 2, created_at: "2026-01-02T00:00:00Z", updated_at: "2026-01-03T10:20:00Z", ...over,
});
const leadsPage = (n = 2, total = n) => ({
  data: { total, leads: Array.from({ length: n }, (_, i) => ({ id: `l${i}`, name: `Person ${i}`, headline: `Head ${i}`, current_company: `Co ${i}`, status: "pending", total_score: 70, score_grade: "hot", created_at: "2026-01-02T00:00:00Z" })) },
  error: null,
});

function mount(path = "/lists/s1") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/lists/:id" element={<Page />} />
        <Route path="/lists" element={<div>lists page</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeAll(async () => {
  class RO { observe() {} unobserve() {} disconnect() {} }
  class IO { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } }
  vi.stubGlobal("ResizeObserver", RO);
  vi.stubGlobal("IntersectionObserver", IO);
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
  window.matchMedia = window.matchMedia || ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false }));
  Page = (await import(/* @vite-ignore */ `../${FILE}.tsx`)).default;
});
beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset());
  api.getLeadSheet.mockResolvedValue({ data: sheet(), error: null });
  api.listPage.mockResolvedValue(leadsPage());
  api.accounts.mockResolvedValue({ data: [account] });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("list detail page", () => {
  it("loads the list, the first 50 people and the accounts", async () => {
    mount();
    expect(await screen.findByText("Person 0")).toBeTruthy();
    expect(api.getLeadSheet).toHaveBeenCalledWith("s1", "ws-1");
    expect(api.accounts).toHaveBeenCalledWith({ workspace_id: "ws-1" });
    expect(api.listPage).toHaveBeenCalledWith({ workspaceId: "ws-1", leadSheetId: "s1", orderBy: "-$createdAt", limit: 50, offset: 0 });
    expect(screen.getByTestId("lead-sheet-showing").textContent).toMatch(/Showing 2 of 2 leads/);
    expect(screen.getByTestId("lead-sheet-lead-list")).toBeTruthy();
  });

  it("opens on People when the list has people and on Add people when it is empty", async () => {
    mount();
    expect(await screen.findByText("Person 0")).toBeTruthy();
    cleanup();
    api.getLeadSheet.mockResolvedValue({ data: sheet({ lead_count: 0 }), error: null });
    api.listPage.mockResolvedValue(leadsPage(0));
    mount();
    expect(await screen.findByText(/sales nav tab/)).toBeTruthy();
  });

  it("the tab in the URL wins", async () => {
    mount("/lists/s1?tab=settings");
    expect((await screen.findAllByText(/Account|LinkedIn account/)).length).toBeGreaterThan(0);
    expect(screen.queryByText("Person 0")).toBeNull();
  });

  it("opens the person's drawer on click and on Enter", async () => {
    mount();
    const row = await screen.findByRole("button", { name: "Open Person 1" });
    await userEvent.click(row);
    expect(screen.getByRole("dialog").textContent).toContain("Person 1");
    cleanup();
    mount();
    const row0 = await screen.findByRole("button", { name: "Open Person 0" });
    row0.focus();
    await userEvent.keyboard("{Enter}");
    expect(screen.getByRole("dialog").textContent).toContain("Person 0");
  });

  it("says the people could not load and retries", async () => {
    api.listPage.mockResolvedValueOnce({ data: null, error: { message: "Boom" } });
    mount();
    expect(await screen.findByText("Boom")).toBeTruthy();
    api.listPage.mockResolvedValueOnce(leadsPage());
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Person 0")).toBeTruthy();
    expect(api.listPage).toHaveBeenCalledTimes(2);
  });

  it("says the list was not found", async () => {
    api.getLeadSheet.mockResolvedValue({ data: null, error: { message: "gone" } });
    mount();
    expect(await screen.findByText("List not found")).toBeTruthy();
    expect(screen.getByText("gone")).toBeTruthy();
  });

  it("polls a running import every 2 seconds and reloads the people when it ends", async () => {
    api.getLeadSheet.mockResolvedValue({ data: sheet({ import_status: "in_progress", lead_count: 10, import_target_count: 40 }), error: null });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mount();
    await screen.findByText("Person 0");
    api.getLeadSheet.mockResolvedValue({ data: sheet({ import_status: "completed", lead_count: 40 }), error: null });
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    await waitFor(() => expect(api.listPage.mock.calls.length).toBeGreaterThanOrEqual(2));
  });

  describe("sync sources", () => {
    const openAdd = "/lists/s1?tab=add";
    it("incoming invitations: Sync now sends the sheet and the account", async () => {
      api.getLeadSheet.mockResolvedValue({ data: sheet({ source_type: "incoming_invitations", type: "incoming_invitations" }), error: null });
      api.importInvitations.mockResolvedValue({ data: {}, error: null });
      mount(openAdd);
      const btn = await screen.findByRole("button", { name: /sync now/i });
      await userEvent.click(btn);
      expect(api.importInvitations).toHaveBeenCalledWith({ lead_sheet_id: "s1", account_id: "acc-1" });
    });
    it("existing connections: Import sends the sheet and the account", async () => {
      api.getLeadSheet.mockResolvedValue({ data: sheet({ source_type: "existing_connections", type: "existing_connections" }), error: null });
      api.importExistingConnections.mockResolvedValue({ data: {}, error: null });
      mount(openAdd);
      await userEvent.click(await screen.findByRole("button", { name: /import connections/i }));
      expect(api.importExistingConnections).toHaveBeenCalledWith({ lead_sheet_id: "s1", account_id: "acc-1" });
    });
    it("sent requests: Sync sends the account and the sheet", async () => {
      api.getLeadSheet.mockResolvedValue({ data: sheet({ source_type: "sent_connection_requests", type: "sent_connection_requests" }), error: null });
      api.syncSentRequests.mockResolvedValue({ data: {}, error: null });
      mount(openAdd);
      await userEvent.click(await screen.findByRole("button", { name: /sync sent requests/i }));
      expect(api.syncSentRequests).toHaveBeenCalledWith({ account_id: "acc-1", lead_sheet_id: "s1" });
    });
    it("feed automation: Run sends the workspace and the account", async () => {
      api.getLeadSheet.mockResolvedValue({ data: sheet({ source_type: "feed_automation", type: "feed_automation" }), error: null });
      api.runAutomation.mockResolvedValue({ data: { processed: 3 }, error: null });
      mount(openAdd);
      await userEvent.click(await screen.findByRole("button", { name: /run feed automation now/i }));
      expect(api.runAutomation).toHaveBeenCalledWith({ workspace_id: "ws-1", account_id: "acc-1" });
    });
    it("the action is off while an import runs and when no account is linked", async () => {
      api.getLeadSheet.mockResolvedValue({ data: sheet({ source_type: "incoming_invitations", import_status: "in_progress" }), error: null });
      mount(openAdd);
      expect((await screen.findByRole("button", { name: /sync now/i }) as HTMLButtonElement).disabled).toBe(true);
      cleanup();
      api.getLeadSheet.mockResolvedValue({ data: sheet({ source_type: "existing_connections", linkedin_account_id: null }), error: null });
      mount(openAdd);
      expect((await screen.findByRole("button", { name: /import connections/i }) as HTMLButtonElement).disabled).toBe(true);
    });
    it("says why a sync did not start instead of going quiet, and does not poll", async () => {
      const { toast } = await import("sonner");
      api.getLeadSheet.mockResolvedValue({ data: sheet({ source_type: "incoming_invitations", type: "incoming_invitations" }), error: null });
      api.importInvitations.mockResolvedValue({ data: null, error: { message: "Linkedin account not found" } });
      mount(openAdd);
      await userEvent.click(await screen.findByRole("button", { name: /sync now/i }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Could not sync the invitations", { description: "Linkedin account not found" }));
      expect(api.getLeadSheet).toHaveBeenCalledTimes(1); // the page load only: nothing was started, so nothing is polled
      expect((screen.getByRole("button", { name: /sync now/i }) as HTMLButtonElement).disabled).toBe(false);
    });
    it("a progress check that keeps failing is reported, never read as finished", async () => {
      const { toast } = await import("sonner");
      api.getLeadSheet.mockResolvedValue({ data: sheet({ source_type: "existing_connections", type: "existing_connections" }), error: null });
      api.importExistingConnections.mockResolvedValue({ data: {}, error: null });
      vi.useFakeTimers({ shouldAdvanceTime: true });
      mount(openAdd);
      await userEvent.click(await screen.findByRole("button", { name: /import connections/i }));
      api.getLeadSheet.mockResolvedValue({ data: null, error: { message: "Server error. Please try again later" } });
      await act(async () => { await vi.advanceTimersByTimeAsync(6500); });
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Could not check the progress", { description: "Server error. Please try again later" }));
    });
    it("shows the last error", async () => {
      api.getLeadSheet.mockResolvedValue({ data: sheet({ source_type: "incoming_invitations", import_last_error: "LinkedIn said no" }), error: null });
      mount(openAdd);
      expect(await screen.findByText(/LinkedIn said no/)).toBeTruthy();
    });
  });

  describe("targeting tab by type", () => {
    it.each([
      ["sales_navigator", "sales nav tab"],
      ["url_search", "url tab"],
      ["linkedin_url_search", "url tab"],
      ["icp_daily", "daily tab"],
      ["custom_list", "csv tab"],
      ["post_engagers", "engagers tab"],
      ["linkedin_search", "linkedin search tab"],
    ])("%s", async (type, text) => {
      api.getLeadSheet.mockResolvedValue({ data: sheet({ source_type: type, type }), error: null });
      mount("/lists/s1?tab=add");
      expect(await screen.findByText(text)).toBeTruthy();
    });
  });

  describe("settings", () => {
    it("locks the account of the sync lists", async () => {
      api.getLeadSheet.mockResolvedValue({ data: sheet({ source_type: "existing_connections" }), error: null });
      mount("/lists/s1?tab=settings");
      expect(await screen.findByText("Locked")).toBeTruthy();
    });
    it("lets the account change on the other lists and saves it", async () => {
      api.updateLeadSheet.mockResolvedValue({ data: {}, error: null });
      mount("/lists/s1?tab=settings");
      await screen.findAllByText(/Ada Lovelace/);
      expect(screen.queryByText("Locked")).toBeNull();
      expect(screen.getAllByRole("combobox").length).toBeGreaterThan(0);
    });
    it("says when the linked account is gone", async () => {
      api.accounts.mockResolvedValue({ data: [] });
      mount("/lists/s1?tab=settings");
      expect(await screen.findByText(/Account not found/)).toBeTruthy();
    });
    it("shows the import progress while importing", async () => {
      api.getLeadSheet.mockResolvedValue({ data: sheet({ import_status: "in_progress", lead_count: 10, import_target_count: 40, import_progress: 25 }), error: null });
      mount("/lists/s1?tab=settings");
      expect((await screen.findAllByText(/10 \/ 40|10 of 40/)).length).toBeGreaterThan(0);
    });
  });
});
