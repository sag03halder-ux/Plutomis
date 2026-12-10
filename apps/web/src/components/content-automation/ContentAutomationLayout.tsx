"use client";

/**
 * Shared frame for the Content Automation suite. A layout route: the tab bar
 * stays mounted while the page underneath changes, and every existing URL
 * (/posts, /trends, /feed-automation) keeps working unchanged.
 */

import { useEffect, useRef } from "react";
import { Link, Outlet, useLocation } from "react-router-dom";
import { cn } from "@/lib/utils";
import { CONTENT_AUTOMATION_TABS, activeTab } from "@/components/content-automation/tabs";

export function ContentAutomationLayout() {
  const { pathname } = useLocation();
  const current = activeTab(pathname);
  const nav = useRef<HTMLElement>(null);

  // On a phone the tab bar scrolls sideways: keep the active tab in view.
  useEffect(() => {
    nav.current?.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView({ inline: "center", block: "nearest" });
  }, [pathname]);

  return (
    <div className="-m-5 flex flex-col">
      <div className="border-b bg-background px-6 pt-4">
        <div className="mx-auto w-full max-w-5xl">
          <p className="text-sm font-semibold tracking-tight">Content Automation</p>
          <nav ref={nav} aria-label="Content Automation" className="-mb-px mt-2 flex gap-1 overflow-x-auto">
            {CONTENT_AUTOMATION_TABS.map((tab) => {
              const active = current?.to === tab.to;
              return (
                <Link
                  key={tab.to}
                  to={tab.to}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "shrink-0 border-b-2 px-3 py-2 text-sm font-medium transition-colors",
                    active
                      ? "border-foreground text-foreground"
                      : "border-transparent text-muted-foreground hover:text-foreground",
                  )}
                >
                  {tab.label}
                </Link>
              );
            })}
          </nav>
        </div>
      </div>
      <Outlet />
    </div>
  );
}
