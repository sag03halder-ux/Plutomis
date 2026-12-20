"use client";

/**
 * Shared frame for the Content pages. A layout route: the tab bar stays mounted while the page underneath changes, and every existing URL
 * (/posts, /trends, /feed-automation) keeps working unchanged.
 */

import { Outlet, useLocation } from "react-router-dom";
import { CONTENT_AUTOMATION_TABS, activeTab } from "@/components/content-automation/tabs";
import { SectionTabBar } from "@/components/content-automation/SectionTabBar";

export function ContentAutomationLayout() {
  const { pathname } = useLocation();
  const current = activeTab(pathname);

  return (
    <div className="-m-5 flex flex-col">
      <SectionTabBar title="Content" tabs={CONTENT_AUTOMATION_TABS} active={current?.to ?? null} />
      <Outlet />
    </div>
  );
}
