// @vitest-environment jsdom
/** The sidebar list is held as a placeholder until the workspace's suites are known, so it does not jump a moment after first paint. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const hooks = vi.hoisted(() => ({ funding: { enabled: false, loading: true }, recruit: { enabled: false, loading: true } }));
vi.mock("@/hooks/useFundingSuite", () => ({ useFundingSuite: () => hooks.funding }));
vi.mock("@/hooks/useRecruitSuite", () => ({ useRecruitSuite: () => hooks.recruit }));
vi.mock("@/hooks/useCareerSuite", () => ({ useCareerSuite: () => ({ enabled: false, loading: false }) }));
vi.mock("@/components/funding/LockedSuites", () => ({ LockedSuites: () => null, SuiteNote: () => null }));
vi.mock("@/components/brand/BrandLogo", () => ({ BrandLogo: () => <span data-testid="brand-logo" /> }));
vi.mock("@/hooks/useSuite", () => ({ useSuite: () => ({ flags: { funding: hooks.funding.enabled, recruit: hooks.recruit.enabled, career: false }, enabled: hooks.funding.enabled, recruitEnabled: hooks.recruit.enabled, recruitAgency: false, suites: hooks.funding.enabled ? ["outreach", "funding"] : ["outreach"], suite: "outreach", setSuite: () => {} }) }));
vi.mock("@/components/ui/sidebar", () => {
  const Box = ({ children }: any) => <div>{children}</div>;
  return { Sidebar: Box, SidebarContent: Box, SidebarFooter: Box, SidebarHeader: Box, SidebarRail: () => null, SidebarTrigger: () => null, useSidebar: () => ({ state: "expanded", isMobile: false }) };
});
vi.mock("@/components/nav-main", () => ({ NavMain: () => <nav data-testid="nav-main">nav</nav>, NavFooterLinks: () => null }));
vi.mock("@/components/nav-user", () => ({ NavUser: () => null }));
vi.mock("@/components/workspace-selector", () => ({ WorkspaceSelector: () => <div data-testid="workspace-selector" /> }));
vi.mock("@/components/copilot/CopilotSidebarCard", () => ({ CopilotSidebarCard: () => <div data-testid="xupy-card" /> }));
vi.mock("@/components/funding/SuiteSwitcher", () => ({ SuiteSwitcher: () => <div data-testid="suite-switcher" /> }));
vi.mock("@/lib/BrandContext", () => ({ useBrand: () => ({ brand: { app_name: "Plutomis", logo_id: null, primary_color: "#000" } }) }));

import { AppSidebar } from "@/components/app-sidebar";

beforeEach(() => {
  hooks.funding = { enabled: false, loading: true };
  hooks.recruit = { enabled: false, loading: true };
  (globalThis as any).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
});
afterEach(cleanup);
const mount = () => render(<MemoryRouter><AppSidebar /></MemoryRouter>);

describe("AppSidebar while the suites load", () => {
  it("shows a placeholder, with no switcher, no Xupy card and no menu yet", () => {
    mount();
    expect(screen.getByLabelText("Loading the menu")).toBeTruthy();
    expect(screen.queryByTestId("nav-main")).toBeNull();
    expect(screen.queryByTestId("suite-switcher")).toBeNull();
    expect(screen.queryByTestId("xupy-card")).toBeNull();
    expect(screen.getByTestId("workspace-selector")).toBeTruthy();
  });
  it("shows the menu once both answers are in, and the switcher only when there are two suites", () => {
    hooks.funding = { enabled: true, loading: false };
    hooks.recruit = { enabled: false, loading: false };
    mount();
    expect(screen.queryByLabelText("Loading the menu")).toBeNull();
    expect(screen.getByTestId("nav-main")).toBeTruthy();
    expect(screen.getByTestId("suite-switcher")).toBeTruthy();
  });
  it("keeps holding while only one of the two answers is in", () => {
    hooks.funding = { enabled: false, loading: false };
    hooks.recruit = { enabled: false, loading: true };
    mount();
    expect(screen.getByLabelText("Loading the menu")).toBeTruthy();
  });
});
