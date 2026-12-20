// @vitest-environment jsdom
/**
 * The pinned rows at the bottom of the sidebar: only Guides. Settings is in the account menu (nav-user), not a second, separate row under
 * Guides (owner, 2026-12-03). Settings stays reachable by the command menu and G S, and a Settings page must not light up another row.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

vi.mock("@/components/brand/BrandLogo", () => ({ BrandLogo: () => <span /> }));
vi.mock("@/components/ui/sidebar", () => {
  const Box = ({ children }: any) => <div>{children}</div>;
  return { Sidebar: Box, SidebarContent: Box, SidebarHeader: Box, SidebarRail: () => null, SidebarTrigger: () => null, useSidebar: () => ({ state: "expanded", isMobile: false }),
    SidebarFooter: ({ children }: any) => <footer data-testid="sidebar-footer">{children}</footer> };
});
vi.mock("@/components/nav-main", () => ({
  NavMain: ({ footer }: any) => <nav data-testid="nav-main" data-footer={(footer ?? []).map((i: any) => i.title).join(",")} />,
  NavFooterLinks: ({ items }: any) => <ul data-testid="footer-links">{items.map((i: any) => <li key={i.url}>{i.title}</li>)}</ul>,
}));
vi.mock("@/components/nav-user", () => ({ NavUser: () => <div data-testid="nav-user" /> }));
vi.mock("@/components/workspace-selector", () => ({ WorkspaceSelector: () => null }));
vi.mock("@/components/copilot/CopilotSidebarCard", () => ({ CopilotSidebarCard: () => null }));
vi.mock("@/lib/BrandContext", () => ({ useBrand: () => ({ brand: { app_name: "Plutomis", logo_id: null, primary_color: "#000" } }) }));

import { AppSidebar } from "@/components/app-sidebar";
import { NAV_ALL } from "@/components/nav-config";

beforeEach(() => {
  (globalThis as any).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
});
afterEach(cleanup);
const mount = () => render(<MemoryRouter><AppSidebar /></MemoryRouter>);

describe("AppSidebar footer", () => {
  it("pins Guides only, above the account menu", () => {
    mount();
    const links = screen.getByTestId("footer-links");
    expect([...links.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["Guides"]);
    const footer = screen.getByTestId("sidebar-footer");
    expect(footer.contains(screen.getByTestId("nav-user"))).toBe(true);
  });

  it("still hands Settings to the main list, so a Settings page does not highlight another row", () => {
    mount();
    expect(screen.getByTestId("nav-main").getAttribute("data-footer")).toBe("Guides,Settings");
  });

  it("Settings is still a navigable page for the command menu and the G S shortcut", () => {
    const titles = NAV_ALL.flatMap((s) => s.items.map((i) => i.title));
    expect(titles).toContain("Settings");
    expect(titles).toContain("Guides");
  });
});
