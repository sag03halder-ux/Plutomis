// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { installDomStubs } from "./setup";

const h = vi.hoisted(() => ({
  updateLeadSheet: vi.fn(),
  runDailyLeads: vi.fn(),
  suggestIcp: vi.fn(),
  suggestJobRoles: vi.fn(),
  icpInsights: vi.fn(),
  listPage: vi.fn(),
  bulkAction: vi.fn(),
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }),
}));
vi.mock("@/lib/api/leads-api", () => ({
  leadsApi: {
    updateLeadSheet: h.updateLeadSheet,
    runDailyLeads: h.runDailyLeads,
    suggestIcp: h.suggestIcp,
    suggestJobRoles: h.suggestJobRoles,
    icpInsights: h.icpInsights,
    listPage: h.listPage,
    bulkAction: h.bulkAction,
  },
}));
vi.mock("sonner", () => ({ toast: h.toast }));

import DailyIcpPanel from "../DailyIcpPanel";
import JobRoleInput from "../JobRoleInput";
import IcpInsightsCard from "../IcpInsightsCard";

installDomStubs();
afterEach(cleanup);

const ICP = { job_keywords: ["head of sales"], decision_maker_titles: ["CEO"], industries: ["software"], headcount_min: 10, headcount_max: 200, daily_target: 14 };
const sheet = (over: Record<string, unknown> = {}) => ({ id: "sheet-1", icp_config: ICP, icp_last_run_at: null, icp_last_run_stats: null, lead_count: 0, ...over });

beforeEach(() => {
  vi.clearAllMocks();
  h.updateLeadSheet.mockResolvedValue({ data: {}, error: null });
  h.runDailyLeads.mockResolvedValue({ data: { status: "ok", leads: [], stats: {}, suggestions: [] }, error: null });
  h.suggestIcp.mockResolvedValue({ data: { job_keywords: ["vp marketing"], industries: ["retail"] }, error: null });
  h.suggestJobRoles.mockResolvedValue({ data: [], error: null });
  h.icpInsights.mockResolvedValue({ data: { enough: false, contacted: 4, accepted: 1, overall: null, insights: [] }, error: null });
  h.listPage.mockResolvedValue({ data: { leads: [], total: 0 }, error: null });
  h.bulkAction.mockResolvedValue({ data: {}, error: null });
});

const renderPanel = (over: Record<string, unknown> = {}, onChanged = vi.fn()) => {
  render(<DailyIcpPanel leadSheet={sheet(over) as any} workspaceId="ws-1" onChanged={onChanged} />);
  return onChanged;
};

describe("DailyIcpPanel", () => {
  it("shows the saved ICP in words", async () => {
    renderPanel();
    expect(screen.getByText("head of sales")).toBeTruthy();
    expect(screen.getByText("10 to 200 employees")).toBeTruthy();
    expect(screen.getByText("software")).toBeTruthy();
    expect(screen.getByText("CEO")).toBeTruthy();
    expect(screen.getByText("14")).toBeTruthy();
    expect(screen.getByText("not yet")).toBeTruthy();
    await screen.findByText("No leads are waiting for review. New ones appear after the next run.");
  });

  it("explains an empty ICP and disables running", async () => {
    renderPanel({ icp_config: null });
    expect(screen.getByText(/This sheet has no ICP yet/)).toBeTruthy();
    expect((screen.getByRole("button", { name: /Preview leads/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Add today's leads" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("describes the last run", () => {
    renderPanel({ icp_last_run_at: "2026-01-02T10:00:00Z", icp_last_run_stats: { added: 9, target: 14, stopped: "no_more_jobs" } });
    expect(screen.getByText(/added 9 of 14, ran out of matching jobs/)).toBeTruthy();
  });

  it("saves an edited ICP with the same payload", async () => {
    const onChanged = renderPanel();
    await userEvent.click(screen.getByRole("button", { name: /Edit/ }));
    const jobs = screen.getByLabelText(/Jobs that signal a buyer/i);
    await userEvent.clear(jobs);
    await userEvent.type(jobs, "sales director, head of growth");
    await userEvent.clear(screen.getByLabelText(/New leads per day/i));
    await userEvent.type(screen.getByLabelText(/New leads per day/i), "20");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(h.updateLeadSheet).toHaveBeenCalledTimes(1));
    expect(h.updateLeadSheet).toHaveBeenCalledWith("sheet-1", {
      icp_config: { job_keywords: ["sales director", "head of growth"], decision_maker_titles: ["CEO"], industries: ["software"], headcount_min: 10, headcount_max: 200, daily_target: 20 },
      workspace_id: "ws-1",
    });
    expect(h.toast.success).toHaveBeenCalledWith("Saved");
    expect(onChanged).toHaveBeenCalled();
  });

  it("says what is wrong instead of saving", async () => {
    renderPanel();
    await userEvent.click(screen.getByRole("button", { name: /Edit/ }));
    await userEvent.clear(screen.getByLabelText(/Jobs that signal a buyer/i));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(h.toast.error).toHaveBeenCalledWith("Add at least one job title that signals a buyer, for example head of sales");
    expect(h.updateLeadSheet).not.toHaveBeenCalled();
  });

  it("validates the numbers", async () => {
    renderPanel();
    await userEvent.click(screen.getByRole("button", { name: /Edit/ }));
    await userEvent.clear(screen.getByLabelText(/New leads per day/i));
    await userEvent.type(screen.getByLabelText(/New leads per day/i), "99");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(h.toast.error).toHaveBeenCalledWith("Leads per day must be a whole number from 1 to 50");
  });

  it("shows a save failure and stays in edit mode", async () => {
    h.updateLeadSheet.mockResolvedValue({ data: null, error: { message: "Nope" } });
    renderPanel();
    await userEvent.click(screen.getByRole("button", { name: /Edit/ }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith("Could not save", { description: "Nope" }));
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
  });

  it("cancel leaves edit mode without saving", async () => {
    renderPanel();
    await userEvent.click(screen.getByRole("button", { name: /Edit/ }));
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(h.updateLeadSheet).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /Edit/ })).toBeTruthy();
  });

  it("fills the form from a suggestion", async () => {
    renderPanel();
    await userEvent.click(screen.getByRole("button", { name: /Edit/ }));
    await userEvent.type(screen.getByLabelText(/Describe what you sell/i), "We sell scheduling software to clinics");
    await userEvent.click(screen.getByRole("button", { name: /Suggest an ideal customer/ }));
    await waitFor(() => expect(h.suggestIcp).toHaveBeenCalledWith("We sell scheduling software to clinics", "ws-1"));
    expect((screen.getByLabelText(/Jobs that signal a buyer/i) as HTMLInputElement).value).toBe("vp marketing");
    expect((screen.getByLabelText(/Industries/i) as HTMLInputElement).value).toBe("retail");
    expect(h.toast.success).toHaveBeenCalled();
  });

  it("needs ten characters before it will suggest", async () => {
    renderPanel();
    await userEvent.click(screen.getByRole("button", { name: /Edit/ }));
    expect((screen.getByRole("button", { name: /Suggest an ideal customer/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("previews with a dry run and shows what it would add", async () => {
    h.runDailyLeads.mockResolvedValue({
      data: { status: "ok", leads: [{ name: "Ada King", headline: "Founder", company: "Acme", signal_summary: "Hiring a head of sales", intent_level: "high", signals: ["Posted a job"] }], stats: { stopped: "target", target: 14 }, suggestions: ["Broaden the size range"] },
      error: null,
    });
    renderPanel();
    await userEvent.click(screen.getByRole("button", { name: /Preview leads/ }));
    await waitFor(() => expect(h.runDailyLeads).toHaveBeenCalledWith("sheet-1", "ws-1", true));
    expect(await screen.findByText("1 leads we would add (nothing was saved)")).toBeTruthy();
    expect(screen.getByText("Ada King")).toBeTruthy();
    expect(screen.getByText("High intent")).toBeTruthy();
    expect(screen.getByText("Broaden the size range")).toBeTruthy();
  });

  it("adds today's leads for real and reloads", async () => {
    h.runDailyLeads.mockResolvedValue({ data: { status: "ok", inserted: 7 }, error: null });
    const onChanged = renderPanel();
    await userEvent.click(screen.getByRole("button", { name: "Add today's leads" }));
    await waitFor(() => expect(h.runDailyLeads).toHaveBeenCalledWith("sheet-1", "ws-1", false));
    expect(h.toast.success).toHaveBeenCalledWith("Added 7 leads");
    expect(onChanged).toHaveBeenCalled();
  });

  it.each([
    ["backlog", "info", "Review the leads already waiting in this sheet first"],
    ["already_running", "info", "A run is already in progress"],
  ])("tells the person about status %s", async (status, kind, text) => {
    h.runDailyLeads.mockResolvedValue({ data: { status }, error: null });
    renderPanel();
    await userEvent.click(screen.getByRole("button", { name: "Add today's leads" }));
    await waitFor(() => expect((h.toast as any)[kind]).toHaveBeenCalledWith(text));
  });

  it("reports other failures", async () => {
    h.runDailyLeads.mockResolvedValue({ data: { status: "no_account" }, error: null });
    renderPanel();
    await userEvent.click(screen.getByRole("button", { name: "Add today's leads" }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith("Could not run: no account"));
    h.runDailyLeads.mockResolvedValue({ data: null, error: { message: "Boom" } });
    await userEvent.click(screen.getByRole("button", { name: "Add today's leads" }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith("Could not add leads", { description: "Boom" }));
  });

  it("lets the person remove leads waiting for review", async () => {
    h.listPage.mockResolvedValue({
      data: { leads: [{ id: "l1", name: "Ada King", daily_batch_date: "2026-01-02", current_company: "Acme", intent_level: "medium", signal_summary: "Hiring" }, { id: "l2", name: "Bob Ray", daily_batch_date: "2026-01-02" }], total: 2 },
      error: null,
    });
    const onChanged = renderPanel();
    await userEvent.click(await screen.findByRole("checkbox", { name: "Select Ada King" }));
    await userEvent.click(screen.getByRole("button", { name: /Remove selected \(1\)/ }));
    await waitFor(() => expect(h.bulkAction).toHaveBeenCalledWith({ lead_sheet_id: "sheet-1", action: "ignore", lead_ids: ["l1"] }));
    expect(h.toast.success).toHaveBeenCalled();
    expect(onChanged).toHaveBeenCalled();
    expect(h.listPage).toHaveBeenCalledWith({ workspaceId: "ws-1", leadSheetId: "sheet-1", status: "pending", orderBy: "recent", limit: 60 });
  });
});

describe("IcpInsightsCard", () => {
  it("is quiet until there is enough", async () => {
    render(<IcpInsightsCard leadSheetId="s" workspaceId="ws-1" refreshKey={0} />);
    expect(await screen.findByText(/Not enough yet: 4 of 30 leads have been contacted/)).toBeTruthy();
  });
  it("shows what works", async () => {
    h.icpInsights.mockResolvedValue({ data: { enough: true, contacted: 40, accepted: 10, overall: 0.25, insights: [{ kind: "size", group: "11-50", verdict: "better", text: "Companies of 11 to 50 accept more" }] }, error: null });
    render(<IcpInsightsCard leadSheetId="s" workspaceId="ws-1" refreshKey={0} />);
    expect(await screen.findByText("Companies of 11 to 50 accept more")).toBeTruthy();
    expect(screen.getByText("Doing well")).toBeTruthy();
  });
});

describe("JobRoleInput", () => {
  it("suggests roles as the person types and puts the pick in the field", async () => {
    h.suggestJobRoles.mockResolvedValue({ data: [{ title: "Head of Sales", job_family: "Sales", status: "approved" }], error: null });
    const Wrapper = () => {
      const [v, setV] = useState("");
      return <JobRoleInput id="r" value={v} onChange={setV} workspaceId="ws-1" />;
    };
    render(<Wrapper />);
    const input = screen.getByRole("textbox") as HTMLInputElement;
    await userEvent.click(input);
    await userEvent.type(input, "head");
    const option = await screen.findByRole("option", { name: /Head of Sales/ }, { timeout: 2000 });
    expect(h.suggestJobRoles).toHaveBeenCalledWith("head", "ws-1");
    await userEvent.click(within(option.parentElement!.parentElement!).getByRole("option", { name: /Head of Sales/ }));
    expect(input.value).toBe("Head of Sales, ");
  });

  it("is a plain input without a workspace", async () => {
    render(<JobRoleInput id="r" value="abc" onChange={() => {}} />);
    await new Promise((r) => setTimeout(r, 300));
    expect(h.suggestJobRoles).not.toHaveBeenCalled();
  });
});
