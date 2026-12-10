import { describe, expect, it, vi } from "vitest";

vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1", workspace: { id: "ws-1" } }) }));
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { PlaybookActionCard, toNoteAction } from "../PlaybookActionCard";
import { SourceQuote } from "../RuleReview";
import { AUTONOMY_HELP, DEAL_OR_MEETING_TRIGGERS, STEP_INFO, TRIGGER_GROUPS, VARIABLES, relTime, ruleToBody, splitMinutes, stepLabel, toMinutes } from "../format";
import type { PlaybookAction, Rule } from "@/lib/api/playbooks-api";

const html = (node: ReactNode) => renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>);

const action = (over: Partial<PlaybookAction> = {}): PlaybookAction => ({
  id: "a1", run_id: "r1", playbook_id: "p1", playbook_name: "After a meeting", rule_id: "ru1", rule_title: "Recap draft", trigger: "meeting_held_positive", trigger_label: "A meeting went well", kind: "followup_message_draft", label: "Draft a message",
  status: "proposed", autonomy: "suggest", title: "Email draft for Anna Keller", payload: { channel: "email", to: "anna@example.com", subject: "Thanks", body: "Hi Anna, thank you for your time today." }, evidence: {}, flags: [],
  lead_id: "l1", person_id: "pe1", deal_id: null, booking_id: "b1", subject: { lead_name: "Anna Keller", person_name: null, deal_title: null }, edited: false, decided_by: null, decided_at: null, executed_at: null, executed_ref: null,
  ledger_action_id: null, undoable: false, undone: false, error: null, expires_at: null, created_at: null, ...over,
});
const rule = (over: Partial<Rule> = {}): Rule => ({
  id: "ru1", position: 0, title: "Rebook", trigger: "meeting_no_show", trigger_label: "Nobody showed up", when: "Runs when a meeting is marked as a no-show.", conditions: {}, conditions_text: [], actions: [{ kind: "create_task", title: "Rebook" }], actions_text: ["Create the task"],
  autonomy: "suggest", autonomy_text: "", cooldown_hours: 24, max_per_lead_per_week: 3, delay_minutes: 240, delay_text: "4 hours after the no-show", enabled: true, review_state: "accepted", runs_alone: false, who_approves: "A member or admin, one click per step",
  source: { doc_id: "d1", doc_title: "After the call", doc_version: 2, chunk_index: 0, quote: "wait four hours and offer a new time" }, sop_changed: false, sop_removed: false, ...over,
});

describe("a suggested step is the meeting note card", () => {
  it("maps every playbook step kind to the executor kind the card knows, and keeps the payload as it is", () => {
    const kinds = { create_task: "task", followup_message_draft: "followup_message", crm_update: "crm_update", next_meeting_proposal: "next_meeting", create_quote_doc: "quotation", sop_suggestion: "sop_update", memory_proposal: "memory" } as const;
    for (const [k, v] of Object.entries(kinds)) expect(toNoteAction(action({ kind: k as any })).kind).toBe(v);
    expect(Object.keys(kinds).sort()).toEqual(Object.keys(STEP_INFO).sort());
    const n = toNoteAction(action());
    expect(n.payload.to).toBe("anna@example.com");
    expect(n.evidence).toEqual([]);
  });
  it("an approved step shows as waiting, an expired one as skipped", () => {
    expect(toNoteAction(action({ status: "approved" })).status).toBe("proposed");
    expect(toNoteAction(action({ status: "expired" })).status).toBe("skipped");
  });
  it("renders the card with the draft text, 'never sent' wording, why it was proposed, and the approve, edit and skip buttons", () => {
    const out = html(<ul><PlaybookActionCard a={action()} canWrite showSubject /></ul>);
    expect(out).toContain("Email draft for Anna Keller");
    expect(out).toContain("Hi Anna, thank you for your time today.");
    expect(out).toContain("A draft only. It is never sent for you.");
    expect(out).toContain("A meeting went well");
    expect(out).toContain("After a meeting");
    expect(out).toContain("For Anna Keller");
    expect(out).toContain("Save as draft");
    expect(out).toContain("Skip");
    expect(out).not.toContain("From the call");
  });
  it("a viewer gets no approve, edit or skip", () => {
    const out = html(<ul><PlaybookActionCard a={action()} canWrite={false} /></ul>);
    expect(out).not.toContain("Save as draft");
    expect(out).not.toContain(">Skip<");
  });
  it("a message with no channel can only be copied, a flagged amount needs the tick, a task says who it is assigned to", () => {
    const copy = html(<ul><PlaybookActionCard a={action({ payload: { channel: "copy", subject: null, body: "Hi Anna, thank you for your time today." }, flags: [{ code: "no_channel", severity: "info", message: "There is no confirmed email and no LinkedIn chat." }] })} canWrite /></ul>);
    expect(copy).toContain("Copy text");
    expect(copy).not.toContain("Save as draft");
    const flagged = html(<ul><PlaybookActionCard a={action({ flags: [{ code: "unverified_amounts", severity: "check", message: "This mentions an amount that is not one of your quotable pricing items.", items: ["$1"] }] })} canWrite /></ul>);
    expect(flagged).toContain("I have checked this");
    expect(flagged).toContain("$1");
    const task = html(<ul><PlaybookActionCard a={action({ kind: "create_task", payload: { title: "Call Anna", due_at: "2026-11-05T17:00:00.000Z", assignee_user_id: "u1" }, title: "Call Anna" })} canWrite /></ul>);
    expect(task).toContain("Assigned to the owner of the record");
    expect(task).toContain("Create task");
  });
  it("a done step offers Undo only when the ledger says it can be undone", () => {
    const done = html(<ul><PlaybookActionCard a={action({ status: "executed", executed_ref: { type: "email_draft", id: "d1" }, undoable: true })} canWrite /></ul>);
    expect(done).toContain("Undo");
    expect(done).toContain("Open your inbox");
    const noUndo = html(<ul><PlaybookActionCard a={action({ status: "executed", executed_ref: { type: "email_draft", id: "d1" }, undoable: false })} canWrite /></ul>);
    expect(noUndo).not.toContain("Undo");
  });
});

describe("where a rule came from", () => {
  it("shows the SOP quote with its document and version, and says when the SOP changed or is gone", () => {
    const ok = html(<SourceQuote rule={rule()} />);
    expect(ok).toContain("wait four hours and offer a new time");
    expect(ok).toContain("After the call");
    expect(ok).toContain("version 2");
    expect(ok).not.toContain("SOP changed");
    expect(html(<SourceQuote rule={rule({ sop_changed: true })} />)).toContain("SOP changed since this rule was made");
    expect(html(<SourceQuote rule={rule({ sop_changed: true, sop_removed: true })} />)).toContain("SOP removed");
    expect(html(<SourceQuote rule={rule({ source: null })} />)).toBe("");
  });
});

describe("the helpers of the rule editor", () => {
  it("lists every trigger the server knows once, and the ones that can move a deal", () => {
    const ids = TRIGGER_GROUPS.flatMap((g) => g.items.map((i) => i.id)).sort();
    expect(ids).toEqual(["brain_check_high", "deal_lost", "deal_stage_changed", "deal_stalled", "deal_won", "lead_interested", "lead_replied", "meeting_booked", "meeting_held_negative", "meeting_held_positive", "meeting_no_show", "meeting_reminder_due", "quote_created"]);
    expect(DEAL_OR_MEETING_TRIGGERS).not.toContain("lead_replied");
    expect(DEAL_OR_MEETING_TRIGGERS).toContain("deal_won");
  });
  it("shows a delay in the unit a person thinks in and converts back", () => {
    expect(splitMinutes(240)).toEqual({ n: 4, unit: "hours" });
    expect(splitMinutes(2880)).toEqual({ n: 2, unit: "days" });
    expect(splitMinutes(45)).toEqual({ n: 45, unit: "minutes" });
    expect(splitMinutes(0)).toEqual({ n: 0, unit: "minutes" });
    for (const m of [0, 5, 45, 60, 240, 1440, 2880]) { const s = splitMinutes(m); expect(toMinutes(s.n, s.unit)).toBe(m); }
  });
  it("says when something last happened in words, and Never for nothing", () => {
    const now = Date.parse("2026-11-02T12:00:00Z");
    expect(relTime(null)).toBe("Never");
    expect(relTime("2026-11-02T11:59:40Z", now)).toBe("Just now");
    expect(relTime("2026-11-02T11:15:00Z", now)).toBe("45 min ago");
    expect(relTime("2026-11-02T09:00:00Z", now)).toBe("3 hours ago");
    expect(relTime("2026-10-30T12:00:00Z", now)).toBe("3 days ago");
  });
  it("the placeholder list is the one the server accepts, labels are plain, and no copy uses an em dash", () => {
    expect(VARIABLES.map((v) => v.id).sort()).toEqual(["company", "days_silent", "deal_title", "first_name", "full_name", "meeting_date", "meeting_time", "meeting_type", "owner_first_name", "stage_name"]);
    expect(Object.values(AUTONOMY_HELP).join(" ")).not.toMatch(/[—–]/);
    expect(JSON.stringify(TRIGGER_GROUPS)).not.toMatch(/[—–]/);
    expect(JSON.stringify(STEP_INFO, (_k, v) => (typeof v === "function" || typeof v === "object" && v?.$$typeof ? undefined : v))).not.toMatch(/[—–]/);
  });
  it("labels a CRM step by what it changes and round trips a rule to the body the server takes", () => {
    expect(stepLabel({ kind: "crm_update", op: "stage", stage_name: "Proposal" })).toBe("Move the deal to a stage");
    expect(stepLabel({ kind: "create_task", title: "t" })).toBe("Create a task");
    const body = ruleToBody(rule());
    expect(Object.keys(body).sort()).toEqual(["actions", "autonomy", "conditions", "cooldown_hours", "delay_minutes", "enabled", "max_per_lead_per_week", "title", "trigger"]);
  });
});
