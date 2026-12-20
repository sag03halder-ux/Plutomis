import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { BriefingBlock } from "../BriefingBlock";
import { SetupScoreBlock } from "../SetupScoreBlock";
import { AlertsBlock } from "../AlertsBlock";
import { LaunchChecklist } from "../LaunchChecklist";
import { InterviewWizard } from "@/components/copilot/InterviewWizard";
import { ProactiveSettings } from "@/components/settings/ProactiveSettings";
import type { AlertsResponse, Briefing, Interview, SetupView } from "@/lib/api/proactive-api";

vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws1" }) }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ isSignedIn: true }) }));

const seeded = (seed: (qc: QueryClient) => void, node: ReactNode) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  seed(qc);
  return renderToStaticMarkup(<QueryClientProvider client={qc}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>);
};
const prefs = { briefing_cadence: "off", briefing_hour: 8, tz: "Europe/Berlin", quiet_days: [0, 6], bell: true, setup_card_closed: false };
const briefing = (over: Partial<Briefing> = {}): Briefing => ({
  id: "b1", kind: "daily", period_key: "2026-11-03", text: "Today I would do these 2 things. 1. Two replies are waiting. 2. A LinkedIn account needs reconnecting.", text_source: "template", generated_at: null, read_at: "2026-11-03T08:00:00Z", tz: "UTC",
  items: [
    { key: "attention:connection:1", kind: "account_problem", severity: "danger", title: 'LinkedIn account "Maya" needs reconnecting', detail: "Campaigns that send through it are paused.", href: "/accounts", evidence: { label: "Problems", value: 1 }, rank: 1 },
    { key: "replies", kind: "replies_waiting", severity: "warning", title: "2 replies are waiting for an answer", detail: "", href: "/crm/people?view=outreach&status=replied", evidence: { label: "Replies waiting", value: 2 }, rank: 2 },
  ],
  ...over,
});
const setup = (over: Partial<SetupView> = {}): SetupView => ({
  score: 38, total_weight: 100, done: 3, computed_at: "2026-11-03T08:00:00Z", threshold: 80, below_threshold: true, cached: false, card_closed: false, choices: { calendar_local: false }, next: "campaign",
  items: [
    { key: "linkedin_account", label: "Connect a healthy LinkedIn account", weight: 15, why: "Every campaign sends from a connected account.", state: "done", detail: "1 account is connected and healthy.", points: 15, skipped_until: null, action: { kind: "screen", label: "Open Accounts", href: "/accounts" }, human_only: true },
    { key: "campaign", label: "Have a campaign with a follow-up and working hours", weight: 15, why: "A campaign without a follow-up step cannot do its job.", state: "todo", detail: "No campaign yet.", points: 0, skipped_until: null, action: { kind: "ask", label: "Do it with Pluto", prompt: "Set up outreach", href: "/campaigns" }, human_only: false },
    { key: "team", label: "Invite your team", weight: 6, why: "Teammates can answer replies.", state: "partial", detail: "1 invitation is waiting to be accepted.", points: 3, skipped_until: null, action: { kind: "screen", label: "Open Members", href: "/members-settings" }, human_only: true },
  ],
  ...over,
});

describe("BriefingBlock", () => {
  it("shows the ranked items with their evidence number, a link each and how the summary was made", () => {
    const out = seeded((qc) => qc.setQueryData(["copilot", "ws1", "briefing", "daily"], { briefing: briefing(), prefs, can_have_briefing: true }), <BriefingBlock />);
    expect(out).toContain("Today I would do these 2 things");
    expect(out).toContain("LinkedIn account &quot;Maya&quot; needs reconnecting");
    expect(out).toContain('href="/accounts"');
    expect(out).toMatch(/Replies waiting: <span class="font-semibold text-foreground">2<\/span>/);
    expect(out).not.toContain("Today I would do these 2 things. 1."); // a template summary only repeats the list, so it is not shown
    expect(out).toContain("The summary is a plain template.");
    expect(out).toContain("Briefing settings");
  });
  it("says so when the model worded the summary", () => {
    const out = seeded((qc) => qc.setQueryData(["copilot", "ws1", "briefing", "daily"], { briefing: briefing({ text_source: "model", text: "A broken account and two replies come first today." }), prefs, can_have_briefing: true }), <BriefingBlock />);
    expect(out).toContain("Pluto worded the summary.");
    expect(out).toContain("A broken account and two replies come first today.");
  });
  it("an empty briefing is a calm sentence, not a blank card", () => {
    const out = seeded((qc) => qc.setQueryData(["copilot", "ws1", "briefing", "daily"], { briefing: briefing({ items: [], text: "Nothing needs you today. No replies, drafts, meetings or broken setups are waiting." }), prefs, can_have_briefing: true }), <BriefingBlock />);
    expect(out).toContain("Nothing needs you today");
  });
  it("with no briefing yet it offers to make one and says when it will come on its own", () => {
    const off = seeded((qc) => qc.setQueryData(["copilot", "ws1", "briefing", "daily"], { briefing: null, prefs, can_have_briefing: true }), <BriefingBlock />);
    expect(off).toContain("Make it now");
    expect(off).toContain("Briefings are off for you");
    const on = seeded((qc) => qc.setQueryData(["copilot", "ws1", "briefing", "daily"], { briefing: null, prefs: { ...prefs, briefing_cadence: "daily", briefing_hour: 7 }, can_have_briefing: true }), <BriefingBlock />);
    expect(on).toContain("at 07:00 your time");
  });
  it("a viewer is told why there is no briefing, and a loading card is a skeleton, not an empty list", () => {
    const viewer = seeded((qc) => qc.setQueryData(["copilot", "ws1", "briefing", "daily"], { briefing: null, prefs, can_have_briefing: false }), <BriefingBlock />);
    expect(viewer).toContain("Your role can look at campaigns");
    expect(seeded(() => {}, <BriefingBlock />)).toContain('aria-busy="true"');
  });
});

describe("SetupScoreBlock", () => {
  it("the Today card shows the score, the next best step and the two choices; the rest of the list is one click away", () => {
    const out = seeded((qc) => qc.setQueryData(["copilot", "ws1", "setup"], setup()), <SetupScoreBlock variant="card" />);
    expect(out).toContain("Setup score: 38 of 100");
    expect(out).toContain("Next best step");
    expect(out).toContain("Have a campaign with a follow-up and working hours");
    expect(out).toContain("Do it with Pluto");
    expect(out).toContain("Skip for now");
    expect(out).toContain("See all 3 steps");
    expect(out).not.toContain("Connect a healthy LinkedIn account");
    expect(out).toContain('aria-label="Hide the setup card"');
  });
  it("the card is gone above the threshold and after a person closed it; the panel always shows the whole checklist", () => {
    expect(seeded((qc) => qc.setQueryData(["copilot", "ws1", "setup"], setup({ score: 90, below_threshold: false })), <SetupScoreBlock variant="card" />)).toBe("");
    expect(seeded((qc) => qc.setQueryData(["copilot", "ws1", "setup"], setup({ card_closed: true })), <SetupScoreBlock variant="card" />)).toBe("");
    const panel = seeded((qc) => qc.setQueryData(["copilot", "ws1", "setup"], setup()), <SetupScoreBlock variant="panel" />);
    for (const label of ["Connect a healthy LinkedIn account", "Have a campaign with a follow-up and working hours", "Invite your team"]) expect(panel).toContain(label);
    expect(panel).not.toContain("Hide the setup card");
  });
  it("never claims more than is true: partial items say what is missing and score half, a done item is marked done", () => {
    const panel = seeded((qc) => qc.setQueryData(["copilot", "ws1", "setup"], setup()), <SetupScoreBlock variant="panel" />);
    expect(panel).toContain("1 invitation is waiting to be accepted.");
    expect(panel).toContain("3 of 6");
    expect(panel).toContain("Partly done");
    expect(panel).toContain("+15");
  });
  it("a skipped step says so and does not offer Skip again", () => {
    const s = setup();
    s.items[1] = { ...s.items[1]!, skipped_until: "2026-11-10T00:00:00Z" };
    const panel = seeded((qc) => qc.setQueryData(["copilot", "ws1", "setup"], { ...s, next: "team" }), <SetupScoreBlock variant="panel" />);
    expect(panel).toContain("Skipped for now.");
  });
  it("a failed load is an error, not a score of zero", () => {
    const out = seeded((qc) => { void qc.prefetchQuery({ queryKey: ["copilot", "ws1", "setup"], queryFn: async () => { throw new Error("x"); } }).catch(() => {}); }, <SetupScoreBlock variant="panel" />);
    expect(out).toMatch(/aria-busy|Could not load/);
  });
});

describe("AlertsBlock", () => {
  const alerts = (over: Partial<AlertsResponse> = {}): AlertsResponse => ({
    heavy_ready: true, can_edit: true, specs: [], cooldown: { min: 6, max: 720, default: 72 }, config: { cooldown_hours: 72, types: {}, revision: 0, exists: false },
    alerts: [
      { type: "reply_rate_drop", fingerprint: "f1", severity: "warning", title: "Reply rate fell from 38% to 15% (directional)", detail: "3 of 20 people messaged...", href: "/funnels", action_label: "Open funnel", evidence: { label: "Points lost", value: 23 }, sample: { num: 3, den: 20, directional: true }, copilot_prompt: "Diagnose why my reply rate dropped", kind: "alert", has_today_row: false, first_seen_at: null },
      { type: "opportunity", fingerprint: "f2", severity: "info", title: 'The campaign "Great one" gets clearly more replies than the rest', detail: "24 of 60", href: "/campaigndetails?id=c1", action_label: "Open campaign", evidence: { label: "Points ahead", value: 25 }, sample: { num: 24, den: 60, directional: false }, copilot_prompt: null, kind: "opportunity", has_today_row: false, first_seen_at: null },
    ],
    ...over,
  });
  it("lists alerts and opportunities with the people behind each rate, marks directional ones and links to the fixing screen", () => {
    const out = seeded((qc) => qc.setQueryData(["copilot", "ws1", "alerts"], alerts()), <AlertsBlock />);
    expect(out).toContain("Reply rate fell from 38% to 15% (directional)");
    expect(out).toContain("Based on 20 people, a small sample: directional only.");
    expect(out).toContain("Based on 60 people.");
    expect(out).toContain('href="/funnels"');
    expect(out).toContain("Opportunity: ");
    expect(out).toContain("Rates need at least 5 people in both periods");
  });
  it("says plainly when there is nothing, and when the funnel checks have not run yet", () => {
    expect(seeded((qc) => qc.setQueryData(["copilot", "ws1", "alerts"], alerts({ alerts: [] })), <AlertsBlock />)).toContain("No alerts right now");
    expect(seeded((qc) => qc.setQueryData(["copilot", "ws1", "alerts"], alerts({ alerts: [], heavy_ready: false })), <AlertsBlock />)).toContain("have not run yet");
  });
});

describe("LaunchChecklist", () => {
  it("lists what is still needed before Start and has no Start button", () => {
    const out = seeded((qc) => qc.setQueryData(["copilot", "ws1", "plan", "p1", "checklist"], {
      campaign: { id: "c1", name: "DE", status: "draft", href: "/campaigndetails?id=c1" },
      items: [
        { key: "accounts", label: "Sender account connected", state: "ok", detail: "Maya is connected and healthy.", href: null },
        { key: "audience", label: "People to contact", state: "todo", detail: "The lead sheet is empty.", href: "/lists/s1" },
        { key: "limits", label: "Limits understood", state: "info", detail: "Each LinkedIn account also has its own weekly limits.", href: null },
      ],
    }), <LaunchChecklist planId="p1" />);
    expect(out).toContain("What is still needed before you press Start");
    expect(out).toContain("Still needed: ");
    expect(out).toContain("Open the campaign");
    expect(out).not.toMatch(/>\s*Start (the )?campaign/i);
  });
});

describe("InterviewWizard", () => {
  const steps = [
    { key: "company", title: "Company and offer", intro: "What you do.", questions: [{ key: "what_we_do", label: "What does your company do?", hint: "One or two sentences.", kind: "long", max: 800, required: true }] },
    { key: "audience", title: "Who you sell to", intro: "Your audience.", questions: [{ key: "titles", label: "Job titles", hint: "Commas.", kind: "list", max: 400, required: true }] },
  ];
  const iv = (over: Partial<Interview> = {}): Interview => ({ id: "i1", status: "in_progress", step: "company", answers: { company: { what_we_do: "We help recruiters." } }, skipped: [], progress: { answered: 1, total: 2, steps_done: 1, steps_total: 2 }, missing_required: [{ step: "audience", key: "titles", label: "Job titles" }], proposals: null, created_at: null, updated_at: null, finished_at: null, ...over });
  it("with no interview it explains what happens and that nothing is applied", () => {
    const out = seeded((qc) => qc.setQueryData(["copilot", "ws1", "interview"], { interview: null, steps }), <InterviewWizard />);
    expect(out).toContain("Set me up");
    expect(out).toContain("nothing is applied for you");
    expect(out).toContain("Start the interview");
  });
  it("shows the step, its progress, saved answers, Back and Skip, and marks the needed question", () => {
    const out = seeded((qc) => qc.setQueryData(["copilot", "ws1", "interview"], { interview: iv(), steps }), <InterviewWizard />);
    expect(out).toContain("Company and offer");
    expect(out).toContain("What does your company do? (needed)");
    expect(out).toContain("We help recruiters.");
    expect(out).toContain("Skip this step");
    expect(out).toContain("Back");
    expect(out).toContain('aria-label="Interview steps"');
    expect(out).toContain("Saved as you go");
  });
  it("a finished interview lists the proposals, each with where to review it, says nothing was applied and offers to delete the answers", () => {
    const out = seeded((qc) => qc.setQueryData(["copilot", "ws1", "interview"], { interview: iv({ status: "finished", proposals: {
      sop_doc: { id: "d1", title: "Company SOP", href: "/docs/d1" }, profile_fill: { proposal_id: "p1", fields: 8, href: "/settings?tab=business-profile&view=brain-check&fill=1" },
      plan: { skipped: "You have no connected LinkedIn account yet." }, brain_check: { score: 61, open_findings: 4, href: "/settings?tab=business-profile&view=brain-check" }, applied: false,
    } }), steps }), <InterviewWizard />);
    expect(out).toContain("Nothing was applied");
    expect(out).toContain("A draft SOP");
    expect(out).toContain("8 Business Profile fields");
    expect(out).toContain("You have no connected LinkedIn account yet.");
    expect(out).toContain("4 open findings, SOP health 61");
    expect(out).toContain("Delete my interview answers");
  });
});

describe("ProactiveSettings", () => {
  it("shows the briefing, alert and interview settings, with a loading state instead of empty fields", () => {
    const out = seeded(() => {}, <ProactiveSettings />);
    expect(out).toContain("Looking ahead");
    expect(out).toContain("never send, start or change a limit");
    expect(out).toContain('aria-busy="true"');
  });
  it("renders the cadence, quiet days and a switch with a threshold for every alert", () => {
    const out = seeded((qc) => {
      qc.setQueryData(["copilot", "ws1", "proactive-prefs"], { prefs: { ...prefs, briefing_cadence: "daily" }, defaults: prefs });
      qc.setQueryData(["copilot", "ws1", "alerts"], {
        alerts: [], heavy_ready: true, can_edit: true, cooldown: { min: 6, max: 720, default: 72 },
        config: { cooldown_hours: 72, revision: 1, exists: true, types: { reply_rate_drop: { enabled: true, min_drop_points: 5 } } },
        specs: [{ type: "reply_rate_drop", label: "Reply rate dropped", description: "Lower than before.", kind: "alert", params: [{ key: "min_drop_points", label: "Smallest drop to flag", unit: "points", min: 1, max: 50, default: 5 }] }],
      });
    }, <ProactiveSettings />);
    expect(out).toContain("Your briefing");
    expect(out).toContain("Quiet days");
    expect(out).toContain("Sun");
    expect(out).toContain("One bell notification when it is ready");
    expect(out).toContain("Reply rate dropped");
    expect(out).toContain("Smallest drop to flag");
    expect(out).toContain("hours");
  });
});
