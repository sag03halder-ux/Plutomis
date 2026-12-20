import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { ReactNode } from "react";
import { DiffView } from "../DiffView";
import { ProposalCard } from "../ProposalCard";
import { ExperimentCard, verdict } from "../ExperimentCard";
import { RateTrend } from "../TrendChart";
import type { Comparison, Experiment, Proposal, RateBlock } from "@/lib/api/learning-api";

const html = (node: ReactNode) => renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>);
const noop = () => undefined;

const proposal = (over: Partial<Proposal> = {}): Proposal => ({
  id: "p1", kind: "new_faq", kind_label: "New FAQ", title: "Add an answer about the free pilot", rationale: "Asked 4 times.", status: "proposed", source: "weekly", target: { type: "bot_knowledge", id: null, label: "Do you offer a free pilot?" },
  diff: { item_kind: "faq", title: "Do you offer a free pilot?", body: "We start from a small pilot." }, lines: [{ op: "add", text: "Question: Do you offer a free pilot?" }, { op: "add", text: "Answer: We start from a small pilot." }],
  signals: [{ id: "s1", kind: "question", summary: "Do you offer a free pilot?", count: 4 }], evidence_total: 4, decided_by: null, decided_at: null, applied_ref: { type: null, id: null }, ledger_action_id: null, undoable: false,
  experiment_id: null, note: null, created_at: null, open_url: "/bot", ...over,
});
const card = (p: Proposal, o: { canAccept?: boolean; canDismiss?: boolean } = {}) => html(<ProposalCard p={p} canAccept={o.canAccept ?? true} canDismiss={o.canDismiss ?? true} busy={false} onAccept={noop} onDismiss={noop} />);

describe("DiffView", () => {
  it("marks added and removed lines with words for screen readers, not colour alone", () => {
    const out = html(<DiffView label="Change" lines={[{ op: "del", text: "old text" }, { op: "add", text: "new text" }, { op: "same", text: "kept" }]} />);
    expect(out).toContain("Removed: ");
    expect(out).toContain("Added: ");
    expect(out).toContain("old text");
    expect(out).toContain("new text");
    expect(out).toContain('aria-label="Change"');
  });
  it("collapses a long unchanged run and says how many lines were left out", () => {
    const same = Array.from({ length: 12 }, (_, i) => ({ op: "same" as const, text: `line ${i}` }));
    const out = html(<DiffView label="x" lines={[...same, { op: "add", text: "added" }]} />);
    expect(out).toContain("8 unchanged lines");
    expect(out).not.toContain("line 5");
  });
});

describe("ProposalCard", () => {
  it("shows the kind, where it goes, the exact change, why with counts, and both buttons for an admin", () => {
    const out = card(proposal());
    expect(out).toContain("New FAQ");
    expect(out).toContain("Waiting for you");
    expect(out).toContain("Question: Do you offer a free pilot?");
    expect(out).toContain("4 times");
    expect(out).toContain("switched off");
    expect(out).toContain("Names, emails, links and numbers were removed");
    expect(out).toContain("Accept");
    expect(out).toContain("Dismiss");
  });
  it("a member can dismiss but the Accept button is disabled and says who accepts", () => {
    const out = card(proposal(), { canAccept: false });
    expect(out).toMatch(/<button[^>]*disabled[^>]*>(?:(?!<\/button>).)*Accept/s);
    expect(out).toContain("An admin or owner accepts");
  });
  it("a viewer cannot dismiss either", () => {
    expect(card(proposal(), { canAccept: false, canDismiss: false })).toMatch(/<button[^>]*disabled[^>]*>(?:(?!<\/button>).)*Dismiss/s);
  });
  it("a rule tweak shows the old and new value, an SOP edit links to the document, a decided proposal has no accept button", () => {
    const rule = card(proposal({ kind: "playbook_rule_tweak", kind_label: "Playbook rule change", diff: { field: "delay_minutes", before: 60, after: 180, unit: "minutes" }, lines: [] }));
    expect(rule).toContain("Wait before it runs");
    expect(rule).toContain("60 minutes");
    expect(rule).toContain("180 minutes");
    const sop = card(proposal({ kind: "sop_edit", kind_label: "SOP edit", open_url: "/docs/d1" }));
    expect(sop).toContain('href="/docs/d1"');
    expect(sop).toContain("The document is not edited until you accept");
    const done = card(proposal({ status: "accepted", decided_at: new Date().toISOString() }));
    expect(done).toContain("Accepted");
    expect(done).not.toMatch(/>Accept</);
  });
  it("a stale proposal says why and offers only Dismiss", () => {
    const out = card(proposal({ status: "stale", note: "The target changed after this was proposed" }));
    expect(out).toContain("Out of date");
    expect(out).toContain("The target changed after this was proposed");
    expect(out).not.toMatch(/<button[^>]*>(?:(?!<\/button>).)*Accept/s);
  });
});

const cmp = (over: Partial<Comparison> = {}): Comparison => ({
  state: "not_enough_data", min_sample: 100, a: { trials: 60, successes: 2, rate: 0.0333, ci: [0.01, 0.11], clamped: false }, b: { trials: 60, successes: 30, rate: 0.5, ci: [0.38, 0.62], clamped: false },
  diff: 0.4667, diff_ci: [0.3, 0.6], p_value: 0, leader: "B", winner: null, missing_trials: 40, notes: [], ...over,
});

describe("what an experiment is allowed to say", () => {
  it("under the minimum it says 'not enough data yet' and never names a winner, however big the gap", () => {
    const v = verdict(cmp(), "reply rate");
    expect(v.title).toBe("Not enough data yet");
    expect(v.detail).toContain("needs 40 more");
    expect(v.detail).not.toMatch(/did better/);
    expect(v.detail).toContain("Reply rate: B");
  });
  it("directional says it could be chance; a tie says the data cannot tell them apart; a winner is named with the range", () => {
    expect(verdict(cmp({ state: "directional", missing_trials: 0 }), "reply rate").title).toBe("Directional only");
    expect(verdict(cmp({ state: "no_clear_difference", missing_trials: 0, diff: 0.004, diff_ci: [-0.03, 0.04], leader: null }), "reply rate").title).toBe("No clear difference");
    const w = verdict(cmp({ state: "winner", winner: "B", missing_trials: 0 }), "reply rate");
    expect(w.title).toBe("B did better");
    expect(w.detail).toContain("95% range");
  });
  it("with no campaign on one arm there is nothing to compare", () => {
    expect(verdict(null, "reply rate").title).toBe("Nothing to compare yet");
  });
});

const experiment = (over: Partial<Experiment> = {}): Experiment => ({
  id: "e1", name: "Shorter ask", hypothesis: "A shorter ask gets more replies", status: "proposed", metric: "reply_rate", metric_label: "Reply rate", trials_label: "messages sent", successes_label: "replies", split_rule: "two_campaigns",
  min_sample: 100, stop_rule: "min_sample", source: "agent", ai_created: true, template_id: "t1", variant_template_id: null, variant_text: "Hi, a quick question?",
  arms: [
    { label: "A", template_id: "t1", template_name: "Intro", template_version: 2, text: "Hi, I wanted to ask about your team.", campaign_id: null, campaign_name: null, campaign_status: null, assigned_at: null, uses_text: null, trials: 0, successes: 0, rate: null, ci: null },
    { label: "B", template_id: null, template_name: null, template_version: null, text: "Hi, a quick question?", campaign_id: null, campaign_name: null, campaign_status: null, assigned_at: null, uses_text: null, trials: 0, successes: 0, rate: null, ci: null },
  ],
  comparison: null, result: null, adoption_proposal_id: null, created_at: null, started_at: null, concluded_at: null, next_step: "An admin sets up variant B as a template.", note: "These are the counters of each whole campaign.", ...over,
});
const expCard = (e: Experiment, o: { canAdmin?: boolean; canPropose?: boolean } = {}) => html(<ExperimentCard exp={e} canAdmin={o.canAdmin ?? true} canPropose={o.canPropose ?? true} busy={false} onSetup={noop} onAssign={noop} onStop={noop} onDismiss={noop} onAdopt={noop} />);

describe("ExperimentCard", () => {
  it("a proposed experiment says it was suggested by Pluto and offers the admin step", () => {
    const out = expCard(experiment());
    expect(out).toContain("Suggested by Pluto");
    expect(out).toContain("Set up the variants");
    expect(out).toContain("Reply rate");
  });
  it("a member sees who sets it up instead of the button", () => {
    const out = expCard(experiment(), { canAdmin: false });
    expect(out).toContain("An admin or owner sets up the variants");
    expect(out).not.toContain("Set up the variants</button>");
  });
  it("a running experiment shows both counts, the progress to the minimum and the honest verdict", () => {
    const e = experiment({
      status: "running", comparison: cmp(),
      arms: experiment().arms.map((a, i) => ({ ...a, campaign_id: `c${i}`, campaign_name: `Camp ${a.label}`, uses_text: true, trials: 60, successes: i === 0 ? 2 : 30, rate: i === 0 ? 0.0333 : 0.5, ci: [0.01, 0.11] as [number, number] })),
    });
    const out = expCard(e);
    expect(out).toContain("60 of 100 attempts needed");
    expect(out).toContain("Not enough data yet");
    expect(out).toContain("Stop without a result");
    expect(out).not.toContain("did better");
  });
  it("a concluded winner offers to propose adopting it; after that it points to Proposals", () => {
    const e = experiment({ status: "concluded", comparison: cmp({ state: "winner", winner: "B", missing_trials: 0 }) });
    expect(expCard(e)).toContain("Propose adopting the result");
    expect(expCard({ ...e, adoption_proposal_id: "p9" })).toContain("A change was proposed");
  });
});

describe("RateTrend", () => {
  const empty: RateBlock = { enough_data: false, numerator: 0, denominator: 3, rate: null, points: [], note: "Not enough data yet: 3 sent drafts in this period, at least 10 are needed." };
  it("shows the honest sentence instead of a chart when the sample is too small", () => {
    const out = html(<RateTrend block={empty} label="Drafts edited" />);
    expect(out).toContain("Not enough data yet: 3 sent drafts");
    expect(out).not.toContain("Show table");
  });
});
