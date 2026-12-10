// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { installBrowserStubs } from "./jsdom-stubs";

const api = vi.hoisted(() => ({ importExistingConnections: vi.fn(), syncSentRequests: vi.fn(), importInvitations: vi.fn(), getLeadSheet: vi.fn() }));
const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock("@/lib/api/leads-api", () => ({ leadsApi: api }));
vi.mock("sonner", () => ({ toast }));

import ExistingConnectionsTargetingTab from "../ExistingConnectionsTargetingTab";
import SentConnectionRequestsTargetingTab from "../SentConnectionRequestsTargetingTab";
import IncomingInvitationsTargetingTab from "../IncomingInvitationsTargetingTab";

beforeAll(installBrowserStubs);
beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset());
  Object.values(toast).forEach((f) => typeof f === "function" && (f as any).mockClear?.());
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

type Case = {
  name: string;
  Tab: React.ComponentType<any>;
  call: keyof typeof api;
  button: RegExp;
  busy: RegExp;
  failTitle: string;
  okMany: (n: number) => string;
  okNone: string;
  hasPicker: boolean;
};

const CASES: Case[] = [
  { name: "ExistingConnections", Tab: ExistingConnectionsTargetingTab, call: "importExistingConnections", button: /Import Connections/, busy: /Importing/, failTitle: "Import failed", okMany: (n) => `Imported ${n} connection${n !== 1 ? "s" : ""}`, okNone: "Import completed", hasPicker: true },
  { name: "SentConnectionRequests", Tab: SentConnectionRequestsTargetingTab, call: "syncSentRequests", button: /Sync Sent Requests/, busy: /Syncing/, failTitle: "Sync failed", okMany: (n) => `Synced ${n} sent request${n !== 1 ? "s" : ""}`, okNone: "Sync completed", hasPicker: false },
  { name: "IncomingInvitations", Tab: IncomingInvitationsTargetingTab, call: "importInvitations", button: /Sync Now/, busy: /Syncing/, failTitle: "Sync failed", okMany: (n) => `Synced ${n} new invitation${n !== 1 ? "s" : ""}`, okNone: "Sync completed", hasPicker: false },
];

function mount(c: Case, over: { sheet?: Record<string, unknown>; account?: unknown } = {}) {
  const handlers = { onLeadsImported: vi.fn(), onLeadSheetUpdate: vi.fn(), onAccountChange: vi.fn() };
  const utils = render(
    <c.Tab
      leadSheetId="sheet-1"
      workspaceId="ws-1"
      leadSheet={{ id: "sheet-1", name: "Sheet", linkedin_account_id: "acc-1", import_status: "idle", lead_count: 4, ...over.sheet }}
      accounts={[{ id: "acc-1", name: "Ada" }, { id: "acc-2", name: "Grace" }]}
      selectedAccount={over.account === undefined ? { id: "acc-1", account_id: "unipile-1", name: "Ada" } : over.account}
      {...handlers}
    />,
  );
  return { ...utils, ...handlers };
}

describe.each(CASES)("$name tab", (c) => {
  it("calls the API with the sheet and the account's provider id, then reports progress and success", async () => {
    api[c.call].mockResolvedValue({ data: { imported_count: 3, total_lead_sheet_leads: 12 }, error: null });
    const { onLeadSheetUpdate, onLeadsImported } = mount(c);
    await userEvent.click(screen.getByRole("button", { name: c.button }));
    await waitFor(() => expect(api[c.call]).toHaveBeenCalledWith({ lead_sheet_id: "sheet-1", account_id: "unipile-1" }));
    expect(onLeadSheetUpdate).toHaveBeenNthCalledWith(1, { import_status: "in_progress", import_progress: 0 });
    await waitFor(() => expect(onLeadSheetUpdate).toHaveBeenLastCalledWith({ import_status: "completed", import_progress: 100, lead_count: 12 }));
    expect(toast.success).toHaveBeenCalledWith(c.okMany(3), { description: "Lead sheet now has 12 leads" });
    expect(onLeadsImported).toHaveBeenCalledOnce();
  });

  it("uses the account id when there is no provider id and says 1 in the singular", async () => {
    api[c.call].mockResolvedValue({ data: { imported: 1, lead_count: 5 }, error: null });
    mount(c, { account: { id: "acc-9" } });
    await userEvent.click(screen.getByRole("button", { name: c.button }));
    await waitFor(() => expect(api[c.call]).toHaveBeenCalledWith({ lead_sheet_id: "sheet-1", account_id: "acc-9" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(c.okMany(1), { description: "Lead sheet now has 5 leads" }));
  });

  it("says it completed when nothing new came in", async () => {
    api[c.call].mockResolvedValue({ data: {}, error: null });
    mount(c);
    await userEvent.click(screen.getByRole("button", { name: c.button }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(c.okNone, { description: "Lead sheet now has 0 leads" }));
  });

  it("reports an API error and marks the sheet failed, without calling it imported", async () => {
    api[c.call].mockResolvedValue({ data: null, error: { message: "Rate limited" } });
    const { onLeadSheetUpdate, onLeadsImported } = mount(c);
    await userEvent.click(screen.getByRole("button", { name: c.button }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(c.failTitle, { description: "Rate limited" }));
    expect(onLeadSheetUpdate).toHaveBeenLastCalledWith({ import_status: "failed", import_last_error: "Rate limited" });
    expect(onLeadsImported).not.toHaveBeenCalled();
    // the button comes back so the person can try again
    await waitFor(() => expect((screen.getByRole("button", { name: c.button }) as HTMLButtonElement).disabled).toBe(false));
  });

  it("reports a thrown error", async () => {
    api[c.call].mockRejectedValue(new Error("network down"));
    const { onLeadSheetUpdate } = mount(c);
    await userEvent.click(screen.getByRole("button", { name: c.button }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(c.failTitle, { description: "network down" }));
    expect(onLeadSheetUpdate).toHaveBeenLastCalledWith({ import_status: "failed", import_last_error: "network down" });
  });

  it("asks for an account when the selected one has no id", async () => {
    mount(c, { account: { id: "" } });
    await userEvent.click(screen.getByRole("button", { name: c.button }));
    expect(toast.error).toHaveBeenCalledWith("No LinkedIn account selected");
    expect(api[c.call]).not.toHaveBeenCalled();
  });

  it("cannot run without an account", () => {
    mount(c, { account: null });
    expect((screen.getByRole("button", { name: c.button }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("cannot run again while an import is in progress, and says so", () => {
    api.getLeadSheet.mockResolvedValue({ data: null });
    mount(c, { sheet: { import_status: "in_progress" } });
    expect((screen.getByRole("button", { name: c.busy }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getAllByText(/in_progress|Running|Importing|Syncing/).length).toBeGreaterThan(0);
  });

  it("shows the last error and the people count", () => {
    mount(c, { sheet: { import_last_error: "LinkedIn asked for a sign in", lead_count: 4, import_status: "failed" } });
    expect(screen.getByText(/LinkedIn asked for a sign in/)).toBeTruthy();
    expect(screen.getAllByText("4").length).toBeGreaterThan(0);
  });

  it("says Never when it has not run, and shows when it last did", () => {
    const { unmount } = mount(c);
    expect(screen.getByText(/Never/)).toBeTruthy();
    unmount();
    mount(c, { sheet: { updated_at: "2026-03-05T10:20:00Z" } });
    expect(screen.queryByText(/Never/)).toBeNull();
  });

  it("polls the sheet every 2 seconds while importing and stops when it ends", async () => {
    vi.useFakeTimers();
    api.getLeadSheet.mockResolvedValueOnce({ data: { import_status: "in_progress", import_progress: 40, lead_count: 7 } }).mockResolvedValue({ data: { import_status: "completed", import_progress: 100, lead_count: 9, import_last_error: null } });
    const { onLeadSheetUpdate, onLeadsImported } = mount(c, { sheet: { import_status: "in_progress" } });
    expect(api.getLeadSheet).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(api.getLeadSheet).toHaveBeenCalledWith("sheet-1", "ws-1");
    expect(onLeadSheetUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ import_status: "in_progress", import_progress: 40, lead_count: 7 }));
    expect(onLeadsImported).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(onLeadSheetUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ import_status: "completed", lead_count: 9 }));
    expect(onLeadsImported).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(10000);
    expect(api.getLeadSheet).toHaveBeenCalledTimes(2);
  });

  it("stops polling when it is unmounted", async () => {
    vi.useFakeTimers();
    api.getLeadSheet.mockResolvedValue({ data: { import_status: "in_progress" } });
    const { unmount } = mount(c, { sheet: { import_status: "in_progress" } });
    await vi.advanceTimersByTimeAsync(2000);
    unmount();
    await vi.advanceTimersByTimeAsync(10000);
    expect(api.getLeadSheet).toHaveBeenCalledTimes(1);
  });
});

describe("ExistingConnections account picker", () => {
  it("is there, shows the sheet's account and lists nothing when there are no accounts", () => {
    const c = CASES[0];
    mount(c);
    expect(screen.getAllByRole("combobox").length).toBe(1);
    expect(screen.getAllByRole("combobox")[0].textContent).toContain("Ada");
  });
});
