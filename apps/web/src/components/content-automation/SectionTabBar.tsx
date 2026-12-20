import { useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import { cn } from "@/lib/utils";

/**
 * The tab bar over a section whose pages are separate routes (Content, Keyword monitors). It sits at the same place on every page of the section, so the tabs do not
 * jump when the page underneath changes. On a phone it scrolls sideways and keeps the active tab in view.
 */
export function SectionTabBar({ title, tabs, active }: { title: string; tabs: { label: string; to: string }[]; active: string | null }) {
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    nav.current?.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView?.({ inline: "center", block: "nearest" });
  }, [active]);
  return (
    <div className="border-b bg-background px-6 pt-4">
      <p className="text-sm font-semibold tracking-tight">{title}</p>
      <nav ref={nav} aria-label={title} className="-mb-px mt-2 flex gap-1 overflow-x-auto">
        {tabs.map((tab) => {
          const on = active === tab.to;
          return (
            <Link
              key={tab.to}
              to={tab.to}
              aria-current={on ? "page" : undefined}
              className={cn("shrink-0 border-b-2 px-3 py-2 text-sm font-medium transition-colors", on ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}
            >
              {tab.label}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
