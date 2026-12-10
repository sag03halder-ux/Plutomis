"use client";

"use client";

import { useLocation } from "react-router-dom";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarRail,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { NavFooterLinks, NavMain } from "@/components/nav-main";
import { NavUser } from "@/components/nav-user";
import { WorkspaceSelector } from "@/components/workspace-selector";
import { CopilotSidebarCard } from "@/components/copilot/CopilotSidebarCard";
import { useBrand } from "@/lib/BrandContext";
import { NAV_FOOTER, NAV_HELP, sectionsForSuite } from "@/components/nav-config";
import { SuiteSwitcher } from "@/components/funding/SuiteSwitcher";
import { LockedSuites, SuiteNote } from "@/components/funding/LockedSuites";
import { useSuite } from "@/hooks/useSuite";
import { useFundingSuite } from "@/hooks/useFundingSuite";
import { useRecruitSuite } from "@/hooks/useRecruitSuite";
import { useCareerSuite } from "@/hooks/useCareerSuite";
import { useScrollFade } from "@/hooks/useScrollFade";
import { Skeleton } from "@/components/ui/skeleton";
import { BrandLogo } from "@/components/brand/BrandLogo";
import { PlatformBloom, PlatformLockup } from "@/components/brand/PlatformLockup";
import { logoKind } from "@/lib/brand-logo";
import { currentHostname } from "@/components/auth/brand-panel";
import { PoweredByPlutomis } from "@/components/brand/PoweredByPlutomis";

export function AppSidebar({ ...props }: React.ComponentProps<typeof Sidebar>) {
  const location = useLocation();
  const { state, isMobile } = useSidebar();
  // The phone drawer is always full width, whatever the desktop rail was last set to.
  const expanded = isMobile || state === "expanded";
  const { brand } = useBrand();
  // With every optional suite off (the default) there is one suite, no switcher, and the sections are the ones the sidebar always had.
  const { flags, suites, suite, setSuite } = useSuite();
  // Which suites the workspace has is known a moment after the first paint. Until then the list is held as a quiet placeholder, so the
  // switcher and the extra sections do not pop in and push everything down (they share the same cached answers as useSuite).
  const { loading: fundingLoading } = useFundingSuite();
  const { loading: recruitLoading } = useRecruitSuite();
  const { loading: careerLoading } = useCareerSuite();
  const entitlementsLoading = fundingLoading || recruitLoading || careerLoading;
  const { ref: listRef, moreBelow } = useScrollFade<HTMLDivElement>();
  const defaultBrand = logoKind(brand, currentHostname()) === "default";

  return (
    <Sidebar
      collapsible="icon"
      className="border-r border-sidebar-border bg-sidebar"
      {...props}
    >
      <SidebarHeader className="p-2">
        {/* Expanded: logo, name and the collapse button in one row. Collapsed: logo with the expand button under it,
            both centred in the rail (the button used to sit in the page header, outside the sidebar). */}
        <div className={expanded ? "flex items-center gap-2.5 px-1 py-1" : "flex flex-col items-center gap-2 py-1"}>
          {expanded && defaultBrand ? (
            /* the platform's own brand: the Bloom mark in front, then the name */
            <span className="flex min-w-0 flex-1 items-center pl-0.5">
              <PlatformLockup height={32} />
            </span>
          ) : (
            <>
              {/* collapsed rail: the platform's own brand shows the bare Bloom, the same mark that leads the lockup */}
              {defaultBrand ? <PlatformBloom size={30} /> : <BrandLogo brand={brand} name={brand.app_name} className="size-8 rounded" />}
              {expanded && (
                <span className="min-w-0 flex-1 truncate text-sm font-bold tracking-tight">{brand.app_name ?? "App"}</span>
              )}
            </>
          )}
          <SidebarTrigger className="size-8 shrink-0 text-muted-foreground hover:text-foreground" />
        </div>
      </SidebarHeader>

      <div className="relative flex min-h-0 flex-1 flex-col">
        <SidebarContent ref={listRef}>
          <WorkspaceSelector />
          {entitlementsLoading ? (
            <div className="space-y-2 px-2 pt-1" aria-busy="true" aria-label="Loading the menu">
              {Array.from({ length: 9 }, (_, i) => (
                <Skeleton key={i} className="h-8 w-full" />
              ))}
            </div>
          ) : (
            <>
              {suites.length > 1 && <SuiteSwitcher suite={suite} onChange={setSuite} suites={suites} />}
              {/* Suite plans (SUITE_PLANS, off by default): suites this workspace does not have, drawn locked; a note for a trial or an ended plan. Both draw nothing when it is off. */}
              <LockedSuites />
              <SuiteNote suite={suite} />
              <CopilotSidebarCard />
              <NavMain sections={sectionsForSuite(suite, flags)} footer={[...NAV_HELP, ...NAV_FOOTER]} currentPath={location.pathname} />
            </>
          )}
        </SidebarContent>
        {/* more items below: a soft fade over the bottom edge, gone once the list is scrolled to its end */}
        <div
          aria-hidden
          data-testid="sidebar-more-below"
          className={`pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-sidebar to-transparent transition-opacity group-data-[collapsible=icon]:hidden ${moreBelow ? "opacity-100" : "opacity-0"}`}
        />
      </div>

      <SidebarFooter className="p-2">
        {/* Only Guides is pinned here. Settings lives in the account menu under the person's name (nav-user.tsx), so it is not shown twice.
            The main list still gets Settings in its `footer` above so a Settings page does not light up another row, and the command menu and
            G S shortcut read NAV_FOOTER separately. */}
        <NavFooterLinks items={NAV_HELP} currentPath={location.pathname} />
        <NavUser />
        <PoweredByPlutomis className="py-1 group-data-[collapsible=icon]:hidden" withMark={false} />
      </SidebarFooter>

      <SidebarRail />
    </Sidebar>
  );
}
