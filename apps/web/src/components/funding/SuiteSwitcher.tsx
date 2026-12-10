"use client";

import { BanknoteIcon, BriefcaseBusinessIcon, CheckIcon, ChevronsUpDownIcon, LockIcon, SendIcon, TrendingUpIcon, type LucideIcon } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";
import type { SuiteId } from "@/lib/funding-suite";

/** What the selector shows for each suite: the name, one plain line about it, its icon and the colour of its icon tile (readable in light and dark). */
export const SUITE_META: Record<SuiteId, { label: string; description: string; icon: LucideIcon; tile: string }> = {
  outreach: { label: "Outreach", description: "LinkedIn and email", icon: SendIcon, tile: "bg-sidebar-primary text-sidebar-primary-foreground" },
  funding: { label: "Funding", description: "Raise from investors", icon: BanknoteIcon, tile: "bg-emerald-600 text-white dark:bg-emerald-500 dark:text-emerald-950" },
  recruit: { label: "Recruit", description: "Hire with LinkedIn", icon: BriefcaseBusinessIcon, tile: "bg-violet-600 text-white dark:bg-violet-400 dark:text-violet-950" },
  career: { label: "Career", description: "Find your next job", icon: TrendingUpIcon, tile: "bg-orange-600 text-white dark:bg-orange-400 dark:text-orange-950" },
};

/** The order the suites are listed in (Outreach first), whatever order the caller passes. */
const ORDER: SuiteId[] = ["outreach", "funding", "recruit", "career"];

/**
 * A suite the workspace does not have, listed at the bottom of the menu under "More suites". `action` is the short word shown on the right ("Try it",
 * "Upgrade") and `onSelect` what pressing it does (open Plans; it never switches suite). Nothing is drawn when the list is empty.
 */
export interface LockedSuite {
  id: SuiteId;
  label: string;
  action: string;
  onSelect: () => void;
}

/**
 * The suite selector in the sidebar, built like the workspace selector above it: one full-width 48px button (icon tile in the suite's colour, name, a short
 * line, a chevron) that opens a menu of the suites that are on, each with its icon, name and line, and a check on the current one. Radix's menu gives the
 * keyboard (arrow keys, Home and End, Enter and Space, Esc, type a letter to jump) and the roles (menu, menuitemradio). Picking the current suite does
 * nothing; picking another reports it through `onChange`. Drawn only when more than one suite is on (with one there is nothing to choose). In the icon rail
 * only the tile shows (the tooltip and the accessible name say which suite) and it opens the same menu; on a phone the menu opens below the button.
 * `lockedSuites` is an optional section at the bottom of the menu for suites the workspace does not have.
 */
export function SuiteSwitcher({
  suite,
  onChange,
  suites = ["outreach", "funding"],
  lockedSuites = [],
}: {
  suite: SuiteId;
  onChange: (next: SuiteId) => void;
  suites?: SuiteId[];
  lockedSuites?: LockedSuite[];
}) {
  const { isMobile } = useSidebar();
  const options = ORDER.filter((id) => suites.includes(id));
  if (options.length < 2) return null;
  const current = SUITE_META[options.includes(suite) ? suite : options[0]!];
  const CurrentIcon = current.icon;
  return (
    <div className="border-b border-sidebar-border px-2 py-2">
      <SidebarMenu>
        <SidebarMenuItem>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <SidebarMenuButton
                size="lg"
                tooltip={`Suite: ${current.label}`}
                aria-label={`Suite: ${current.label}. Change suite`}
                data-testid="suite-selector"
                className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
              >
                <div className={cn("flex aspect-square size-8 items-center justify-center rounded-lg", current.tile)}>
                  <CurrentIcon className="size-4" aria-hidden />
                </div>
                <div className="grid flex-1 text-left text-sm leading-tight">
                  <span className="truncate font-semibold">{current.label}</span>
                  <span className="truncate text-xs text-muted-foreground">{current.description}</span>
                </div>
                <ChevronsUpDownIcon className="ml-auto size-4" aria-hidden />
              </SidebarMenuButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              className="w-[--radix-dropdown-menu-trigger-width] min-w-64 rounded-lg"
              align="start"
              side={isMobile ? "bottom" : "right"}
              sideOffset={4}
            >
              <DropdownMenuLabel className="px-2 py-1.5 text-xs font-medium text-muted-foreground">Suites</DropdownMenuLabel>
              {options.map((id) => {
                const meta = SUITE_META[id];
                const Icon = meta.icon;
                const selected = id === suite;
                return (
                  <DropdownMenuItem
                    key={id}
                    role="menuitemradio"
                    aria-checked={selected}
                    textValue={meta.label}
                    onSelect={() => {
                      if (!selected) onChange(id);
                    }}
                    className="gap-2 p-2 max-md:py-2.5"
                  >
                    <div className={cn("flex size-6 shrink-0 items-center justify-center rounded-md", meta.tile)}>
                      <Icon className="size-3.5" aria-hidden />
                    </div>
                    <div className="grid min-w-0 flex-1 leading-tight">
                      <span className="truncate text-sm font-medium">{meta.label}</span>
                      <span className="truncate text-xs text-muted-foreground">{meta.description}</span>
                    </div>
                    {selected && <CheckIcon className="ml-auto size-4 text-primary" aria-hidden />}
                  </DropdownMenuItem>
                );
              })}
              {lockedSuites.length > 0 && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel className="px-2 py-1.5 text-xs font-medium text-muted-foreground">More suites</DropdownMenuLabel>
                  {lockedSuites.map((s) => (
                    <DropdownMenuItem
                      key={s.id}
                      textValue={s.label}
                      aria-label={`${s.label}, locked. ${s.action}`}
                      data-testid={`locked-suite-${s.id}`}
                      onSelect={() => s.onSelect()}
                      className="gap-2 p-2 max-md:py-2.5"
                    >
                      <div className="flex size-6 shrink-0 items-center justify-center rounded-md border bg-transparent text-muted-foreground">
                        <LockIcon className="size-3.5" aria-hidden />
                      </div>
                      <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{s.label}</span>
                      <span className="ml-auto shrink-0 rounded-md bg-secondary px-1.5 py-0.5 text-xs font-medium text-foreground">{s.action}</span>
                    </DropdownMenuItem>
                  ))}
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </SidebarMenuItem>
      </SidebarMenu>
    </div>
  );
}
