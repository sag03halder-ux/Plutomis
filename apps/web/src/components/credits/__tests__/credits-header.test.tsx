// @vitest-environment jsdom
// The credits indicator in the app header, the Pluto side panel header and the user menu.
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { summaryFixture } from "./fixtures";

const h = vi.hoisted(() => ({ credits: { summary: vi.fn() }, settings: undefined as any }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));
vi.mock("@/lib/api/ai-credits-api", async (orig) => ({ ...(await orig<typeof import("@/lib/api/ai-credits-api")>()), aiCreditsApi: h.credits }));
vi.mock("next-themes", () => ({ useTheme: () => ({ theme: "light", setTheme: vi.fn() }) }));
vi.mock("@/components/ui/sidebar", () => ({ SidebarTrigger: () => null }));
vi.mock("@/components/notifications/NotificationBell", () => ({ NotificationBell: () => null }));
vi.mock("@/components/command-menu/CommandMenuContext", () => ({ useCommandMenu: () => ({ openCommandMenu: vi.fn() }) }));
vi.mock("@/components/ds/page-title", () => ({ useCurrentPage: () => null }));
vi.mock("@/hooks/usePins", () => ({ usePins: () => ({ isPinned: () => false, pin: vi.fn(), unpin: vi.fn() }) }));
vi.mock("@/components/copilot/CopilotProvider", () => ({ useCopilot: () => ({ name: "Pluto", togglePanel: vi.fn(), panelOpen: true, closePanel: vi.fn(), approvals: null, settings: h.settings, chat: { conversationId: null } }) }));
vi.mock("@/components/copilot/CopilotView", () => ({ CopilotView: () => null }));

import { SiteHeader } from "@/components/site-header";
import { CopilotDock } from "@/components/copilot/CopilotDock";
import { TooltipProvider } from "@/components/ui/tooltip";

beforeAll(() => { globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver; });
beforeEach(() => {
  vi.clearAllMocks();
  h.credits.summary.mockResolvedValue(summaryFixture());
  h.settings = { settings: { name: "Pluto", enabled: true }, usage: { used: 41, budget: 300, remaining: 259, exhausted: false, resets_at: "2026-11-07T00:00:00Z" } };
});
afterEach(cleanup);
const at = (path: string, ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter initialEntries={[path]}><TooltipProvider>{ui}</TooltipProvider></MemoryRouter></QueryClientProvider>);
const settled = () => waitFor(() => expect(h.credits.summary).toHaveBeenCalled()).then(() => new Promise((r) => setTimeout(r, 30)));

describe("app header", () => {
  it("shows the credits next to Ask Pluto on a normal page, with the number kept on a phone", async () => {
    at("/campaigns", <SiteHeader />);
    const chip = await screen.findByTestId("credits-chip");
    expect(chip).toHaveTextContent("4,210 credits left");
    expect(chip.compareDocumentPosition(screen.getByTestId("copilot-button")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(chip.querySelector("span.hidden")).not.toBeNull(); // compact: the words hide below the sm width
  });

  it("shows nothing extra when credits are not enforced (flag-safe), and not on Pluto's own page (its header has it)", async () => {
    h.credits.summary.mockResolvedValue({ enabled: false, can_buy: false, purchase_enabled: false });
    const a = at("/campaigns", <SiteHeader />);
    await settled();
    expect(screen.queryByTestId("credits-chip")).toBeNull();
    a.unmount();
    h.credits.summary.mockResolvedValue(summaryFixture());
    at("/copilot", <SiteHeader />);
    await settled();
    expect(screen.queryByTestId("credits-chip")).toBeNull();
  });

  it("goes amber when low and red when used up", async () => {
    h.credits.summary.mockResolvedValue(summaryFixture({ state: "low", remaining: 800 }));
    const a = at("/", <SiteHeader />);
    expect((await screen.findByTestId("credits-chip")).className).toMatch(/amber/);
    a.unmount();
    h.credits.summary.mockResolvedValue(summaryFixture({ state: "exhausted", remaining: 0 }));
    at("/", <SiteHeader />);
    const chip = await screen.findByTestId("credits-chip");
    expect(chip).toHaveTextContent("No credits left");
    expect(chip.className).toMatch(/destructive/);
  });
});

describe("Pluto side panel header", () => {
  it("credits enforced: the credits instead of 41/300 today", async () => {
    at("/", <CopilotDock />);
    expect(await screen.findByTestId("credits-chip")).toHaveTextContent("4,210 credits left");
    expect(screen.getByTestId("copilot-panel")).not.toHaveTextContent("41/300");
  });

  it("credits enforced: only a quiet safety warning when the daily limit is close", async () => {
    h.settings.usage = { used: 270, budget: 300, remaining: 30, exhausted: false, resets_at: "x" };
    at("/", <CopilotDock />);
    expect(await screen.findByTestId("copilot-safety-limit")).toHaveTextContent("Daily safety limit almost reached");
    expect(screen.getByTestId("copilot-panel")).not.toHaveTextContent("270/300");
  });

  it("credits NOT enforced: the old counter, unchanged", async () => {
    h.credits.summary.mockResolvedValue({ enabled: false, can_buy: false, purchase_enabled: false });
    at("/", <CopilotDock />);
    await settled();
    expect(screen.getByTestId("copilot-panel")).toHaveTextContent("41/300 today");
    expect(screen.queryByTestId("credits-chip")).toBeNull();
  });
});
