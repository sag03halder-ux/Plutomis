// @vitest-environment jsdom
// Pluto's chat area: the blocked notice tells a credits problem from the daily safety limit, and the input chip shows for every enforced state.
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { summaryFixture } from "./fixtures";

const h = vi.hoisted(() => ({ credits: { summary: vi.fn() }, copilot: {} as any }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));
vi.mock("@/lib/api/ai-credits-api", async (orig) => ({ ...(await orig<typeof import("@/lib/api/ai-credits-api")>()), aiCreditsApi: h.credits }));
vi.mock("@/components/copilot/CopilotProvider", () => ({ useCopilot: () => h.copilot }));
vi.mock("@/components/copilot/ApprovalsTab", () => ({ ApprovalsTab: () => null }));
vi.mock("@/components/copilot/TodayTab", () => ({ TodayTab: () => null }));
vi.mock("@/components/copilot/InterviewWizard", () => ({ InterviewWizard: () => null }));
vi.mock("@/components/copilot/CopilotAvatar", () => ({ CopilotAvatar: () => null }));

import { CopilotView } from "@/components/copilot/CopilotView";

const usage = (used: number) => ({ used, budget: 300, remaining: 300 - used, exhausted: used >= 300, resets_at: "2026-11-07T00:00:00Z" });
const chat = (blocked: any = null) => ({ items: [], busy: false, input: "", setInput: vi.fn(), send: vi.fn(), stop: vi.fn(), newChat: vi.fn(), blocked, conversations: [], conversationId: null, openConversation: vi.fn(), removeConversation: vi.fn(), proposals: {}, onApply: vi.fn(), onDismiss: vi.fn(), actions: {}, answers: {}, answerQuestion: vi.fn() });

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  globalThis.IntersectionObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof IntersectionObserver;
  Element.prototype.scrollIntoView ??= () => {};
});
beforeEach(() => {
  vi.clearAllMocks();
  h.credits.summary.mockResolvedValue(summaryFixture());
  h.copilot = { name: "Pluto", chat: chat(), tab: "chat", setTab: vi.fn(), approvals: null, settings: { settings: { name: "Pluto", enabled: true }, usage: usage(41) }, getContext: () => ({ page: "other" }), briefingUnread: false, contextCarried: false, dropCarriedContext: vi.fn() };
});
afterEach(cleanup);
const mount = (variant: "panel" | "page" = "panel") => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><CopilotView variant={variant} /></MemoryRouter></QueryClientProvider>);
const settled = () => waitFor(() => expect(h.credits.summary).toHaveBeenCalled()).then(() => new Promise((r) => setTimeout(r, 30)));

describe("Pluto chat area", () => {
  it("the input chip shows the balance (panel and page) and says Unlimited credits for an unlimited account", async () => {
    mount("panel");
    expect(await screen.findByTestId("credits-chip")).toHaveTextContent("4,210 credits left");
    cleanup();
    h.credits.summary.mockResolvedValue(summaryFixture({ unlimited: true, remaining: null, allowance: 0 }));
    mount("page");
    expect(await screen.findByTestId("credits-chip")).toHaveTextContent("Unlimited credits");
  });

  it("credits not enforced: no chip, and the daily budget notice keeps its old words", async () => {
    h.credits.summary.mockResolvedValue({ enabled: false, can_buy: false, purchase_enabled: false });
    h.copilot.settings.usage = usage(300);
    mount();
    await settled();
    expect(screen.queryByTestId("credits-chip")).toBeNull();
    const note = screen.getByTestId("copilot-blocked");
    expect(note).toHaveTextContent("Today's model call budget is used up");
    expect(note).toHaveTextContent("or an owner or admin can raise the budget");
    expect(note).not.toHaveTextContent("safety");
  });

  it("credits enforced and the daily limit used up: it is called a safety limit and says credits are not the problem", async () => {
    h.copilot.settings.usage = usage(300);
    mount();
    const note = await screen.findByTestId("copilot-blocked");
    await waitFor(() => expect(note).toHaveTextContent("Pluto's daily safety limit is reached"));
    expect(note).toHaveTextContent("You still have credits, but this daily limit is a safety cap");
    expect(note).toHaveTextContent("raise the limit");
    expect(screen.queryByTestId("copilot-buy-credits")).toBeNull();
  });

  it("credits used up: its own words and an Add credits link, not the safety limit notice", async () => {
    h.credits.summary.mockResolvedValue(summaryFixture({ state: "exhausted", remaining: 0 }));
    mount();
    const note = await screen.findByTestId("copilot-blocked");
    expect(note).toHaveTextContent("Your AI credits are used up");
    expect(screen.getByTestId("copilot-buy-credits")).toHaveTextContent("Add credits");
    expect(note).not.toHaveTextContent("safety");
  });
});
