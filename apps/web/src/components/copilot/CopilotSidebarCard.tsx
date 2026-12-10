"use client";

/**
 * Xupy at the top of the app sidebar, right under the workspace switcher: a card about twice the height of a nav row with Xupy's face
 * (a blue circle), its name, one line about what it does, the Ctrl J hint and a count when approvals wait. It opens the same
 * side panel as the header button and Ctrl+J. In the icon rail it shrinks to the face with a tooltip; in the phone drawer it is also on top.
 */

import { useNavigate, useLocation } from "react-router-dom";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useSidebar } from "@/components/ui/sidebar";
import { Kbd } from "@/components/ui/kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { isMac } from "@/lib/shortcuts";
import { isCopilotPath } from "@/lib/copilot-layout";
import { CopilotAvatar } from "./CopilotAvatar";
import { useCopilotOptional } from "./CopilotProvider";

export const COPILOT_CARD_SUBTITLE = "Ask, or tell me what to set up";

export function cardBadge(total: number | undefined | null, readOnly?: boolean): string | null {
  if (!total || readOnly) return null;
  return total > 99 ? "99+" : String(total);
}

export interface CopilotCardViewProps {
  name: string;
  workspaceId: string | null | undefined;
  /** the icon rail: just the face */
  collapsed: boolean;
  /** approvals waiting, already formatted ("3", "99+"), or null */
  badge: string | null;
  /** the panel is open, or this is Xupy page */
  active: boolean;
  hint: string;
  onOpen: () => void;
}

/** The presentational card. Everything it shows comes in as props, so it renders the same in tests and in the app. */
export function CopilotCardView({ name, workspaceId, collapsed, badge, active, hint, onOpen }: CopilotCardViewProps) {
  const label = `Open ${name}`;
  const face = (
    <span className={cn("relative shrink-0", !collapsed && "-mx-2.5")}>
      <CopilotAvatar workspaceId={workspaceId} name={name} size={collapsed ? 32 : 56} />
      {badge && (
        <span data-testid="copilot-card-badge" className="absolute -right-1.5 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-none text-primary-foreground ring-2 ring-sidebar" aria-hidden>{badge}</span>
      )}
    </span>
  );
  const button = (
    <button
      type="button"
      onClick={onOpen}
      aria-label={badge ? `${label}, ${badge} waiting for you` : label}
      aria-expanded={active}
      title={collapsed ? undefined : `${label} (${hint})`}
      data-testid="copilot-sidebar-card"
      data-collapsed={collapsed ? "true" : "false"}
      className={cn(
        "group/copilot flex w-full items-center rounded-xl border bg-card text-left shadow-sm outline-none transition-colors",
        "hover:border-primary/40 hover:bg-primary/5 focus-visible:ring-2 focus-visible:ring-sidebar-ring",
        active && "border-primary/40 bg-primary/5",
        collapsed ? "size-10 justify-center rounded-lg p-0" : "h-[4.75rem] gap-2.5 pl-2 pr-1.5",
      )}
    >
      {face}
      {!collapsed && (
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-sm font-semibold leading-tight">{name}</span>
            <Kbd className="h-[18px] shrink-0 px-1 text-[10px] opacity-80 transition-opacity group-hover/copilot:opacity-100" aria-label={`Shortcut ${hint}`}>{hint}</Kbd>
          </span>
          <span className="mt-1 line-clamp-2 block text-[11px] leading-snug tracking-tight text-muted-foreground">{COPILOT_CARD_SUBTITLE}</span>
        </span>
      )}
    </button>
  );
  if (!collapsed) return button;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side="right" align="center">{name}<Kbd className="ml-2">{hint}</Kbd></TooltipContent>
    </Tooltip>
  );
}

/** The connected card: reads Xupy store, the sidebar state and the router. Renders nothing outside Xupy provider. */
export function CopilotSidebarCard() {
  const copilot = useCopilotOptional();
  const { workspaceId } = useWorkspace();
  const { state, isMobile, setOpenMobile } = useSidebar();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  if (!copilot) return null;
  const collapsed = !isMobile && state === "collapsed";
  const onPage = isCopilotPath(pathname);
  const hint = isMac() ? "⌘J" : "Ctrl J";
  return (
    <div className={cn("pb-1 pt-2", collapsed ? "px-1.5" : "px-2")}>
      <CopilotCardView
        name={copilot.name}
        workspaceId={workspaceId}
        collapsed={collapsed}
        badge={cardBadge(copilot.approvals?.total, copilot.approvals?.read_only)}
        active={copilot.panelOpen || onPage}
        hint={hint}
        onOpen={() => {
          if (isMobile) setOpenMobile(false);
          if (onPage) navigate("/copilot"); else copilot.togglePanel();
        }}
      />
    </div>
  );
}
