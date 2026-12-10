"use client";

import { Link } from "react-router-dom";
import { BanknoteIcon, BriefcaseBusinessIcon, BriefcaseIcon, LockIcon, type LucideIcon } from "lucide-react";
import { useSuitePlans } from "@/hooks/useSuitePlans";
import { lockedSuites, suiteNote } from "@/lib/suite-plans";
import type { PaidSuiteKey } from "@/lib/api/suite-plans-api";
import { cn } from "@/lib/utils";

const ICONS: Record<PaidSuiteKey, LucideIcon> = { funding: BanknoteIcon, recruit: BriefcaseBusinessIcon, career: BriefcaseIcon };
const plansLink = (suite: PaidSuiteKey) => `/settings?tab=plans&suite=${suite}`;

export interface LockedSuiteItem {
  id: PaidSuiteKey;
  label: string;
  /** "Try it" when a free trial is on offer, "Upgrade" otherwise */
  action: "Try it" | "Upgrade";
  /** where pressing it goes (Settings > Plans, nothing starts from here) */
  to: string;
}

/**
 * The locked suites as plain data, for any switcher to draw: today the small "More suites" block below, and the dropdown suite selector's optional bottom
 * section when that lands (it can take this list as it is). Empty with SUITE_PLANS off, while loading and on an error.
 */
export function useLockedSuiteItems(): LockedSuiteItem[] {
  const { data } = useSuitePlans();
  if (!data?.enabled) return [];
  return lockedSuites(data.suites).map((s) => ({ id: s.suite, label: s.label, action: s.cta === "try" ? "Try it" : "Upgrade", to: plansLink(s.suite) }));
}

/**
 * Under the suite switcher, only when SUITE_PLANS is on: the suites this workspace does not have, drawn locked with "Try it" (a free trial is on offer) or
 * "Upgrade". Pressing one only opens Settings > Plans, nothing starts from here. In the icon rail only the lock icons show (the name is the tooltip and the
 * accessible name). Draws nothing with the flag off, while loading, and on an error.
 */
export function LockedSuites() {
  const locked = useLockedSuiteItems();
  if (locked.length === 0) return null;
  return (
    <nav aria-label="More suites" data-testid="locked-suites" className="mx-2 flex flex-col gap-0.5 group-data-[collapsible=icon]:mx-0">
      <p className="px-2 pt-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground group-data-[collapsible=icon]:hidden">More suites</p>
      {locked.map((s) => {
        const Icon = ICONS[s.id];
        const cta = s.action;
        return (
          <Link
            key={s.id}
            to={s.to}
            aria-label={`${s.label}, locked. ${cta}`}
            title={`${s.label}: ${cta}`}
            data-testid={`locked-${s.id}`}
            className={cn(
              "flex h-8 items-center gap-2 rounded-md px-2 text-sm text-muted-foreground transition-colors max-md:h-11",
              "hover:bg-sidebar-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring",
              "group-data-[collapsible=icon]:justify-center",
            )}
          >
            <span className="relative flex size-4 shrink-0 items-center justify-center">
              <Icon className="size-4" aria-hidden />
              <LockIcon className="absolute -bottom-1 -right-1 size-2.5 rounded-full bg-sidebar text-foreground" aria-hidden />
            </span>
            <span className="min-w-0 flex-1 truncate group-data-[collapsible=icon]:hidden">{s.label}</span>
            <span className="shrink-0 rounded-full bg-sidebar-accent px-2 py-0.5 text-[11px] font-medium text-foreground group-data-[collapsible=icon]:hidden">{cta}</span>
          </Link>
        );
      })}
    </nav>
  );
}

/** One line for the suite that is open now when it is on a trial, failing to pay, ending, or read only. Nothing when all is well. */
export function SuiteNote({ suite }: { suite: string }) {
  const { data } = useSuitePlans();
  if (!data?.enabled) return null;
  const entry = data.suites.find((s) => s.suite === suite);
  if (!entry) return null;
  const note = suiteNote(entry);
  if (!note) return null;
  return (
    <Link
      to={plansLink(entry.suite)}
      data-testid="suite-note"
      className="mx-2 flex flex-col gap-0.5 rounded-md border bg-card px-2.5 py-2 text-xs hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring group-data-[collapsible=icon]:hidden"
    >
      <span className="text-foreground">{note.text}</span>
      <span className="font-medium text-primary">{note.cta}</span>
    </Link>
  );
}
