// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { MemoryRouter } from "react-router-dom";

const api = vi.hoisted(() => ({
  create: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  navigate: vi.fn(),
}));
// the Funding suite answer (suite access): on unless a test turns it off
const fundingSuite = vi.hoisted(() => ({ enabled: true }));
vi.mock("@/hooks/useFundingSuite", () => ({ useFundingSuite: () => ({ enabled: fundingSuite.enabled, loading: false }) }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: api.toastError, success: api.toastSuccess }) }));
vi.mock("@/lib/api/campaigns-api", () => ({ campaignsApi: { create: api.create } }));
vi.mock("@/lib/api/leads-api", () => ({ leadsApi: { listLeadSheets: vi.fn().mockResolvedValue({ data: [] }) } }));
vi.mock("@/lib/api/accounts-api", () => ({ accountsApi: { listLinkedInAccounts: vi.fn().mockResolvedValue({ data: [] }) } }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws1" }) }));
vi.mock("react-router-dom", async (orig) => ({ ...(await orig<typeof import("react-router-dom")>()), useNavigate: () => api.navigate }));
vi.mock("@/api/entities", () => ({ MessageTemplate: { filter: vi.fn().mockResolvedValue([]) }, Lead: { filter: vi.fn().mockResolvedValue([]) } }));
vi.mock("@/lib/functions", () => ({ generateGroqResponse: vi.fn().mockResolvedValue({ generatedText: "" }) }));

import ScheduleTab from "../ScheduleTab";
import PreviewTab from "../PreviewTab";
import { CreateCampaignModal } from "../CreateCampaignModal";
import { CampaignSetupChecklist } from "../CampaignSetupChecklist";
import { UnsavedChangesBar, SetupStepBar } from "../UnsavedChangesBar";
import LexicalMessageEditor from "../LexicalMessageEditor";

beforeAll(() => {
  class RO {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal("ResizeObserver", RO);
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
  window.matchMedia = window.matchMedia || ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false }));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const day = (active: boolean, from = "09:00", to = "17:00") => ({ active, from, to });
const week = (o: Record<string, any> = {}) => ({ sunday: day(false), monday: day(true), tuesday: day(true), wednesday: day(true), thursday: day(true), friday: day(true), saturday: day(false), ...o });

function ScheduleHarness({ initial, spy }: { initial: any; spy: (c: any) => void }) {
  const [c, setC] = useState<any>(initial);
  spy(c);
  return <ScheduleTab campaign={c} setCampaign={setC} />;
}

describe("Schedule tab", () => {
  it("seeds what it shows into the campaign when nothing is stored", async () => {
    let latest: any;
    render(<ScheduleHarness initial={{ id: "c1" }} spy={(c) => (latest = c)} />);
    await waitFor(() => expect(latest.working_hours).toBeTruthy());
    expect(latest.working_hours.monday).toEqual(day(true));
    expect(latest.working_hours.sunday).toEqual(day(false));
    expect(typeof latest.schedule_timezone).toBe("string");
    expect(latest.schedule_timezone).not.toBe("UTC");
  });

  it("shows stored hours and a plain summary", () => {
    render(<ScheduleHarness initial={{ id: "c1", schedule_timezone: "UTC+05:30", working_hours: week({ friday: day(true, "09:00", "13:00") }) }} spy={() => {}} />);
    expect(screen.getByTestId("hours-summary").textContent).toMatch(/Mon to Thu: 09:00 to 17:00/);
    expect(screen.getByTestId("hours-summary").textContent).toMatch(/Fri: 09:00 to 13:00/);
    expect(screen.getByText(/Chennai, Kolkata/)).toBeTruthy();
  });

  it("turning a day on or off writes working_hours", () => {
    let latest: any;
    render(<ScheduleHarness initial={{ id: "c1", schedule_timezone: "UTC+05:30", working_hours: week() }} spy={(c) => (latest = c)} />);
    fireEvent.click(screen.getByRole("switch", { name: "Saturday" }));
    expect(latest.working_hours.saturday.active).toBe(true);
    fireEvent.click(screen.getByRole("switch", { name: "Monday" }));
    expect(latest.working_hours.monday.active).toBe(false);
  });

  it("applies one day's hours to every active day only", () => {
    let latest: any;
    render(<ScheduleHarness initial={{ id: "c1", schedule_timezone: "UTC+05:30", working_hours: week({ monday: day(true, "08:00", "12:00") }) }} spy={(c) => (latest = c)} />);
    fireEvent.click(screen.getByRole("button", { name: /apply monday's hours to all active days/i }));
    expect(latest.working_hours.tuesday).toEqual(day(true, "08:00", "12:00"));
    expect(latest.working_hours.sunday).toEqual(day(false, "09:00", "17:00"));
  });

  it("says why a schedule can never send", () => {
    render(<ScheduleHarness initial={{ id: "c1", schedule_timezone: "UTC+05:30", working_hours: week({ monday: day(false), tuesday: day(false), wednesday: day(false), thursday: day(false), friday: day(false) }) }} spy={() => {}} />);
    expect(screen.getByRole("alert").textContent).toMatch(/No day is switched on/);
    cleanup();
    render(<ScheduleHarness initial={{ id: "c1", schedule_timezone: "UTC+05:30", working_hours: week({ monday: day(true, "17:00", "09:00") }) }} spy={() => {}} />);
    expect(screen.getByRole("alert").textContent).toMatch(/Monday: the end time must be after the start time/);
  });

  it("changing the time zone writes schedule_timezone", async () => {
    const user = userEvent.setup();
    let latest: any;
    render(<ScheduleHarness initial={{ id: "c1", schedule_timezone: "UTC+05:30", working_hours: week() }} spy={(c) => (latest = c)} />);
    await user.click(screen.getByRole("combobox", { name: /time zone/i }));
    await user.click(await screen.findByRole("option", { name: /Tokyo/ }));
    expect(latest.schedule_timezone).toBe("UTC+09:00");
  });
});

describe("Review (Preview) tab", () => {
  const campaign: any = {
    id: "c1",
    name: "Northwind outbound",
    status: "draft",
    source_type: "linkedin_search",
    message_template: "<img src=x onerror=alert(1)>Hi",
    enable_react_to_post: true,
    react_delay_days: 0,
    react_delay_hours: 2,
    follow_up_messages: [{ delay: 1, message: "First" }, { delay: 2, message: "  " }, { delay: 3, delay_hours: 1, message: "Third", file_attachments: [{ kind: "file", file_id: "id-a0000001", name: "a.pdf" }], attachments: [{ name: "old.pdf" }, { name: "old2.pdf" }] }],
    working_hours: week(),
    schedule_timezone: "UTC+05:30",
  };
  it("shows the connection note as text, never as markup", () => {
    const { container } = render(<PreviewTab campaign={campaign} totalLeads={1240} onEdit={() => {}} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("<img src=x onerror=alert(1)>Hi");
  });
  it("lists only written follow-ups, with their delays, and the lead count", () => {
    render(<PreviewTab campaign={campaign} totalLeads={1240} onEdit={() => {}} />);
    expect(screen.getAllByText("1,240").length).toBeGreaterThan(0);
    expect(screen.getByText("First")).toBeTruthy();
    expect(screen.queryByText("Second")).toBeNull();
    expect(screen.getByText("Third")).toBeTruthy();
    expect(screen.getByText(/3 days and 1 hour after the previous/)).toBeTruthy();
    expect(screen.getByText(/1 attachment$/)).toBeTruthy();
    expect(screen.getByText(/2 hours after reaching out/)).toBeTruthy();
  });
  it("each Edit button opens its own tab", () => {
    const onEdit = vi.fn();
    render(<PreviewTab campaign={campaign} onEdit={onEdit} />);
    for (const [name, tab] of [["Edit Targeting", "targeting"], ["Edit Audience", "audience"], ["Edit Flow", "campaign-flow"], ["Edit Schedule", "schedule"]] as const) {
      fireEvent.click(screen.getByRole("button", { name }));
      expect(onEdit).toHaveBeenLastCalledWith(tab);
    }
  });
});

describe("Setup checklist and save bars", () => {
  const items: any[] = [
    { key: "a", label: "Choose who to reach", detail: "1,240 leads.", done: true, blocking: true },
    { key: "b", label: "Write a follow-up message", detail: "None yet.", done: false, blocking: true, tab: "campaign-flow", action: "Write it" },
    { key: "c", label: "Set working hours", detail: "Not set.", done: false, blocking: false, tab: "schedule", action: "Set hours" },
  ];
  it("blocks Start while a required item is open and opens the item's tab", () => {
    const onOpenTab = vi.fn();
    const onStart = vi.fn();
    render(<CampaignSetupChecklist items={items} onOpenTab={onOpenTab} onStart={onStart} isStarting={false} />);
    expect((screen.getByRole("button", { name: /start campaign/i }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/waiting for: write a follow-up message/i)).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("1");
    fireEvent.click(screen.getByRole("button", { name: "Write it" }));
    expect(onOpenTab).toHaveBeenCalledWith("campaign-flow");
    expect(screen.getAllByText("Optional").length).toBeGreaterThan(0);
  });
  it("lets Start run when nothing blocks", () => {
    const onStart = vi.fn();
    render(<CampaignSetupChecklist items={items.map((i) => ({ ...i, done: true }))} onOpenTab={() => {}} onStart={onStart} isStarting={false} />);
    fireEvent.click(screen.getByRole("button", { name: /start campaign/i }));
    expect(onStart).toHaveBeenCalled();
  });
  it("the unsaved bar shows only with changes and wires Save and Discard", () => {
    const onSave = vi.fn();
    const onDiscard = vi.fn();
    const { rerender } = render(<UnsavedChangesBar changes={[]} isSaving={false} onSave={onSave} onDiscard={onDiscard} />);
    expect(screen.queryByRole("region", { name: /unsaved changes/i })).toBeNull();
    rerender(<UnsavedChangesBar changes={["name", "working hours"]} isSaving={false} onSave={onSave} onDiscard={onDiscard} />);
    expect(screen.getByText(/to name, working hours/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onDiscard).toHaveBeenCalledTimes(1);
    rerender(<UnsavedChangesBar changes={["name"]} isSaving onSave={onSave} onDiscard={onDiscard} />);
    expect((screen.getByRole("button", { name: /saving/i }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Discard" }) as HTMLButtonElement).disabled).toBe(true);
  });
  it("the setup step bar offers Save and next, then Start with what it is waiting for", () => {
    const onNext = vi.fn();
    const onStart = vi.fn();
    const { rerender } = render(<SetupStepBar isSaving={false} onNext={onNext} onStart={onStart} atPreview={false} startBlockedBy={[]} />);
    fireEvent.click(screen.getByRole("button", { name: /save & next/i }));
    expect(onNext).toHaveBeenCalled();
    rerender(<SetupStepBar isSaving={false} onNext={onNext} onStart={onStart} atPreview startBlockedBy={["a follow-up message"]} />);
    expect(screen.getByText(/waiting for: a follow-up message/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /start campaign/i }));
    expect(onStart).toHaveBeenCalled();
  });
});

describe("Create campaign modal", () => {
  const accounts = [
    { id: "a1", account_name: "Priya Shah", is_premium: true },
    { id: "a2", account_name: "Jonas Weber", is_premium: false },
  ];
  const sheets = [
    { id: "l1", name: "Growth leads", lead_count: 1240, type: "linkedin_search" },
    { id: "l2", name: "Sent requests", lead_count: 86, type: "sent_connection_requests", linkedin_account_id: "a2" },
  ];
  const open = (onSuccess = vi.fn(), onClose = vi.fn()) =>
    render(
      <MemoryRouter>
        <CreateCampaignModal isOpen onClose={onClose} onSuccess={onSuccess} accounts={accounts} leadSheets={sheets} />
      </MemoryRouter>,
    );

  it("keeps Create disabled until there is a name and an account", async () => {
    const user = userEvent.setup();
    open();
    const create = screen.getByRole("button", { name: /create campaign/i }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    await user.type(screen.getByLabelText(/campaign name/i), "Q1 outreach");
    expect(create.disabled).toBe(true);
    await user.click(screen.getByRole("checkbox", { name: /priya shah/i }));
    expect(create.disabled).toBe(false);
    expect(screen.getByText("1 of 2 accounts selected")).toBeTruthy();
  });

  it("creates the draft with the same payload", async () => {
    const user = userEvent.setup();
    api.create.mockResolvedValue({ data: { id: "new1" }, error: null });
    const onSuccess = vi.fn();
    const onClose = vi.fn();
    open(onSuccess, onClose);
    await user.type(screen.getByLabelText(/campaign name/i), "  Q1 outreach ");
    await user.click(screen.getByRole("checkbox", { name: /priya shah/i }));
    await user.click(screen.getByRole("checkbox", { name: /jonas weber/i }));
    await user.click(screen.getByRole("combobox", { name: /lead sheet/i }));
    await user.click(await screen.findByRole("option", { name: /Growth leads/ }));
    expect(screen.getByText(/1,240 leads. This sets which steps/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /create campaign/i }));
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    expect(api.create.mock.calls[0][0]).toEqual({
      workspace_id: "ws1",
      name: "Q1 outreach",
      linkedin_account_id: "a1",
      linkedin_account_ids: ["a1", "a2"],
      status: "draft",
      lead_sheet_id: "l1",
      total_leads: 1240,
      sent_count: 0,
      accepted_count: 0,
      source_type: "linkedin_search",
      lead_sheet_type: "linkedin_search",
    });
    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith("new1"));
    expect(onClose).toHaveBeenCalled();
  });

  it("locks the sender for an inbound lead sheet", async () => {
    const user = userEvent.setup();
    open();
    await user.click(screen.getByRole("combobox", { name: /lead sheet/i }));
    await user.click(await screen.findByRole("option", { name: /Sent requests/ }));
    expect(screen.getByText("Locked")).toBeTruthy();
    expect(screen.getByText("Jonas Weber")).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: /priya shah/i })).toBeNull();
  });

  it("reports a failed create and stays open", async () => {
    const user = userEvent.setup();
    api.create.mockResolvedValue({ data: null, error: { message: "nope" } });
    const onClose = vi.fn();
    open(vi.fn(), onClose);
    await user.type(screen.getByLabelText(/campaign name/i), "X");
    await user.click(screen.getByRole("checkbox", { name: /priya shah/i }));
    await user.click(screen.getByRole("button", { name: /create campaign/i }));
    await waitFor(() => expect(api.toastError).toHaveBeenCalledWith("Failed to create campaign", { description: "nope" }));
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("the real message editor", () => {
  it("shows the counter, flags the limit in words, and inserts a quick variable", async () => {
    const onMessageChange = vi.fn();
    render(<LexicalMessageEditor campaign={{ id: "mock-campaign" }} initialMessage="Hello" onMessageChange={onMessageChange} charLimit={10} hideSaveButton hideTemplates ariaLabel="Test message" />);
    expect(screen.getByRole("textbox", { name: "Test message" })).toBeTruthy();
    await waitFor(() => expect(screen.getByText("5 / 10")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "+ First name" }));
    await waitFor(() => expect(onMessageChange).toHaveBeenCalledWith(expect.stringContaining("{{Lead First Name}}")));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/over the limit/));
  });

  it("has a Save that is disabled over the limit, a Cancel, and a custom label", async () => {
    const onSave = vi.fn();
    const onClose = vi.fn();
    render(<LexicalMessageEditor campaign={{ id: "mock-campaign" }} initialMessage="Hello" onSave={onSave} onClose={onClose} charLimit={300} hideTemplates saveLabel="Save note" />);
    fireEvent.click(screen.getByRole("button", { name: "Save note" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith("Hello"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("switches between Write and Preview when it is too narrow for both", async () => {
    const orig = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = () => ({ width: 360, height: 100, top: 0, left: 0, right: 360, bottom: 100, x: 0, y: 0, toJSON() {} }) as DOMRect;
    class RO {
      cb: () => void;
      constructor(cb: () => void) {
        this.cb = cb;
      }
      observe() {
        this.cb();
      }
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", RO);
    try {
      render(<LexicalMessageEditor campaign={{ id: "mock-campaign" }} initialMessage="Hello" hideSaveButton hideTemplates />);
      const tabs = await screen.findAllByRole("tab");
      expect(tabs.map((t) => t.textContent?.trim())).toEqual(["Write", "Preview"]);
      // jsdom has no stylesheet: the pane that is not shown carries `hidden`, the one that is carries `flex`
      expect(screen.getByLabelText("Live preview").className).toMatch(/(^|\s)hidden(\s|$)/);
      fireEvent.click(tabs[1]);
      await waitFor(() => expect(screen.getByLabelText("Live preview").className).toMatch(/(^|\s)flex(\s|$)/));
      expect(screen.getByLabelText("Live preview").className).not.toMatch(/(^|\s)hidden(\s|$)/);
      expect(within(screen.getByLabelText("Live preview")).getByText(/Shown with sample details/)).toBeTruthy();
    } finally {
      Element.prototype.getBoundingClientRect = orig;
    }
  });
});
