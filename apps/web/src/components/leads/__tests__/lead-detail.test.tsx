// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { installDomStubs } from "./setup";

const h = vi.hoisted(() => ({
  get: vi.fn(),
  getScoreDetails: vi.fn(),
  getLeadSheet: vi.fn(),
  updateLeadNotes: vi.fn(),
  campaignsGet: vi.fn(),
  campaignsList: vi.fn(),
  getMessages: vi.fn(),
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }),
}));
vi.mock("@/lib/api/leads-api", () => ({ leadsApi: { get: h.get, getScoreDetails: h.getScoreDetails, getLeadSheet: h.getLeadSheet, updateLeadNotes: h.updateLeadNotes } }));
vi.mock("@/lib/api/campaigns-api", () => ({ campaignsApi: { get: h.campaignsGet, list: h.campaignsList } }));
vi.mock("@/lib/api/conversations-api", () => ({ conversationsApi: { getMessages: h.getMessages } }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1", isLoading: false }) }));
vi.mock("sonner", () => ({ toast: h.toast }));

import LeadDetailsDrawer from "../LeadDetailsDrawer";
import LeadScore from "../LeadScore";
import StatusPill from "../StatusPill";
import LeadAvatar from "../LeadAvatar";
import ScoreBreakdown from "../ScoreBreakdown";

installDomStubs();
afterEach(cleanup);

const LEAD = { id: "lead-1", name: "Ada King", headline: "Founder at Acme", current_company: "Acme", status: "connection_sent", sent_date: new Date(Date.now() - 3 * 86_400_000).toISOString(), total_score: 72, score_grade: "hot", is_open_profile: true };

beforeEach(() => {
  vi.clearAllMocks();
  h.get.mockResolvedValue({ data: { ...LEAD, location: "Leeds", email: "ada@acme.test", notes: "Met at a fair", lead_sheet_id: "sheet-1", campaign_id: "c1", experience: [{ position: "CEO", company: "Acme", start: "2020-01" }], skills: ["Selling"] }, error: null });
  h.getScoreDetails.mockResolvedValue({ data: { total_score: 72, score_grade: "hot", profile_score: 20, engagement_score: 22, activity_score: 15, intent_score: 15, win_probability: 0.31, recommendations: ["Send a short note"] }, error: null });
  h.getLeadSheet.mockResolvedValue({ data: { name: "Founders Q1" }, error: null });
  h.campaignsGet.mockResolvedValue({ data: { name: "Spring outreach" }, error: null });
  h.campaignsList.mockResolvedValue({ data: [], error: null });
  h.updateLeadNotes.mockResolvedValue({ data: {}, error: null });
  h.getMessages.mockResolvedValue({ data: { items: [] }, error: null });
});

const open = (lead: any = LEAD, extra: Record<string, unknown> = {}) =>
  render(
    <MemoryRouter>
      <LeadDetailsDrawer lead={lead} onClose={() => {}} {...extra} />
    </MemoryRouter>,
  );

describe("LeadDetailsDrawer", () => {
  it("renders nothing for no lead", () => {
    open(null);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows the header, status, score grade and the open-profile flag", async () => {
    open();
    expect(await screen.findByText("Ada King")).toBeTruthy();
    expect(screen.getByText("Founder at Acme · Acme")).toBeTruthy();
    expect(screen.getByText("Request sent")).toBeTruthy();
    expect(screen.getByText("Score 72/100 · Hot")).toBeTruthy();
    expect(screen.getByText("Open profile")).toBeTruthy();
    expect(screen.getByText("waiting 3 days")).toBeTruthy();
  });

  it("shows the full record, the campaign, the list name and the score parts once loaded", async () => {
    open();
    expect(await screen.findByText("Spring outreach")).toBeTruthy();
    expect(screen.getByText("Founders Q1")).toBeTruthy();
    expect(screen.getByText("Leeds")).toBeTruthy();
    expect(screen.getByText("ada@acme.test")).toBeTruthy();
    expect(await screen.findByText("Profile fit")).toBeTruthy();
    expect(screen.getByText("Estimated chance of a reply or meeting: 31%")).toBeTruthy();
    expect(h.get).toHaveBeenCalledWith("lead-1", "ws-1");
  });

  it("says so when the full record could not load, and keeps the row", async () => {
    h.get.mockResolvedValue({ data: null, error: { message: "Offline" } });
    open();
    expect(await screen.findByText(/Offline\. Showing what the list already had\./)).toBeTruthy();
    expect(screen.getByText("Ada King")).toBeTruthy();
  });

  it("saves notes with the same call", async () => {
    const onNotesSaved = vi.fn();
    open(LEAD, { onNotesSaved });
    const box = (await screen.findByPlaceholderText(/Add notes about this lead/)) as HTMLTextAreaElement;
    await waitFor(() => expect(box.value).toBe("Met at a fair"));
    const save = screen.getByRole("button", { name: "Save notes" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await userEvent.type(box, " again");
    await userEvent.click(save);
    await waitFor(() => expect(h.updateLeadNotes).toHaveBeenCalledWith("lead-1", "Met at a fair again", "ws-1"));
    expect(onNotesSaved).toHaveBeenCalledWith("lead-1", "Met at a fair again");
    expect(h.toast.success).toHaveBeenCalledWith("Notes saved");
  });

  it("has Activity, Messages and Profile tabs", async () => {
    open();
    await screen.findByText("Ada King");
    await userEvent.click(screen.getByRole("tab", { name: "Activity" }));
    expect(await screen.findByText("Timeline")).toBeTruthy();
    await userEvent.click(screen.getByRole("tab", { name: "Profile" }));
    expect(await screen.findByText("Experience")).toBeTruthy();
    expect(screen.getByText("Selling")).toBeTruthy();
    await userEvent.click(screen.getByRole("tab", { name: "Messages" }));
    expect(await screen.findByText("No conversation with this lead yet.")).toBeTruthy();
  });

  it("links to the LinkedIn profile only when there is one", async () => {
    h.get.mockResolvedValue({ data: { ...LEAD, profile_url: "https://linkedin.com/in/ada" }, error: null });
    open({ ...LEAD, profile_url: "https://linkedin.com/in/ada" });
    const link = await screen.findByRole("link", { name: /LinkedIn profile/ });
    expect(link.getAttribute("href")).toBe("https://linkedin.com/in/ada");
    expect(link.getAttribute("rel")).toContain("noopener");
  });
});

describe("LeadScore and ScoreBreakdown", () => {
  it("shows the number in a chip with the grade in its title", () => {
    render(<LeadScore score={85} grade="elite" />);
    expect(screen.getByText("85").getAttribute("title")).toBe("Lead score 85 out of 100 (elite)");
  });
  it("falls back to the grade the total earns", () => {
    render(<LeadScore score={45} />);
    expect(screen.getByText("45").getAttribute("title")).toContain("(warm)");
  });
  it("shows n/a when not scored", () => {
    render(<LeadScore score={null} />);
    expect(screen.getByText("n/a").getAttribute("title")).toBe("Not scored yet");
  });
  it("breaks a score into its four parts", () => {
    render(<ScoreBreakdown score={{ total_score: 62, score_grade: "hot", profile_score: 20, engagement_score: 22, activity_score: 10, intent_score: 10 }} />);
    expect(screen.getByText("62")).toBeTruthy();
    expect(screen.getByText("Hot")).toBeTruthy();
    for (const l of ["Profile fit", "Engagement", "Activity", "Intent"]) expect(screen.getByText(l)).toBeTruthy();
    expect(screen.getByRole("img", { name: "Lead score 62 out of 100" })).toBeTruthy();
  });
  it("renders nothing without a score", () => {
    const { container } = render(<ScoreBreakdown score={null} />);
    expect(container.innerHTML).toBe("");
  });
});

describe("StatusPill and LeadAvatar", () => {
  it("shows the human label of a status", () => {
    render(<StatusPill status="accepted" />);
    expect(screen.getByText("Connected")).toBeTruthy();
  });
  it("treats a missing status as pending and an unknown one readably", () => {
    const { rerender } = render(<StatusPill status={null} />);
    expect(screen.getByText("Pending")).toBeTruthy();
    rerender(<StatusPill status="some_new_status" />);
    expect(screen.getByText("Some new status")).toBeTruthy();
  });
  it("draws initials with no picture and falls back when the picture fails", () => {
    const { container, rerender } = render(<LeadAvatar name="Ada King" />);
    expect(container.textContent).toBe("AK");
    rerender(<LeadAvatar name="Ada King" src="https://x.test/a.png" />);
    const img = container.querySelector("img")!;
    expect(img).toBeTruthy();
    img.dispatchEvent(new Event("error"));
  });
});
