import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { contextFromLocation } from "../page-context";
import { PlanCard } from "../PlanCard";
import { OpenScreenCard } from "../OpenScreenCard";
import { AiCreatedBadge } from "../AiCreatedBadge";
import { TOOL_LABEL } from "../tool-labels";
import type { Plan } from "@/lib/api/copilot-api";

vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws1" }) }));

const wrap = (node: ReactNode) => renderToStaticMarkup(
  <QueryClientProvider client={new QueryClient()}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>,
);

const plan = (over: Partial<Plan> = {}): Plan => ({
  id: "p1", title: "Outreach for heads of recruiting in Germany", summary: "A lead sheet and a campaign draft", status: "draft", risk: "medium", approval_mode: null, error: null,
  created_at: null, approved_at: null, started_at: null, finished_at: null, undone_at: null, counts: { total: 2, done: 0, failed: 0, approved: 0 }, can_undo: false, undone: false,
  steps: [
    { id: "s1", position: 1, kind: "create_lead_sheet", title: "Create the lead sheet", target: "Recruiting DE", risk: "medium", needs_ack: true, acknowledged: false, status: "pending", entity: null, open_url: null, error: null, action: null,
      preview: { creates: "Lead sheet Recruiting DE", changes: null, limits: ["Up to 300 leads"], will_not: ["Start the import"], details: [] } },
    { id: "s2", position: 2, kind: "create_campaign_draft", title: "Create the campaign draft", target: "DE", risk: "low", needs_ack: false, acknowledged: false, status: "pending", entity: null, open_url: null, error: null, action: null,
      preview: { creates: "Campaign draft DE", changes: null, limits: [], will_not: ["Start the campaign"], details: [] } },
  ],
  ...over,
});

describe("page context from the URL", () => {
  it("names the screen and the record the URL itself holds, never page text", () => {
    expect(contextFromLocation("/campaigndetails", "?id=abc123/audience")).toEqual({ page: "campaign", entity_type: "campaign", entity_id: "abc123" }); // ?id=<campaign>/<tab>
    expect(contextFromLocation("/campaigndetails", "?id=abc123")).toEqual({ page: "campaign", entity_type: "campaign", entity_id: "abc123" });
    expect(contextFromLocation("/lists/sheet-9", "")).toEqual({ page: "lead_sheet", entity_type: "lead_sheet", entity_id: "sheet-9" });
    expect(contextFromLocation("/docs/doc-1", "")).toEqual({ page: "doc", entity_type: "doc", entity_id: "doc-1" });
    expect(contextFromLocation("/crm/people/p-7", "")).toEqual({ page: "lead", entity_type: "person", entity_id: "p-7" });
    expect(contextFromLocation("/campaigns", "")).toEqual({ page: "campaigns" });
    expect(contextFromLocation("/settings", "?tab=copilot")).toEqual({ page: "settings" });
    expect(contextFromLocation("/somewhere/else", "")).toEqual({ page: "other" });
    expect(contextFromLocation("/docs/<script>", "")).toEqual({ page: "doc" });
  });
});

describe("PlanCard", () => {
  it("shows the steps with risk, what each creates, and waits for approval: nothing has run", () => {
    const out = wrap(<PlanCard planId="p1" initial={plan()} />);
    expect(out).toContain("Outreach for heads of recruiting in Germany");
    expect(out).toContain("1. Create the lead sheet");
    expect(out).toContain("Lead sheet Recruiting DE");
    expect(out).toContain("Medium risk");
    expect(out).toContain("Waiting for your approval. Nothing has run.");
    expect(out).toContain("Approve and run");
    expect(out).toContain("Step by step");
    expect(out).toContain("I accept the import size and limits of step 1"); // the LinkedIn import step is acknowledged on its own
    expect(out).toMatch(/Approve and run<\/button>/);
  });
  it("a running plan shows live progress and a stop button, not the approve buttons", () => {
    const out = wrap(<PlanCard planId="p1" initial={plan({ status: "running", counts: { total: 2, done: 1, failed: 0, approved: 1 }, steps: plan().steps.map((s, i) => ({ ...s, status: i === 0 ? "done" : "running" })) })} />);
    expect(out).toContain("1 of 2 steps done");
    expect(out).toContain('role="progressbar"');
    expect(out).toContain("Stop");
    expect(out).not.toContain("Approve and run");
  });
  it("a finished plan offers one batch Undo and says everything is a draft", () => {
    const out = wrap(<PlanCard planId="p1" initial={plan({ status: "done", can_undo: true, counts: { total: 2, done: 2, failed: 0, approved: 0 }, steps: plan().steps.map((s) => ({ ...s, status: "done", open_url: "/lists/x", action: { id: "a", status: "done", undoable: true } })) })} />);
    expect(out).toContain("Everything is a draft");
    expect(out).toContain("Undo whole plan");
    expect(out).toContain('href="/lists/x"');
  });
  it("a failed plan names the failed step and offers a retry", () => {
    const out = wrap(<PlanCard planId="p1" initial={plan({ status: "failed", error: "Step 1 failed: LinkedIn account not found", steps: plan().steps.map((s, i) => ({ ...s, status: i === 0 ? "failed" : "pending", error: i === 0 ? "LinkedIn account not found" : null })) })} />);
    expect(out).toContain("Step 1 failed: LinkedIn account not found");
    expect(out).toContain("Fix and retry");
  });
});

describe("show me and the badge", () => {
  it("the open-screen card only offers an in-app link", () => {
    expect(wrap(<OpenScreenCard data={{ href: "/campaigndetails?id=c1&changed=schedule", label: "DE outreach", highlight: ["schedule"] }} />)).toContain("Take me there");
    expect(wrap(<OpenScreenCard data={{ href: "https://evil.example/x", label: "x", highlight: [] }} />)).toBe("");
    expect(wrap(<OpenScreenCard data={{ href: "//evil.example/x", label: "x", highlight: [] }} />)).toBe("");
  });
  it("the badge renders nothing until the workspace's AI-created list says the object is marked", () => {
    expect(wrap(<AiCreatedBadge type="campaign" id="c1" />)).toBe("");
  });
  it("every tool Pluto can call has a plain label", () => {
    for (const t of ["create_lead_sheet", "create_campaign_draft", "update_campaign", "create_template", "propose_plan", "open_screen", "analyze_best_customers", "get_workspace_overview"]) expect(TOOL_LABEL[t], t).toBeTruthy();
  });
});
