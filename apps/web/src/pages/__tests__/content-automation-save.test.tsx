// @vitest-environment jsdom
/** "Save to bring them together" must not sit next to a Save button that cannot be pressed. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const state = vi.hoisted(() => ({ current: null as any }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "w1", workspace: { id: "w1" }, isLoading: false }) }));
vi.mock("@/components/ds/useStickyRails", () => ({ useStickyRails: () => {} }));
vi.mock("@/lib/api/content-automation-api", async (orig) => ({ ...(await orig<any>()), getContentAutomation: vi.fn(async () => state.current), saveContentAutomation: vi.fn() }));

import ContentAutomationSetupPage from "@/pages/ContentAutomationSetup";

const base = () => ({
  exists: true,
  imported: false,
  settings: { keywords: ["a", "b", "c", "d", "e"], icp: { summary: "", titles: [], industries: [] }, schedule: { days: [1, 2, 3], from: "09:00", to: "17:00", timezone: "UTC" }, daily_comment_limit: 20, run_until: null, comments_use_voice: true, engines: { trends: true, engagement: true } },
  voice: { voice_prompt: "", voice_tone: "friendly", voice_audience: "", forbidden_words: "", post_style: "conversational", post_format: "short" },
  targets: { monitor: { id: "m1", name: "Growth trends", enabled: true, keyword_count: 5, last_run_at: null, last_error: null, will_adopt: false }, feed: [], accounts_available: [] },
});

beforeEach(() => {
  state.current = base();
  (globalThis as any).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
});
afterEach(cleanup);

const open = () => render(<MemoryRouter><ContentAutomationSetupPage /></MemoryRouter>);
const saveButton = async () => screen.findByRole("button", { name: /save and apply/i });

describe("Content automation save bar", () => {
  it("keeps Save off when everything is saved and the monitor follows the same list", async () => {
    open();
    expect(((await saveButton()) as HTMLButtonElement).disabled).toBe(true);
  });
  it("turns Save on when the trend monitor follows a different list, and says why", async () => {
    state.current.targets.monitor.keyword_count = 3;
    open();
    await saveButton();
    await waitFor(() => expect((screen.getByRole("button", { name: /save and apply/i }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.getAllByText(/Save to bring them together/).length).toBeGreaterThan(0);
  });
});
