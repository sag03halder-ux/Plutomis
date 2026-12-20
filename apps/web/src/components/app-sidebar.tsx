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
import { NAV_FOOTER, NAV_HELP, NAV_SECTIONS } from "@/components/nav-config";
import { useScrollFade } from "@/hooks/useScrollFade";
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
        {/* The list scrolls on a short window; a slightly stronger thumb than the app's hairline one, so the scroll is noticed. */}
        <SidebarContent ref={listRef} className="[&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-thumb]:bg-muted-foreground/30">
          <WorkspaceSelector />
          <CopilotSidebarCard />
          <NavMain sections={NAV_SECTIONS} footer={[...NAV_HELP, ...NAV_FOOTER]} currentPath={location.pathname} />
        </SidebarContent>
        {/* more items below: a soft fade over the bottom edge, gone once the list is scrolled to its end */}
        <div
          aria-hidden
          data-testid="sidebar-more-below"
          className={`pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-sidebar via-sidebar/80 to-transparent transition-opacity group-data-[collapsible=icon]:hidden ${moreBelow ? "opacity-100" : "opacity-0"}`}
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
