// @vitest-environment jsdom
/**
 * The full record of a person (/crm/people/:id) shows the same record as the drawer in CRM People: every lead with its dates, score, messages,
 * tasks and notes, meetings, email threads, CRM details, deals, the timeline, profile details and actions; and each section that loads its own
 * data says so when it fails instead of staying blank. The API is a recorder; children that have their own tests are stubbed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const crm = vi.hoisted(() => ({ getPerson: vi.fn(), timeline: vi.fn(), listProperties: vi.fn() }));
const leads = vi.hoisted(() => ({ get: vi.fn(), getScoreDetails: vi.fn(), getLeadSheet: vi.fn() }));
const campaigns = vi.hoisted(() => ({ get: vi.fn(), list: vi.fn() }));
const convo = vi.hoisted(() => ({ getMessages: vi.fn() }));
const email = vi.hoisted(() => ({ threads: vi.fn() }));
const role = vi.hoisted(() => ({ value: "owner" as string | null }));

vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));
vi.mock("@/hooks/useWorkspaceMembers", () => ({ useWorkspaceMembers: () => ({ data: [{ user_id: "u1", name: "Sam Owner", role: "owner" }] }) }));
vi.mock("@/hooks/useCrm", () => ({
  usePropertyDefinitions: () => ({ data: [] }),
  useWorkspaceRole: () => ({ role: role.value, isAdmin: role.value === "owner" || role.value === "admin", canWrite: role.value !== "viewer" }),
  useTags: () => ({ data: [] }),
}));
vi.mock("@/lib/api/crm-api", async (orig) => ({ ...(await orig<typeof import("@/lib/api/crm-api")>()), crmApi: crm }));
vi.mock("@/lib/api/leads-api", async (orig) => ({ ...(await orig<typeof import("@/lib/api/leads-api")>()), leadsApi: leads }));
vi.mock("@/lib/api/campaigns-api", async (orig) => ({ ...(await orig<typeof import("@/lib/api/campaigns-api")>()), campaignsApi: campaigns }));
vi.mock("@/lib/api/conversations-api", async (orig) => ({ ...(await orig<typeof import("@/lib/api/conversations-api")>()), conversationsApi: convo }));
vi.mock("@/lib/api/email-inbox-api", async (orig) => ({ ...(await orig<typeof import("@/lib/api/email-inbox-api")>()), emailInboxApi: email }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

// children with their own tests or their own data sources
vi.mock("@/components/meeting-notes/MeetingsAndNotes", () => ({ MeetingsAndNotes: (p: any) => <div data-testid="meetings-stub">{`person:${p.personId ?? "-"} lead:${p.leadId ?? "-"}`}</div> }));
vi.mock("@/components/calendar/LeadMeetings", () => ({ LeadMeetings: (p: any) => <div data-testid="meetings-stub">{`person:${p.lead.personId ?? "-"} lead:${p.lead.id}`}</div> }));
vi.mock("@/components/tasks/LinkedTasks", () => ({ LinkedTasks: (p: any) => <div data-testid="tasks-stub">{`${p.entityType}:${p.entityId}`}</div> }));
vi.mock("@/components/funnel/QualifiedMark", () => ({ QualifiedMark: () => <div data-testid="qualified-stub" /> }));
vi.mock("@/components/crm/IntroPathCard", () => ({ IntroPathCard: () => <div data-testid="intro-stub" /> }));
vi.mock("@/components/crm/MergeDialog", () => ({ MergeDialog: () => null }));
vi.mock("@/components/crm/PersonDetailsFields", () => ({
  PersonDetailsFields: () => <div data-testid="details-stub">Owner and tags</div>,
  SaveIndicator: () => null,
  usePersonSave: () => ({ isPending: false, mutate: vi.fn() }),
}));
vi.mock("@/components/members/MemberAvatar", () => ({ MemberAvatar: () => null }));

import CrmPersonPage from "@/pages/CrmPerson";
import { ApiError } from "@/lib/api/http";

const OUT_LEAD = {
  id: "L1", status: "replied", campaign_id: "C1", campaign_name: "Q4 founders", lead_sheet_id: "S1", sheet_name: "Founders list", messages_sent: 3,
  last_activity_label: "Replied", last_activity_at: "2026-11-02T09:00:00.000Z", created_at: "2026-10-01T09:00:00.000Z", sent_date: "2026-10-05T09:00:00.000Z",
  accepted_date: "2026-10-06T09:00:00.000Z", response_date: "2026-11-02T09:00:00.000Z", total_score: 45, score_grade: "warm", chat_id: null, notes: "Met at SaaStr",
};
const person = (over: Record<string, unknown> = {}) => ({
  id: "p1", full_name: "Maria Soto", headline: "Partner/Founder at THREE AGENCY", location: "Madrid", avatar_url: null, profile_url: "https://www.linkedin.com/in/maria-soto",
  company: null, company_name: "THREE AGENCY", primary_email: "maria@three.agency", owner_user_id: "u1", hidden: false, last_interaction_at: "2026-11-02T09:00:00.000Z",
  created_at: null, lead_count: 1, tags: [], properties: {}, first_name: "Maria", last_name: "Soto", source: "linkedin", first_interaction_at: "2026-10-01T09:00:00.000Z",
  redirected_from: null, company_detail: { id: "co1", name: "THREE AGENCY", domain: "three.agency", logo_url: null },
  identifiers: [{ kind: "linkedin_slug", value: "maria-soto" }], leads: [{ id: "L1" }],
  deals: [{ id: "d1", title: "Retainer", value: 5000, currency: "USD", status: "open", stage_name: "Proposal" }], linked: [],
  outreach: { status: "replied", lead_count: 1, messages_sent: 3, last_activity_at: OUT_LEAD.last_activity_at, last_activity_label: "Replied", campaigns: [], leads: [OUT_LEAD] },
  ...over,
});
const thread = (over: Record<string, unknown> = {}) => ({
  id: "t1", email_account_id: "ea1", account: { id: "ea1", email_address: "me@acme.io", name: "Me", shared: false }, subject: "Intro call next week", snippet: "Does Tuesday work?",
  participants: [], message_count: 4, last_message_at: "2026-11-03T10:00:00.000Z", last_inbound_at: "2026-11-03T10:00:00.000Z", last_outbound_at: null, has_attachments: false,
  unread: false, starred: false, archived: false, snoozed_until: null, needs_reply: true, assignee: null, person_id: "p1", lead_id: null, link_source: "email_match", linked_name: "Maria Soto", ...over,
});

const renderPage = (id = "p1") => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[`/crm/people/${id}`]}>
        <Routes><Route path="/crm/people/:id" element={<CrmPersonPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
};

beforeEach(() => {
  role.value = "owner";
  crm.getPerson.mockReset().mockResolvedValue(person());
  crm.timeline.mockReset().mockResolvedValue({ items: [{ id: "e1", derived: true, actor_type: "system", actor_id: null, action: "lead_replied", occurred_at: "2026-11-02T09:00:00.000Z", payload: null, source: "derived" }], next_before: null });
  leads.get.mockReset().mockResolvedValue({ data: { ...OUT_LEAD, experience: JSON.stringify([{ position: "Founder", company: "THREE AGENCY", start: "2020-01-01" }]), education: "[]", skills: JSON.stringify(["Brand strategy"]) }, error: null });
  leads.getScoreDetails.mockReset().mockResolvedValue({ data: { lead_id: "L1", total_score: 45, score_grade: "warm", win_probability: 0.2, recommendations: ["Keep the cadence"] }, error: null });
  leads.getLeadSheet.mockReset().mockResolvedValue({ data: { name: "Founders list" }, error: null });
  campaigns.get.mockReset().mockResolvedValue({ data: { id: "C1", name: "Q4 founders" }, error: null });
  campaigns.list.mockReset().mockResolvedValue({ data: [], error: null });
  convo.getMessages.mockReset().mockResolvedValue({ data: { items: [] }, error: null });
  email.threads.mockReset().mockResolvedValue({ threads: [thread()], next_cursor: null });
});
afterEach(() => cleanup());

describe("the full record of a person", () => {
  it("shows every section the drawer has, with the data the person has", async () => {
    renderPage();
    expect(await screen.findByRole("heading", { level: 1, name: "Maria Soto" })).toBeTruthy();
    const record = await screen.findByTestId("person-record");
    // Outreach: the lead block with campaign, status, counters and the score
    await within(record).findByLabelText("Lead in Q4 founders");
    expect(within(record).getByText("Messages sent")).toBeTruthy();
    expect(record.textContent).toContain("Founders list");
    await waitFor(() => expect(screen.getAllByText(/Score 45\/100/).length).toBeGreaterThan(0));
    // Meetings (by person and lead), email threads, CRM details, deals, timeline
    expect(within(record).getByTestId("meetings-stub").textContent).toBe("person:p1 lead:L1");
    expect(await within(record).findByText("Intro call next week")).toBeTruthy();
    expect(within(record).getByText("Needs reply")).toBeTruthy();
    expect(within(record).getByTestId("details-stub")).toBeTruthy();
    expect(within(record).getByText("Retainer")).toBeTruthy();
    // Profile: LinkedIn experience and skills from the lead's full record, identifiers
    expect(await within(record).findByText("Founder")).toBeTruthy();
    expect(within(record).getByText("Brand strategy")).toBeTruthy();
    expect(within(record).getByText("maria-soto")).toBeTruthy();
    // Actions for the owner
    expect(within(record).getByRole("button", { name: /Delete lead/ })).toBeTruthy();
    expect(within(record).getByRole("button", { name: /Ignore/ })).toBeTruthy();
    // the section links
    const nav = screen.getByRole("navigation", { name: "Sections" });
    expect(within(nav).getAllByRole("button").map((b) => b.textContent)).toEqual(["Outreach", "Meetings and notes", "Email", "CRM", "Profile", "Actions"]);
  });

  it("the lead block opens with Overview, Activity, Messages, Tasks and Notes, and the notes are the lead's own", async () => {
    const user = userEvent.setup();
    renderPage();
    const block = await screen.findByLabelText("Lead in Q4 founders");
    await user.click(within(block).getByRole("tab", { name: "Notes" }));
    await waitFor(() => expect((within(block).getByLabelText("Your notes") as HTMLTextAreaElement).value).toBe("Met at SaaStr"));
    await user.click(within(block).getByRole("tab", { name: "Tasks" }));
    expect(within(block).getByTestId("tasks-stub").textContent).toBe("lead:L1");
    await user.click(within(block).getByRole("tab", { name: "Messages" }));
    expect(await within(block).findByText("No conversation with this lead yet.")).toBeTruthy();
    await user.click(within(block).getByRole("tab", { name: "Activity" }));
    expect(within(block).getByText("Added to the list")).toBeTruthy();
    expect(within(block).getAllByText("Replied").length).toBeGreaterThan(0);
  });

  it("a failing section says so and the rest still render: email, score, timeline", async () => {
    email.threads.mockRejectedValue(new ApiError("Mailbox service unavailable", 503, "unavailable"));
    leads.getScoreDetails.mockResolvedValue({ data: null, error: { message: "Score service down" } });
    crm.timeline.mockRejectedValue(new ApiError("Timeline failed", 500, "boom"));
    renderPage();
    const record = await screen.findByTestId("person-record");
    expect(await within(record).findByText(/Mailbox service unavailable/)).toBeTruthy();
    expect(within(record).getAllByRole("button", { name: "Retry" }).length).toBeGreaterThan(0);
    expect(await within(record).findByText(/The score breakdown did not load: Score service down/)).toBeTruthy();
    expect(await within(record).findByText("Could not load the timeline.")).toBeTruthy();
    // everything else is intact
    expect(within(record).getByLabelText("Lead in Q4 founders")).toBeTruthy();
    expect(within(record).getByText("Retainer")).toBeTruthy();
  });

  it("an honest empty state for email, and a person with no lead still has meetings and email but no Outreach or Actions", async () => {
    email.threads.mockResolvedValue({ threads: [], next_cursor: null });
    crm.getPerson.mockResolvedValue(person({ outreach: null, leads: [], lead_count: 0 }));
    renderPage();
    const record = await screen.findByTestId("person-record");
    expect(await within(record).findByTestId("email-empty")).toBeTruthy();
    expect(within(record).getByTestId("meetings-stub").textContent).toBe("person:p1 lead:-");
    expect(within(record).queryByRole("heading", { name: "Outreach" })).toBeNull();
    expect(within(record).queryByRole("heading", { name: "Actions" })).toBeNull();
    expect(within(record).getByText("Retainer")).toBeTruthy();
  });

  it("email is asked by person and by lead, and one thread linked both ways shows once", async () => {
    email.threads.mockImplementation(async (params: any) => ({ threads: [thread({ lead_id: params.lead_id ?? null })], next_cursor: null }));
    renderPage();
    await screen.findByText("Intro call next week");
    expect(email.threads.mock.calls.map((c) => c[0])).toEqual(expect.arrayContaining([expect.objectContaining({ person_id: "p1", folder: "all" }), expect.objectContaining({ lead_id: "L1", folder: "all" })]));
    expect(screen.getAllByText("Intro call next week")).toHaveLength(1);
  });

  it("a viewer sees the record but no lead actions", async () => {
    role.value = "viewer";
    renderPage();
    const record = await screen.findByTestId("person-record");
    await within(record).findByLabelText("Lead in Q4 founders");
    expect(within(record).queryByRole("button", { name: /Delete lead/ })).toBeNull();
    expect(within(record).queryByRole("heading", { name: "Actions" })).toBeNull();
  });

  it("a person that does not exist says so; any other failure offers Retry", async () => {
    crm.getPerson.mockRejectedValueOnce(new ApiError("not found", 404, "not_found"));
    renderPage("nope");
    expect(await screen.findByText("This person was not found")).toBeTruthy();
    cleanup();
    crm.getPerson.mockRejectedValueOnce(new ApiError("The database is busy", 500, "boom"));
    renderPage();
    expect(await screen.findByText("Could not load this person")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });
});
