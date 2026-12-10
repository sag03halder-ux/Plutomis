import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { BLOCK_RENDERERS, UI_RENDERERS, renderBlock, renderUi, type RenderEnv } from "../cards/registry";
import type { AgentUi, UiBlock } from "@/lib/api/agent-api";

const env: RenderEnv = { busy: false, onAsk: () => undefined, proposalStatus: () => "pending", onApply: () => undefined, onDismiss: () => undefined, actions: { state: () => undefined, onConfirm: () => undefined, onDecline: () => undefined, onUndo: () => undefined, onRemember: () => undefined } };
const draw = (b: UiBlock) => renderToStaticMarkup(<MemoryRouter>{renderBlock(b, env)}</MemoryRouter>);

describe("generative UI registry", () => {
  it("has a renderer for every block kind and every card type the server can send", () => {
    expect(Object.keys(BLOCK_RENDERERS).sort()).toEqual(["briefing", "checklist", "findings", "funnel", "generic", "list", "metrics", "question", "quiet", "record", "segments", "slots"]);
    expect(Object.keys(UI_RENDERERS).sort()).toEqual(["action_card", "block", "confirm_card", "memory_proposal", "memory_used", "open_screen", "plan_card", "post_draft", "post_list", "proposal", "setup_summary", "trend_detail", "trend_list"]);
  });
  it("skips an unknown card type or block kind instead of drawing raw data", () => {
    expect(renderUi({ type: "from_the_future", data: { secret: "<b>x</b>" } } as unknown as AgentUi, env)).toBeNull();
    expect(renderBlock({ kind: "hologram", title: "x" } as unknown as UiBlock, env)).toBeNull();
  });
  it("draws a list as rows with links, badges and a toggle for long lists", () => {
    const out = draw({ kind: "list", title: "Campaigns", entity: "campaign", items: Array.from({ length: 8 }, (_, i) => ({ title: `Campaign ${i}`, badge: { label: "Active", tone: "good" as const }, meta: ["12 leads"], href: `/campaigndetails?id=c${i}` })) });
    expect(out).toContain("Campaign 0");
    expect(out).toContain('href="/campaigndetails?id=c0"');
    expect(out).not.toContain("Campaign 7"); // collapsed past five rows
    expect(out).toContain("Show all 8 rows");
  });
  it("draws text as text: markup in a record name stays inert", () => {
    const out = draw({ kind: "record", title: "<img src=x onerror=alert(1)>", entity: "person", fields: [{ label: "Email", value: "a@b.co" }] });
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;img");
  });
  it("draws a funnel with stage bars and a template-style record with checks", () => {
    const funnel = draw({ kind: "funnel", title: "Funnel", stages: [{ label: "Sent", count: 100 }, { label: "Accepted", count: 30, step_pct: 30 }], findings: [{ severity: "high", title: "Few accept" }] });
    expect(funnel).toContain("Funnel stages");
    expect(funnel).toContain("30% of previous");
    expect(funnel).toContain("High priority: ");
    const rec = draw({ kind: "record", title: "Intro", entity: "template", fields: [], checks: [{ label: "Has a variable fallback", ok: true }, { label: "Under 300 characters", ok: false, hint: "It is 340." }] });
    expect(rec).toContain("Passed");
    expect(rec).toContain("Needs attention");
  });
  it("draws a checklist with a progress bar, free times as buttons and segments with an accept button", () => {
    expect(draw({ kind: "checklist", title: "Setup score", score: 62, done: 5, total: 8, items: [{ label: "Account connected", ok: true }, { label: "Add a SOP", ok: false, hint: "Why it matters", href: "/docs" }] })).toContain('role="progressbar"');
    const slots = draw({ kind: "slots", title: "Free times", timezone: "Europe/Berlin", slots: [{ starts_at: "2026-11-03T09:00:00Z", ends_at: "2026-11-03T09:30:00Z", label: "Tue 3 Nov, 10:00" }] });
    expect(slots).toContain("Tue 3 Nov, 10:00");
    expect(slots).toContain("You confirm it before anything is booked");
    const seg = draw({ kind: "segments", title: "Audience segments", segments: [{ name: "Senior in Software", titles: ["CTO"], industries: ["Software"], company_sizes: [] }] });
    expect(seg).toContain("Add to profile");
    expect(seg).toContain("CTO");
  });
  it("draws briefing, findings, metrics and the generic fallback", () => {
    expect(draw({ kind: "briefing", title: "Today's briefing", summary: "Two things.", items: [{ title: "Answer Anna", href: "/inbox" }] })).toContain("Answer Anna");
    expect(draw({ kind: "findings", title: "Alerts", items: [], empty: "Nothing needs your attention right now." })).toContain("Nothing needs your attention");
    expect(draw({ kind: "metrics", title: "Campaign", items: [{ label: "Leads", value: "120", hint: "31%" }] })).toContain("120");
    expect(draw({ kind: "generic", title: "Keyword ideas", fields: [{ label: "Count", value: "4" }], href: "/content-automation" })).toContain("Keyword ideas");
  });
});
