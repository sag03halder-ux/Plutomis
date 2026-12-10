// @vitest-environment jsdom
/**
 * The plain-language pass on the content screens: "Write post" everywhere a post is created, signal scores in words, no hook formula codes
 * or model names, and the schedule dialog starting from the draft's own account and the workspace's time zone.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const api = vi.hoisted(() => ({ reschedule: vi.fn(async () => {}), approve: vi.fn(async () => "s1") }));
vi.mock("@/lib/api/trends-api", async (orig) => ({ ...(await orig<any>()), rescheduleGeneratedPost: api.reschedule, approveGeneratedPost: api.approve }));

import { ApproveDialog } from "@/components/posts/PostDialogs";
import { HookFormulaPicker } from "@/components/posts/HookFormulaPicker";
import { PostDetailSheet } from "@/components/posts/PostDetailSheet";
import { PostRow, type PostActions } from "@/components/posts/PostRow";
import { SignalBadge, TrendRow } from "@/components/trends/TrendRow";
import { toUnifiedPosts, type UnifiedPost } from "@/components/posts/post-model";

beforeEach(() => {
  (globalThis as any).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
  Element.prototype.scrollIntoView ??= () => {};
  (Element.prototype as any).hasPointerCapture ??= () => false;
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const accounts = [
  { id: "a1", name: "Maya Chen", status: "active", profile_picture_url: null },
  { id: "a2", name: "Jonas Keller", status: "active", profile_picture_url: null },
] as any[];

const aiPost = (over: Partial<UnifiedPost> = {}): UnifiedPost => ({
  ...toUnifiedPosts([{ id: "g1", workspace_id: "w", user_id: "u", trend_id: "t1", template_id: null, linkedin_account_id: "a2", content: "Forecasting is a finance problem.", content_html: null, prompt_used: null, post_type: "F10", primary_topic: "CFOs and forecasts", secondary_topics: null, model_used: "gpt-5.4-mini", generation_time_ms: 1, status: "review", scheduled_post_id: null, scheduled_for: null, published_at: null, rejection_reason: null, impressions: 0, reactions: 0, comments: 0, shares: 0, created_at: "2026-11-01T10:00:00Z", updated_at: "2026-11-01T10:00:00Z" } as any], [])[0],
  ...over,
});
const noop: PostActions = { onOpen: vi.fn(), onApprove: vi.fn(), onReject: vi.fn(), onRefine: vi.fn(), onEdit: vi.fn(), onCancel: vi.fn(), onDelete: vi.fn() };

describe("Approve & schedule", () => {
  it("starts on the draft's own account and the workspace time zone, and previews the real account name", () => {
    render(<ApproveDialog post={aiPost()} workspaceId="w" accounts={accounts} workspaceTimezone="Europe/Berlin" open onOpenChange={() => {}} onApproved={() => {}} />);
    expect(screen.getAllByText("Jonas Keller").length).toBeGreaterThan(0);
    expect(screen.queryByText("LinkedIn User")).toBeNull();
    expect(screen.getByText("Berlin (Europe/Berlin)")).toBeTruthy();
    expect(screen.queryByText("Select account...")).toBeNull();
  });
  it("without a saved workspace zone it keeps UTC", () => {
    render(<ApproveDialog post={aiPost()} workspaceId="w" accounts={accounts} open onOpenChange={() => {}} onApproved={() => {}} />);
    expect(screen.getAllByText("UTC").length).toBeGreaterThan(0);
  });
  it("in edit mode saves the new text of a scheduled AI post through the reschedule call", async () => {
    const post = aiPost({ status: "scheduled", scheduledPostId: "s1", scheduledFor: "2026-12-01T08:00:00Z", timezone: "Europe/Berlin", externalLink: "https://example.com/x" });
    const done = vi.fn();
    render(<ApproveDialog mode="edit" post={post} workspaceId="w" accounts={accounts} open onOpenChange={() => {}} onApproved={done} />);
    expect(screen.getByText("Edit scheduled post")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Post"), { target: { value: "A shorter version." } });
    fireEvent.click(screen.getByRole("button", { name: /Save changes/ }));
    await vi.waitFor(() => expect(done).toHaveBeenCalled());
    expect(api.reschedule).toHaveBeenCalledWith("g1", "w", expect.objectContaining({
      content: "A shorter version.",
      scheduled_for: undefined, // unchanged time is not sent again
      linkedin_account_id: undefined, // unchanged account is not sent again
      timezone: "Europe/Berlin",
      external_link: "https://example.com/x",
    }));
    expect(api.approve).not.toHaveBeenCalled();
  });
});

describe("Posts list and side panel", () => {
  it("a row shows no hook formula code or post type", () => {
    render(<PostRow post={aiPost()} accountName="Jonas Keller" actions={noop} />);
    expect(screen.queryByText(/Hook F10/)).toBeNull();
    expect(screen.queryByText(/^F10$/)).toBeNull();
  });
  it("a scheduled AI post row offers Edit", () => {
    const onEdit = vi.fn();
    const p = aiPost({ status: "scheduled", scheduledPostId: "s1", scheduledFor: "2026-12-01T08:00:00Z" });
    render(<PostRow post={p} accountName={null} actions={{ ...noop, onEdit }} />);
    fireEvent.click(screen.getByRole("button", { name: /Edit/ }));
    expect(onEdit).toHaveBeenCalledWith(p);
  });
  it("the side panel lists no Format or Model, and a scheduled AI post can be edited or cancelled there", () => {
    const p = aiPost({ status: "scheduled", scheduledPostId: "s1", scheduledFor: "2026-12-01T08:00:00Z" });
    render(<PostDetailSheet post={p} workspaceId="w" account={{ name: "Jonas Keller" }} open onOpenChange={() => {}} onSaved={() => {}} actions={noop} />);
    expect(screen.queryByText("Format")).toBeNull();
    expect(screen.queryByText("Model")).toBeNull();
    expect(screen.queryByText("gpt-5.4-mini")).toBeNull();
    expect(screen.getByRole("button", { name: /Edit post/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Cancel scheduling/ })).toBeTruthy();
  });
  it("the editing hint has no em dash", () => {
    render(<PostDetailSheet post={aiPost()} workspaceId="w" account={null} open onOpenChange={() => {}} onSaved={() => {}} actions={noop} />);
    fireEvent.click(screen.getByRole("button", { name: /^Edit$/ }));
    expect(screen.getByText("Editing. Changes are saved to this draft only.")).toBeTruthy();
    expect(document.body.textContent).not.toContain("—");
  });
});

describe("Hook formula picker", () => {
  const formulas = [
    { code: "F1", name: "Platform Risk Anaphora", reference: "4,240 eng.", best_for: "Platform news", goals: ["comments"], caveat: "" },
    { code: "F2", name: "R.I.P. Category Obituary", reference: "3,910 eng.", best_for: "A tactic that stopped working", goals: ["reposts"], caveat: "" },
  ] as any[];
  it("starts on Auto and lists formulas by name, without codes or engagement numbers", () => {
    render(<HookFormulaPicker formulas={formulas} value={null} onChange={() => {}} />);
    const trigger = screen.getByRole("button", { name: /Hook formula: Auto/ });
    fireEvent.click(trigger);
    expect(screen.getByText("Platform Risk Anaphora")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/\bF1\b|\bF2\b|F1.F20|eng\./);
  });
  it("shows the chosen formula by name only", () => {
    render(<HookFormulaPicker formulas={formulas} value="F2" onChange={() => {}} />);
    expect(screen.getByRole("button", { name: /R\.I\.P\. Category Obituary/ }).textContent).not.toContain("F2");
  });
});

describe("Trends", () => {
  it("say Strong, Good or Weak instead of a number, with the score in the tooltip", () => {
    const { container } = render(<><SignalBadge score={86} /><SignalBadge score={60} /><SignalBadge score={20} /></>);
    expect(screen.getByText("Strong")).toBeTruthy();
    expect(screen.getByText("Good")).toBeTruthy();
    expect(screen.getByText("Weak")).toBeTruthy();
    expect(container.textContent).not.toMatch(/86|signal/i);
    expect(container.querySelector('[title*="86 of 100"]')).toBeTruthy();
  });
  it("a trend row's create button says Write post", () => {
    const topic = { id: "t", ai_trend_name: "CFOs move forecasting", topic_title: "x", ai_summary: null, ai_sentiment: null, ai_signal_score: 80, cross_source_count: 1, matched_keywords: "[]", keywords: "[]", ai_analyzed_at: "2026-11-01T10:00:00Z", created_at: "2026-11-01T10:00:00Z" } as any;
    const onCreate = vi.fn();
    render(<MemoryRouter><TrendRow topic={topic} creating={false} onOpen={() => {}} onCreate={onCreate} onDismiss={() => {}} onOpenPage={() => {}} /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: /Write post/ }));
    expect(onCreate).toHaveBeenCalled();
    expect(screen.queryByText("Create post")).toBeNull();
  });
});
