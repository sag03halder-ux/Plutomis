// @vitest-environment jsdom
// Where the customer sees an AI limit: Pluto headers, Settings > Pluto, the Bot (Assist) panel, Learning and Brain check.
// With credits enforced the balance leads and the old daily model limits read as safety limits. With credits NOT enforced the old display is exactly as before.
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { summaryFixture } from "./fixtures";

const h = vi.hoisted(() => ({
  credits: { summary: vi.fn() },
  copilotView: {} as any,
  autonomy: {} as any,
  learning: {} as any,
  brain: {} as any,
  toastWarn: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: h.toastWarn, message: vi.fn() }) }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));
vi.mock("@/lib/api/ai-credits-api", async (orig) => ({ ...(await orig<typeof import("@/lib/api/ai-credits-api")>()), aiCreditsApi: h.credits }));
vi.mock("@/lib/api/copilot-api", () => ({ copilotApi: { settings: () => Promise.resolve(h.copilotView), saveSettings: vi.fn() } }));
vi.mock("@/components/settings/ProactiveSettings", () => ({ ProactiveSettings: () => null }));
vi.mock("@/hooks/useBotAutonomy", () => ({
  useAutonomyStatus: () => ({ isPending: false, isError: false, data: { success: true, status: h.autonomy }, refetch: vi.fn() }),
  useAutonomyEvents: () => ({ isPending: false, data: { items: [] } }),
  useAutonomyActions: () => ({ resume: { mutate: vi.fn(), isPending: false }, saveSettings: { mutate: vi.fn(), isPending: false } }),
}));
vi.mock("@/hooks/useLearning", () => ({ useLearningOverview: () => ({ data: h.learning, isError: false, refetch: vi.fn() }), useInvalidateLearning: () => vi.fn() }));
vi.mock("@/components/learning/ProposalsPanel", () => ({ ProposalsPanel: () => null }));
vi.mock("@/components/learning/SignalsPanel", () => ({ SignalsPanel: () => null }));
vi.mock("@/components/learning/ExperimentsPanel", () => ({ ExperimentsPanel: () => null }));
vi.mock("@/components/learning/QualityPanel", () => ({ QualityPanel: () => null }));
vi.mock("@/components/learning/LearningSettingsDialog", () => ({ LearningSettingsDialog: () => null }));
vi.mock("@/hooks/useBrainCheck", () => ({
  useBrainOverview: () => ({ data: h.brain, isError: false, refetch: vi.fn() }),
  useBrainFindings: () => ({ data: [], isLoading: false, isError: false, refetch: vi.fn() }),
  useBrainFill: () => ({ data: undefined }),
  useInvalidateBrain: () => vi.fn(),
}));
vi.mock("@/components/brain-check/BrainSettingsDialog", () => ({ BrainSettingsDialog: () => null }));
vi.mock("@/components/brain-check/FillReview", () => ({ FillReview: () => null }));
vi.mock("@/components/brain-check/FindingCard", () => ({ FindingCard: () => null }));
vi.mock("@/components/brain-check/FixDialog", () => ({ FixDialog: () => null }));

import { PlutoUsage } from "@/components/copilot/PlutoUsage";
import CopilotSettings from "@/components/settings/CopilotSettings";
import { AssistPanel } from "@/components/bot/AssistPanel";
import LearningTab from "@/components/learning/LearningTab";
import BrainCheckTab from "@/components/brain-check/BrainCheckTab";
import { TrendDetailSheet } from "@/components/trends/TrendDetailSheet";

const usage = (used: number, budget = 300) => ({ used, budget, remaining: budget - used, exhausted: used >= budget, resets_at: "2026-11-07T00:00:00Z" });
const OFF = { enabled: false, can_buy: false, purchase_enabled: false };
const UNLIMITED = summaryFixture({ unlimited: true, remaining: null, allowance: 0 });
const EXHAUSTED = summaryFixture({ state: "exhausted", remaining: 0 });

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.scrollIntoView ??= () => {};
});
beforeEach(() => {
  vi.clearAllMocks();
  h.credits.summary.mockResolvedValue(summaryFixture());
  h.copilotView = { settings: { name: "Pluto", enabled: true, daily_call_budget: 300, modes: {}, ai_marking: true, efficient_mode: false, revision: 3, exists: true }, usage: usage(41), can_edit: true, role: "owner", domains: [], limits: { name_max: 24, budget: { min: 20, max: 5000, default: 300 } } };
  h.autonomy = { scope: "workspace", campaign_id: null, engine_ready: true, configured: "assist", running: "assist", hold_reasons: [], gate: { passed: true, required: [], missing: [], campaign_id: null }, budget: { state: "ok", usage: { calls: 41, tokensIn: 36000, tokensOut: 8000, turns: 41 }, limits: { dailyCalls: 300, dailyTokens: 600000 }, used_share: 0.14, resets_at: "2026-11-07T00:00:00Z", notified: false }, caps: { auto_sends: { workspace: { used: 1, limit: 100 }, campaign: null }, new_conversations: { workspace: { used: 1, limit: 60 }, campaign: null } }, sampling: { percent: 20, pending: 0, bad_in_window: null, bad_limit: 3, window_days: 7 }, assist_pause: null, anomaly: null, paused_campaigns: [], settings: { sample_percent: 20, bad_marks_to_pause: 3, daily_call_budget: null, daily_token_budget: null, spike_auto_sends_per_hour: null, stop_rate_percent: null, audit_failure_percent: null, updated_by: null, updated_at: null } };
  const perms = { role: "owner", can_run: true, can_apply: true, can_configure: true, can_dismiss: true, can_scan: true, can_accept: true };
  h.learning = { settings: { weekly_enabled: true, min_occurrences: 3, experiment_min_sample: 30, last_scan_at: null, last_weekly_at: null }, signals: { total: 0, qualifying: 0, by_kind: {}, dismissed: 0 }, proposals: { proposed: 0, accepted: 0, dismissed: 0, stale: 0 }, budget: { state: "ok", limits: { day_max_calls: 50, day_max_tokens: 500000 }, used: { calls: 9, tokens: 1 }, resets_at: "2026-11-07T00:00:00Z" }, last_scan_at: null, permissions: perms };
  h.brain = { last_run: { id: "r", trigger: "manual", status: "done", cached: false, model_state: "budget", score: 70, components: [], score_notes: [], findings_open: 0, findings_new: 0, findings_resolved: 0, calls: 1, skipped: [{ check: "pricing", reason: "budget" }], error: null, started_at: null, finished_at: null }, running: null, open: { high: 0, medium: 0, low: 0, info: 0 }, dismissed: 0, snoozed: 0, fixed: 0, todo: [], budget: { state: "ok", limits: { run_max_calls: 8, fill_max_calls: 4, day_max_calls: 50, day_max_tokens: 500000 }, used: { calls: 9, tokens: 1 }, resets_at: "2026-11-07T00:00:00Z" }, settings: { model_checks_enabled: true, weekly_enabled: true, budget: { run_max_calls: 8, fill_max_calls: 4, day_max_calls: 50, day_max_tokens: 500000 }, overrides: {} }, pending_change: false, permissions: perms };
});
afterEach(cleanup);
const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>);
const credits = (s: unknown) => h.credits.summary.mockResolvedValue(s);
const settled = () => waitFor(() => expect(h.credits.summary).toHaveBeenCalled()).then(() => new Promise((r) => setTimeout(r, 30)));

describe("Pluto headers (PlutoUsage)", () => {
  it("credits NOT enforced: exactly the old counter, page and panel (flag-safe)", async () => {
    credits(OFF);
    const a = wrap(<PlutoUsage usage={usage(41)} variant="page" />);
    await settled();
    expect(a.container.innerHTML).toBe('<span class="hidden shrink-0 text-[11px] md:inline text-muted-foreground" title="Model calls used today by this workspace">41/300 today</span>');
    a.unmount();
    const b = wrap(<PlutoUsage usage={usage(262)} variant="page" />);
    await settled();
    expect(b.container.querySelector("span")).toHaveClass("text-amber-700");
    expect(b.container).toHaveTextContent("262/300 today");
    b.unmount();
    const c = wrap(<PlutoUsage usage={usage(41)} variant="panel" />);
    await settled();
    expect(c.container.innerHTML).toBe('<span class="hidden text-[11px] text-muted-foreground xl:inline" title="Model calls used today by this workspace">41/300 today</span>');
    c.unmount();
    const d = wrap(<PlutoUsage usage={usage(262)} variant="panel" />);
    await settled();
    expect(d.container.querySelector("span")).toHaveClass("text-amber-700");
    expect(d.container).toHaveTextContent("262/300 today");
  });

  it("while credits are still loading the old counter shows (no flash of nothing)", () => {
    h.credits.summary.mockReturnValue(new Promise(() => {}));
    const a = wrap(<PlutoUsage usage={usage(41)} variant="page" />);
    expect(a.container).toHaveTextContent("41/300 today");
  });

  it("credits enforced: the credits are the headline and the 'N/300 today' counter is gone", async () => {
    wrap(<PlutoUsage usage={usage(41)} variant="page" />);
    expect(await screen.findByTestId("credits-chip")).toHaveTextContent("4,210 credits left");
    expect(document.body.textContent).not.toMatch(/today/);
    expect(screen.queryByTestId("copilot-safety-limit")).toBeNull();
  });

  it("credits enforced: the daily limit shows only as a quiet warning when nearly used or used up", async () => {
    const a = wrap(<PlutoUsage usage={usage(262)} variant="page" />);
    expect(await screen.findByTestId("copilot-safety-limit")).toHaveTextContent("Daily safety limit almost reached");
    expect(screen.getByTestId("credits-chip")).toHaveTextContent("4,210 credits left");
    a.unmount();
    wrap(<PlutoUsage usage={usage(300)} variant="panel" />);
    const w = await screen.findByTestId("copilot-safety-limit");
    expect(w).toHaveTextContent("Daily safety limit reached"); // panel: a warning sign, the words for screen readers and the tooltip
    expect(w).toHaveClass("text-destructive");
    expect(w.title).toContain("300 of 300");
    expect(w.title).toContain("Daily safety limit reached");
  });

  it("credits enforced and unlimited or exhausted: the chip says so; the safety warning still shows alone when the daily limit is hit", async () => {
    credits(UNLIMITED);
    const a = wrap(<PlutoUsage usage={usage(300)} variant="page" />);
    expect(await screen.findByTestId("credits-chip")).toHaveTextContent("Unlimited credits");
    expect(screen.getByTestId("copilot-safety-limit")).toHaveTextContent("reached");
    a.unmount();
    credits(EXHAUSTED);
    wrap(<PlutoUsage usage={usage(41)} variant="page" />);
    expect(await screen.findByTestId("credits-chip")).toHaveTextContent("No credits left");
  });
});

describe("Settings > Pluto", () => {
  it("credits NOT enforced: unchanged (daily model call budget, no credits card)", async () => {
    credits(OFF);
    wrap(<CopilotSettings />);
    expect(await screen.findByText("Daily model call budget")).toBeInTheDocument();
    await settled();
    expect(screen.queryByTestId("credits-block")).toBeNull();
    expect(screen.getByText(/Every answer step Pluto takes is one model call. When the workspace has used its budget Pluto stops until 00:00 UTC./)).toBeInTheDocument();
    expect(screen.getByText("41 of 300 calls used today")).toBeInTheDocument();
  });

  it("credits enforced: an AI credits card comes first and the budget becomes the daily safety limit, with the same control and value", async () => {
    wrap(<CopilotSettings />);
    const block = await screen.findByTestId("credits-block");
    expect(block).toHaveTextContent("4,210 credits left");
    const copilot = screen.getByTestId("copilot-settings");
    const order = [...copilot.querySelectorAll("[data-testid=credits-block], h2, h3")].map((n) => n.textContent ?? "");
    expect(order.findIndex((t) => t.includes("AI credits"))).toBeLessThan(order.findIndex((t) => t.includes("Name and switch")));
    expect(screen.getByText("Daily safety limit")).toBeInTheDocument();
    expect(screen.queryByText("Daily model call budget")).toBeNull();
    expect(screen.getByText("41 of 300 model calls used today")).toBeInTheDocument();
    expect(screen.getByLabelText("Calls per day")).toHaveValue(300);
    expect(screen.getByText(/even if you still have credits/)).toBeInTheDocument();
  });

  it("credits enforced and the daily limit reached: says so and does not claim there are credits when there are none", async () => {
    h.copilotView.usage = usage(300);
    const a = wrap(<CopilotSettings />);
    const alert = await screen.findByTestId("copilot-budget-exhausted");
    expect(alert).toHaveTextContent("Today's safety limit is reached");
    expect(alert).toHaveTextContent("even though you still have credits");
    a.unmount();
    credits(EXHAUSTED);
    wrap(<CopilotSettings />);
    await screen.findByTestId("credits-block");
    await waitFor(() => expect(screen.getByTestId("copilot-budget-exhausted")).not.toHaveTextContent("still have credits"));
  });

  it("no em dashes", async () => {
    wrap(<CopilotSettings />);
    await screen.findByTestId("credits-block");
    expect(document.body.textContent).not.toMatch(/—/);
  });
});

describe("Bot (Assist panel)", () => {
  it("credits NOT enforced: the old Model calls and Model tokens meters, no credits card", async () => {
    credits(OFF);
    wrap(<AssistPanel campaignId={null} canManage canMark />);
    await settled();
    expect(screen.getByText("Model calls")).toBeInTheDocument();
    expect(screen.getByText("Model tokens")).toBeInTheDocument();
    expect(screen.queryByTestId("credits-block")).toBeNull();
    expect(screen.getByText("Resets at", { exact: false })).toBeInTheDocument();
  });

  it("credits enforced: the credit balance leads and the model meters become safety limits", async () => {
    wrap(<AssistPanel campaignId={null} canManage canMark />);
    expect(await screen.findByTestId("credits-block")).toHaveTextContent("4,210 credits left");
    expect(screen.getByText("Safety limit: model calls")).toBeInTheDocument();
    expect(screen.getByText("Safety limit: model tokens")).toBeInTheDocument();
    expect(screen.queryByText("Model calls")).toBeNull();
    expect(screen.getByText(/Bot replies use your AI credits/)).toBeInTheDocument();
  });

  it("credits enforced and the daily limit used up: the note names the safety limit, not credits", async () => {
    h.autonomy.budget = { ...h.autonomy.budget, state: "exhausted", usage: { calls: 300, tokensIn: 1, tokensOut: 1, turns: 1 } };
    wrap(<AssistPanel campaignId={null} canManage canMark />);
    expect(await screen.findByText(/Daily safety limit reached\. Replies are drafts only until/)).toBeInTheDocument();
    cleanup();
    credits(OFF);
    wrap(<AssistPanel campaignId={null} canManage canMark />);
    expect(await screen.findByText(/Used up\. Replies are drafts only until/)).toBeInTheDocument();
  });
});

describe("Learning", () => {
  it("credits NOT enforced: the old wording", async () => {
    credits(OFF);
    h.learning.budget.state = "exhausted";
    wrap(<LearningTab />);
    await settled();
    expect(screen.getByText(/Model today: 9 of 50 calls\./)).toBeInTheDocument();
    expect(screen.getByText("The model budget for today is used up")).toBeInTheDocument();
  });

  it("credits enforced: the daily limit is called a safety limit (Learning scans are not charged credits, so no balance is shown)", async () => {
    h.learning.budget.state = "exhausted";
    wrap(<LearningTab />);
    expect(await screen.findByText("The daily safety limit for Learning is reached")).toBeInTheDocument();
    expect(screen.getByText(/Daily safety limit: 9 of 50 model calls today\./)).toBeInTheDocument();
    expect(screen.queryByTestId("credits-chip")).toBeNull();
  });
});

describe("Brain check", () => {
  it("credits NOT enforced: the old wording", async () => {
    credits(OFF);
    h.brain.budget.state = "exhausted";
    wrap(<BrainCheckTab />);
    await settled();
    expect(screen.getByText(/Model today 9 of 50 calls/)).toBeInTheDocument();
    expect(screen.getByText("The model budget for today is used up")).toBeInTheDocument();
    expect(screen.getByText(/Judged checks paused: model budget used up/)).toBeInTheDocument();
    expect(screen.getByText(/the daily model budget is used up/)).toBeInTheDocument();
    expect(screen.queryByTestId("brain-credits-exhausted")).toBeNull();
  });

  it("credits enforced: the balance chip leads, the daily limit is a safety limit", async () => {
    h.brain.budget.state = "exhausted";
    wrap(<BrainCheckTab />);
    expect(await screen.findByTestId("credits-chip")).toHaveTextContent("4,210 credits left");
    expect(screen.getByText(/Safety limit 9 of 50 model calls today/)).toBeInTheDocument();
    expect(screen.getByText("The daily safety limit for the Brain is reached")).toBeInTheDocument();
    expect(screen.getByText(/Judged checks paused: the daily safety limit is reached/)).toBeInTheDocument();
    expect(screen.getByText(/the daily safety limit is reached\)/)).toBeInTheDocument();
    expect(screen.queryByTestId("brain-credits-exhausted")).toBeNull();
  });

  it("credits enforced and used up: a credits alert, separate from the daily safety limit", async () => {
    credits(EXHAUSTED);
    wrap(<BrainCheckTab />);
    const alert = await screen.findByTestId("brain-credits-exhausted");
    expect(alert).toHaveTextContent("Your AI credits are used up");
    expect(alert).toHaveTextContent("until your credits reset on Dec 2");
    expect(within(alert).getByRole("link", { name: "Add credits" })).toHaveAttribute("href", "/settings?tab=usage");
    expect(screen.queryByText("The daily safety limit for the Brain is reached")).toBeNull();
  });
});

describe("Trends: create a post", () => {
  const topic = { id: "t1", topic_title: "Cold email in 2026", ai_trend_name: "Cold email in 2026", ai_signal_score: 80, ai_sentiment: null, cross_source_count: 1, created_at: "2026-11-05T10:00:00Z", ai_analyzed_at: null, ai_entities: null, ai_keywords: null, matched_keywords: null, sources: null } as any;
  const sheet = () => wrap(<TrendDetailSheet topic={topic} creating={false} open onOpenChange={() => {}} onCreate={() => {}} onDismiss={() => {}} onOpenPage={() => {}} />);

  it("credits NOT enforced: the old line about today's quota, unchanged", async () => {
    credits(OFF);
    sheet();
    await settled();
    expect(screen.getByText(/Uses 1 AI generation from today's quota\./)).toBeInTheDocument();
  });

  it("credits enforced: says it uses AI credits and still counts toward the daily draft limit", async () => {
    sheet();
    expect(await screen.findByText(/Uses a few AI credits and counts toward today's limit on AI drafts\./)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/—/);
  });
});
