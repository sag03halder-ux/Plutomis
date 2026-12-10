"use client";

import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ChevronRightIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { usePageTitle } from "./page-title";

export interface Crumb {
  label: string;
  to?: string;
}

/**
 * The header every page starts with: the page's only h1 (and its document title), an optional status badge and one line
 * of description or freshness ("12 posts need review", "Updated 2 min ago"), actions on the right, and an optional tab bar
 * underneath. One primary action, up to two secondary ones; anything more goes in an overflow menu. On a phone the actions
 * wrap under the title.
 */
export function PageHeader({
  title,
  description,
  status,
  breadcrumb,
  actions,
  tabs,
  documentTitle,
  className,
}: {
  title: string;
  description?: ReactNode;
  /** A StatusBadge next to the title. */
  status?: ReactNode;
  /** Detail pages: the path back ("Campaigns / QA outbound"). The last crumb is the current page and has no link. */
  breadcrumb?: Crumb[];
  /** Buttons, right aligned. Primary last. */
  actions?: ReactNode;
  /** RouteTabs or SavedViewTabs, placed directly under the header. */
  tabs?: ReactNode;
  /** When the browser tab should say something other than the title (for example the record's name). */
  documentTitle?: string;
  className?: string;
}) {
  usePageTitle(documentTitle ?? title);
  return (
    <header className={cn("flex flex-col gap-3", className)}>
      {breadcrumb && breadcrumb.length > 0 && (
        <nav aria-label="Breadcrumb">
          <ol className="flex flex-wrap items-center gap-1 text-sm text-muted-foreground">
            {breadcrumb.map((c, i) => {
              const last = i === breadcrumb.length - 1;
              return (
                <li key={`${c.label}-${i}`} className="flex items-center gap-1">
                  {c.to && !last ? (
                    <Link to={c.to} className="rounded-sm hover:text-foreground hover:underline">
                      {c.label}
                    </Link>
                  ) : (
                    <span aria-current={last ? "page" : undefined} className={last ? "text-foreground" : undefined}>
                      {c.label}
                    </span>
                  )}
                  {!last && <ChevronRightIcon aria-hidden className="size-3.5" />}
                </li>
              );
            })}
          </ol>
        </nav>
      )}
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="min-w-0 flex-[1_1_18rem]">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="min-w-0 text-2xl font-semibold leading-8 tracking-tight">{title}</h1>
            {status}
          </div>
          {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {tabs}
    </header>
  );
}
