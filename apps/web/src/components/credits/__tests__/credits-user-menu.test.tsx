// @vitest-environment jsdom
// The user menu (bottom of the sidebar): the always reachable place for the credits on a phone.
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { summaryFixture } from "./fixtures";

const h = vi.hoisted(() => ({ credits: { summary: vi.fn() }, navigate: vi.fn() }));
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "ws-1" }) }));
vi.mock("@/lib/api/ai-credits-api", async (orig) => ({ ...(await orig<typeof import("@/lib/api/ai-credits-api")>()), aiCreditsApi: h.credits }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { name: "Sample Owner", email: "o@example.com" }, signOut: vi.fn() }) }));
vi.mock("@/components/command-menu/CommandMenuContext", () => ({ useCommandMenu: () => ({ openShortcutsHelp: vi.fn() }) }));
vi.mock("@/components/ui/sidebar", () => ({
  useSidebar: () => ({ isMobile: false }),
  SidebarMenu: ({ children }: any) => <div>{children}</div>,
  SidebarMenuItem: ({ children }: any) => <div>{children}</div>,
  SidebarMenuButton: ({ children, ...p }: any) => <button type="button" {...p}>{children}</button>,
}));
vi.mock("react-router-dom", async (orig) => ({ ...(await orig<typeof import("react-router-dom")>()), useNavigate: () => h.navigate }));

import { NavUser } from "@/components/nav-user";

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.scrollIntoView ??= () => {};
});
beforeEach(() => { vi.clearAllMocks(); h.credits.summary.mockResolvedValue(summaryFixture()); });
afterEach(cleanup);
const open = async () => {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><NavUser /></MemoryRouter></QueryClientProvider>);
  await waitFor(() => expect(h.credits.summary).toHaveBeenCalled());
  await new Promise((r) => setTimeout(r, 30));
  await userEvent.click(screen.getByText("Sample Owner"));
};

describe("user menu", () => {
  it("credits enforced: an AI credits row with the balance, going to Usage and credits", async () => {
    await open();
    const row = await screen.findByTestId("user-menu-credits");
    expect(row).toHaveTextContent("AI credits");
    expect(row).toHaveTextContent("4,210 left");
    await userEvent.click(row);
    expect(h.navigate).toHaveBeenCalledWith("/settings?tab=usage");
  });

  it("credits not enforced: no credits row at all", async () => {
    h.credits.summary.mockResolvedValue({ enabled: false, can_buy: false, purchase_enabled: false });
    await open();
    await screen.findByText("Keyboard shortcuts");
    expect(screen.queryByTestId("user-menu-credits")).toBeNull();
  });
});
