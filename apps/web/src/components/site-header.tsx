"use client";

import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { MonitorIcon, MoonIcon, PinIcon, PinOffIcon, SearchIcon, SparklesIcon, SunIcon } from "lucide-react";
import { useTheme } from "next-themes";
import { Separator } from "@/components/ui/separator";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { NotificationBell } from "@/components/notifications/NotificationBell";
import { CreditsMeter } from "@/components/credits/CreditsMeter";
import { useCommandMenu } from "@/components/command-menu/CommandMenuContext";
import { useCurrentPage } from "@/components/ds/page-title";
import { useCopilot } from "@/components/copilot/CopilotProvider";
import { usePins } from "@/hooks/usePins";
import { isMac } from "@/lib/shortcuts";

export const AGENT_PATH = "/copilot";

/**
 * The app header: search (opens the command menu), "Ask <name>" (opens Pluto side panel from any page), pin for the current
 * page, the notification bell and the theme choice. Page level actions live in the page's own header, not here.
 */
export function SiteHeader() {
  const { theme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  const { openCommandMenu } = useCommandMenu();
  const location = useLocation();
  const { name: copilotName, togglePanel, panelOpen, approvals } = useCopilot();
  const navigate = useNavigate();
  const page = useCurrentPage();
  const { isPinned, pin, unpin } = usePins();

  useEffect(() => {
    setMounted(true);
  }, []);

  const mod = mounted && isMac() ? "⌘" : "Ctrl ";
  const here = location.pathname + location.search;
  const canPin = !!page && location.pathname !== "/" && !location.pathname.startsWith("/dev/");
  const pinned = isPinned(here);
  const ThemeIcon = mounted && theme === "dark" ? MoonIcon : mounted && theme === "system" ? MonitorIcon : SunIcon;

  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b bg-background px-4 sm:gap-3 lg:px-6 print:hidden">
      {/* On desktop the collapse button lives in the sidebar; on a phone the sidebar is a closed drawer, so it stays here. */}
      <SidebarTrigger className="-ml-1 md:hidden" />
      <Separator orientation="vertical" className="mx-1 data-[orientation=vertical]:h-4 md:hidden" />

      {/* Search: opens the command menu */}
      <div className="min-w-0 max-w-sm flex-1">
        <button
          type="button"
          onClick={openCommandMenu}
          className="flex h-8 w-full items-center gap-2 rounded-md border bg-muted/50 px-2.5 text-left text-sm text-muted-foreground transition-colors hover:bg-muted"
        >
          <SearchIcon aria-hidden className="size-4 shrink-0" />
          <span className="flex-1 truncate">Search</span>
          <Kbd className="hidden sm:inline-flex">{mod}K</Kbd>
        </button>
      </div>

      <div className="ml-auto flex shrink-0 items-center gap-1">
        {/* AI credits: only where credits are enforced; renders nothing otherwise. On a phone it shrinks to the number. Pluto's own page shows it in its header. */}
        {!location.pathname.startsWith(AGENT_PATH) && <CreditsMeter variant="chip" compact className="mr-1" />}
        <Button
          variant="outline"
          size="sm"
          className="relative"
          onClick={() => (location.pathname.startsWith(AGENT_PATH) ? navigate(AGENT_PATH) : togglePanel())}
          aria-label={`Ask ${copilotName}`}
          aria-expanded={panelOpen}
          title={`Ask ${copilotName} (${mod}J)`}
          data-testid="copilot-button"
        >
          <SparklesIcon aria-hidden />
          <span className="hidden max-w-[10rem] truncate sm:inline">Ask {copilotName}</span>
          <Kbd className="hidden lg:inline-flex">{mod}J</Kbd>
          {!!approvals?.total && !approvals.read_only && <span className="absolute -right-2 -top-2 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-none text-primary-foreground" aria-label={`${approvals.total} waiting for you`}>{approvals.total > 99 ? "99+" : approvals.total}</span>}
        </Button>
        {canPin && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon" className="size-8" aria-pressed={pinned} aria-label={pinned ? `Unpin ${page}` : `Pin ${page} to the sidebar`} onClick={() => (pinned ? unpin(here) : pin({ url: here, title: page! }))}>
                {pinned ? <PinOffIcon /> : <PinIcon />}
              </Button>
            </TooltipTrigger>
            <TooltipContent>{pinned ? "Unpin from the sidebar" : "Pin to the sidebar"}</TooltipContent>
          </Tooltip>
        )}
        <NotificationBell />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="size-8" aria-label="Theme">
              <ThemeIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-36">
            <DropdownMenuRadioGroup value={theme ?? "system"} onValueChange={setTheme}>
              <DropdownMenuRadioItem value="light"><SunIcon className="mr-2 size-4" />Light</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="dark"><MoonIcon className="mr-2 size-4" />Dark</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="system"><MonitorIcon className="mr-2 size-4" />System</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}
