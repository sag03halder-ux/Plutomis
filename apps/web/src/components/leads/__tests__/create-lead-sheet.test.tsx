// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { installDomStubs } from "./setup";

const h = vi.hoisted(() => ({
  listLinkedInAccounts: vi.fn(),
  createLeadSheet: vi.fn(),
  dailyLeadsStatus: vi.fn(),
  suggestIcp: vi.fn(),
  suggestJobRoles: vi.fn(),
  navigate: vi.fn(),
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }),
}));
// the Funding suite answer (suite access): on unless a test turns it off
const fundingSuite = vi.hoisted(() => ({ enabled: true }));
vi.mock("@/hooks/useFundingSuite", () => ({ useFundingSuite: () => ({ enabled: fundingSuite.enabled, loading: false }) }));
vi.mock("@/lib/api/accounts-api", () => ({ accountsApi: { listLinkedInAccounts: h.listLinkedInAccounts } }));
vi.mock("@/lib/api/leads-api", () => ({ leadsApi: { createLeadSheet: h.createLeadSheet, dailyLeadsStatus: h.dailyLeadsStatus, suggestIcp: h.suggestIcp, suggestJobRoles: h.suggestJobRoles } }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1", isLoading: false }) }));
vi.mock("sonner", () => ({ toast: h.toast }));
vi.mock("react-router-dom", async (orig) => ({ ...(await orig<typeof import("react-router-dom")>()), useNavigate: () => h.navigate }));

import CreateLeadSheetModal from "../CreateLeadSheetModal";

installDomStubs();
afterEach(cleanup);

const acc = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ id, account_name: name, status: "active", workspace_id: "ws-1", is_premium: false, ...extra });

beforeEach(() => {
  vi.clearAllMocks();
  h.listLinkedInAccounts.mockResolvedValue({ data: [acc("a1", "Ada Account")], error: null });
  h.dailyLeadsStatus.mockResolvedValue({ data: { enabled: false }, error: null });
  h.createLeadSheet.mockResolvedValue({ data: { id: "sheet-9" }, error: null });
  h.suggestJobRoles.mockResolvedValue({ data: [], error: null });
  fundingSuite.enabled = true;
});

async function openAtStep2(opts: { onOpenChange?: (o: boolean) => void } = {}) {
  const onOpenChange = opts.onOpenChange ?? vi.fn();
  render(
    <MemoryRouter>
      <CreateLeadSheetModal open onOpenChange={onOpenChange} />
    </MemoryRouter>,
  );
  const name = await screen.findByLabelText(/name/i);
  await userEvent.type(name, "  Founders Q1  ");
  const next = screen.getByRole("button", { name: "Next" });
  await waitFor(() => expect((next as HTMLButtonElement).disabled).toBe(false));
  await userEvent.click(next);
  return { onOpenChange };
}

describe("CreateLeadSheetModal", () => {
  it("cannot move on without a name and an account", async () => {
    h.listLinkedInAccounts.mockResolvedValue({ data: [acc("a1", "Ada"), acc("a2", "Grace")], error: null });
    render(<MemoryRouter><CreateLeadSheetModal open onOpenChange={() => {}} /></MemoryRouter>);
    const next = await screen.findByRole("button", { name: "Next" });
    expect((next as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(screen.getByLabelText(/name/i), "My sheet");
    expect((next as HTMLButtonElement).disabled).toBe(true); // two accounts: none is picked for you
  });

  it("picks the only account for you and caps the name at 50 characters", async () => {
    render(<MemoryRouter><CreateLeadSheetModal open onOpenChange={() => {}} /></MemoryRouter>);
    const name = (await screen.findByLabelText(/name/i)) as HTMLInputElement;
    await userEvent.click(name);
    await userEvent.paste("x".repeat(80));
    expect(name.value).toHaveLength(50);
    expect(screen.getByText("50/50")).toBeTruthy();
    await waitFor(() => expect((screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(false));
  });

  it("only offers active accounts of this workspace", async () => {
    h.listLinkedInAccounts.mockResolvedValue({
      data: [acc("a1", "Active One"), acc("a2", "Paused One", { status: "paused" }), acc("a3", "Other Workspace", { workspace_id: "ws-2" })],
      error: null,
    });
    render(<MemoryRouter><CreateLeadSheetModal open onOpenChange={() => {}} /></MemoryRouter>);
    await screen.findByLabelText(/name/i);
    await waitFor(() => expect(h.listLinkedInAccounts).toHaveBeenCalledWith({ workspace_id: "ws-1" }));
    // one eligible account is chosen automatically, so the Next button becomes enabled once a name exists
    await userEvent.type(screen.getByLabelText(/name/i), "S");
    await waitFor(() => expect((screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(false));
  });

  it("creates a LinkedIn search sheet with the same payload and goes to it", async () => {
    const { onOpenChange } = await openAtStep2();
    await userEvent.click(await screen.findByText("LinkedIn search"));
    await userEvent.click(screen.getByRole("button", { name: "Create lead sheet" }));
    await waitFor(() => expect(h.createLeadSheet).toHaveBeenCalledTimes(1));
    expect(h.createLeadSheet).toHaveBeenCalledWith({
      name: "Founders Q1",
      linkedin_account_id: "a1",
      linkedin_account_ids: ["a1"],
      source_type: "linkedin_search",
      type: "linkedin_search",
      source_post_id: null,
      lead_count: 0,
      import_status: "idle",
      workspace_id: "ws-1",
    });
    expect(h.toast.success).toHaveBeenCalledWith("Lead sheet created");
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(h.navigate).toHaveBeenCalledWith("/lists/sheet-9");
  });

  it.each([
    ["Post engagers", "post_engagers"],
    ["Feed Automation", "feed_automation"],
    ["LinkedIn URL search", "linkedin_url_search"],
    ["Custom list", "custom_list"],
    ["Incoming Invitations", "incoming_invitations"],
    ["Sent Connection Requests", "sent_connection_requests"],
    ["Existing Connections", "existing_connections"],
  ])("sends source_type for %s", async (title, id) => {
    await openAtStep2();
    await userEvent.click(await screen.findByText(title));
    await userEvent.click(screen.getByRole("button", { name: "Create lead sheet" }));
    await waitFor(() => expect(h.createLeadSheet).toHaveBeenCalled());
    const payload = h.createLeadSheet.mock.calls[0][0];
    expect(payload.source_type).toBe(id);
    expect(payload.type).toBe(id);
    expect(payload.icp_config).toBeUndefined();
  });

  it("needs a type before it can create", async () => {
    await openAtStep2();
    await screen.findByText("LinkedIn search");
    expect((screen.getByRole("button", { name: "Create lead sheet" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("blocks Sales Navigator for a non-premium account", async () => {
    await openAtStep2();
    expect(await screen.findByText("Premium Required")).toBeTruthy();
    await userEvent.click(screen.getByText("Sales Navigator"));
    expect((screen.getByRole("button", { name: "Create lead sheet" }) as HTMLButtonElement).disabled).toBe(true);
    expect(h.createLeadSheet).not.toHaveBeenCalled();
  });

  it("allows Sales Navigator for a premium account", async () => {
    h.listLinkedInAccounts.mockResolvedValue({ data: [acc("a1", "Ada", { is_premium: true })], error: null });
    await openAtStep2();
    expect(screen.queryByText("Premium Required")).toBeNull();
    await userEvent.click(screen.getByText("Sales Navigator"));
    await userEvent.click(screen.getByRole("button", { name: "Create lead sheet" }));
    await waitFor(() => expect(h.createLeadSheet).toHaveBeenCalled());
    expect(h.createLeadSheet.mock.calls[0][0].source_type).toBe("sales_navigator");
  });

  it("keeps the dialog open and says why when creating fails", async () => {
    h.createLeadSheet.mockResolvedValue({ data: null, error: { message: "Plan limit reached" } });
    const { onOpenChange } = await openAtStep2();
    await userEvent.click(await screen.findByText("LinkedIn search"));
    await userEvent.click(screen.getByRole("button", { name: "Create lead sheet" }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith("Failed to create lead sheet", { description: "Plan limit reached" }));
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(h.navigate).not.toHaveBeenCalled();
  });

  it("offers VC funds only with the Funding suite (suite access)", async () => {
    await openAtStep2();
    expect(screen.getByRole("radio", { name: /VC funds/ })).toBeTruthy();
    cleanup();
    fundingSuite.enabled = false;
    await openAtStep2();
    expect(screen.queryByRole("radio", { name: /VC funds/ })).toBeNull();
    expect(screen.getByRole("radio", { name: /Custom list/ })).toBeTruthy();
  });

  it("hides Daily ICP leads where the feature is off", async () => {
    await openAtStep2();
    await screen.findByText("LinkedIn search");
    expect(screen.queryByText("Daily ICP leads")).toBeNull();
  });

  describe("Daily ICP leads", () => {
    beforeEach(() => h.dailyLeadsStatus.mockResolvedValue({ data: { enabled: true }, error: null }));

    it("asks for the ideal customer in a third step and validates it", async () => {
      await openAtStep2();
      await userEvent.click(await screen.findByText("Daily ICP leads"));
      await userEvent.click(screen.getByRole("button", { name: "Next" }));
      expect(await screen.findByLabelText(/Jobs that signal a buyer/i)).toBeTruthy();
      await userEvent.click(screen.getByRole("button", { name: "Create lead sheet" }));
      expect(h.toast.error).toHaveBeenCalledWith("Add at least one job title that signals a buyer, for example head of sales");
      expect(h.createLeadSheet).not.toHaveBeenCalled();
    });

    it("sends icp_config built from the form", async () => {
      await openAtStep2();
      await userEvent.click(await screen.findByText("Daily ICP leads"));
      await userEvent.click(screen.getByRole("button", { name: "Next" }));
      await userEvent.type(await screen.findByLabelText(/Jobs that signal a buyer/i), "head of sales, sales director");
      await userEvent.type(screen.getByLabelText(/Fewest employees/i), "10");
      await userEvent.type(screen.getByLabelText(/Most employees/i), "200");
      await userEvent.type(screen.getByLabelText(/Industries/i), "software");
      await userEvent.click(screen.getByRole("button", { name: "Create lead sheet" }));
      await waitFor(() => expect(h.createLeadSheet).toHaveBeenCalled());
      const payload = h.createLeadSheet.mock.calls[0][0];
      expect(payload.source_type).toBe("icp_daily");
      expect(payload.icp_config).toEqual({ job_keywords: ["head of sales", "sales director"], industries: ["software"], headcount_min: 10, headcount_max: 200, daily_target: 14 });
    });

    it("goes back from step 3 to step 2", async () => {
      await openAtStep2();
      await userEvent.click(await screen.findByText("Daily ICP leads"));
      await userEvent.click(screen.getByRole("button", { name: "Next" }));
      await userEvent.click(await screen.findByRole("button", { name: "Back" }));
      expect(await screen.findByText("LinkedIn search")).toBeTruthy();
    });
  });

  it("opens on the type step when an initial type is given", async () => {
    render(<MemoryRouter><CreateLeadSheetModal open onOpenChange={() => {}} initialType="post_engagers" /></MemoryRouter>);
    expect(await screen.findByText("Post engagers")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
  });
});
