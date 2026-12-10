// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

const h = vi.hoisted(() => ({
  status: null as any,
  pauseAccount: vi.fn(),
  restoreAccount: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn() }) }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));
vi.mock("@/components/campaigns/BotPauseControl", () => ({ default: () => <div data-testid="pause-control" /> }));
vi.mock("@/hooks/useBotAutonomy", () => ({
  useAutonomyStatus: () => ({ isPending: false, isError: false, data: { status: h.status }, refetch: vi.fn() }),
  useGraduation: () => ({
    isPending: false, isError: false, refetch: vi.fn(),
    data: {
      report: {
        note: "Advice only: you decide. Numbers resting on fewer than 20 cases are directional only.", window_days: 90, campaign_id: null,
        handoffs_by_reason: [{ reason: "no_source", n: 3 }],
        stages: [
          { id: "suggest_to_assist", title: "Suggest to Assist", ready: false, advice: "Keep reviewing drafts.", criteria: [{ id: "drafts_reviewed", label: "Drafts reviewed by a person", value: 12, unit: "count", target: "at least 30", numerator: null, denominator: null, sample: 12, directional: true, met: false }] },
          { id: "assist_to_autopilot", title: "Assist to Autopilot", ready: false, advice: "Not there yet.", criteria: [{ id: "bad_share", label: "Reviewed automatic replies marked bad", value: 0.01, unit: "share", target: "under 2 percent", numerator: 1, denominator: 100, sample: 100, directional: false, met: true }] },
        ],
      },
    },
  }),
  useAutonomyMatrix: () => ({ isPending: false, data: { rows: [{ row: "nudge", label: "Nudge after silence", suggest: "off", assist: "approval", autopilot: "auto_max_1" }] } }),
  useAutonomyActions: () => ({ pauseAccount: { mutate: h.pauseAccount, isPending: false }, restoreAccount: { mutate: h.restoreAccount, isPending: false } }),
}));

import { AutopilotPanel } from "../AutopilotPanel";

const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient()}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>);

function status(over: Record<string, any> = {}) {
  return {
    configured: "autopilot", running: "autopilot", hold_reasons: [],
    caps: {},
    sampling: { pending: 4, bad_limit: 3, window_days: 7 },
    autopilot: {
      engine_on: true, running: true, first_missing: null, gate: { passed: true, reasons: [] },
      settings: { auto_first_reply: true, nudge_enabled: false, nudge_after_days: 3, max_messages_per_hour: 6 },
      threshold: { min_confidence: 0.8, raised_until: null, signal: null },
      caps: { bookings: { workspace: { used: 2, limit: 5 }, campaign: null }, messages_per_account_per_hour: 6, messages_per_account_per_day: 30 },
      sampling: { first: 20, percent: 10, auto_sent_total: 0 },
      accounts: [{ account_ref: "acc-1", account_name: "Ana Lima", paused: false, suggest_only: true, suggest_reason: "LinkedIn refused a message", paused_at: null, paused_by: null, suggest_at: null }],
      ...over,
    },
  };
}

afterEach(() => cleanup());

describe("the Autopilot panel", () => {
  it("running: the status, the bookings of today, the accounts with their switches, the graduation report and the matrix, with no dashes", () => {
    h.status = status();
    wrap(<AutopilotPanel campaignId={null} canManage />);
    expect(screen.getByTestId("autopilot-line")).toHaveTextContent("Autopilot is on");
    expect(screen.getByText("2 of 5")).toBeInTheDocument();
    expect(screen.getByText("Drafts only: LinkedIn refused a message")).toBeInTheDocument();
    expect(screen.getByText("Directional only (fewer than 20).", { exact: false })).toBeInTheDocument();
    expect(screen.getByText("1 percent")).toBeInTheDocument();
    expect(screen.getByText("Autopilot: By itself, at most once")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/[—–]/);
    fireEvent.click(screen.getByRole("switch"));
    expect(h.pauseAccount).toHaveBeenCalledWith({ accountRef: "acc-1", paused: true });
    fireEvent.click(screen.getByRole("button", { name: "Send by itself again" }));
    expect(h.restoreAccount).toHaveBeenCalledWith("acc-1");
  });

  it("locked: the first missing thing is shown, and the raised confidence bar is explained", () => {
    h.status = status({ running: false, first_missing: "The workspace owner has to raise the autonomy ceiling to Autopilot.", gate: { passed: false, reasons: [] }, threshold: { min_confidence: 0.85, raised_until: new Date(Date.now() + 3_600_000).toISOString(), signal: "bad_mark" } });
    wrap(<AutopilotPanel campaignId="c-1" canManage={false} />);
    expect(screen.getByTestId("autopilot-line")).toHaveTextContent("The workspace owner has to raise the autonomy ceiling to Autopilot.");
    expect(screen.getByText("The confidence bar is raised")).toBeInTheDocument();
    expect(screen.getByText(/needs 85 percent confidence/)).toBeInTheDocument();
    expect(screen.getByTestId("pause-control")).toBeInTheDocument(); // the campaign kill switch
    expect(screen.queryByText("LinkedIn accounts")).toBeNull(); // accounts are a workspace setting
  });
});
