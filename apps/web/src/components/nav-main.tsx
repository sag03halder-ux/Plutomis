"use client";

import { useCallback, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { ChevronRightIcon, PinIcon, XIcon } from "lucide-react";
import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarSeparator,
  useSidebar,
} from "@/components/ui/sidebar";
import { activeNavUrl, type NavItem, type NavSection } from "@/components/nav-config";
import { useUnreadTotal } from "@/hooks/useComms";
import { usePins } from "@/hooks/usePins";
import { isGroupOpen, NAV_STATE_KEY, parseNavState, toggleGroup, type NavGroupState } from "@/lib/nav-state";
import { cn } from "@/lib/utils";

/**
 * A group header stays at the top of the scrolling list while its group is on screen. On a short window the list scrolls, and this keeps the name of the
 * group you are in, and the next header coming up, in view. Plain in the icon rail, where the labels are hidden.
 */
const STICKY_LABEL = "sticky top-0 z-10 bg-sidebar group-data-[collapsible=icon]:static group-data-[collapsible=icon]:bg-transparent";

function loadState(): NavGroupState {
  try {
    return parseNavState(localStorage.getItem(NAV_STATE_KEY));
  } catch {
    return {};
  }
}

export function NavMain({ sections, footer, currentPath }: { sections: NavSection[]; footer?: NavItem[]; currentPath: string }) {
  const { isMobile, state } = useSidebar();
  // In the icon rail there are no labels to fold, so every item shows; the phone drawer is always the full sidebar.
  const railOnly = !isMobile && state === "collapsed";
  const activeUrl = activeNavUrl(currentPath, [...sections, ...(footer ? [{ label: "", items: footer }] : [])]);
  const unreadMessages = useUnreadTotal();
  const counts: Record<string, number> = { messages: unreadMessages };
  const countOf = (item: NavItem) => (item.badge ? counts[item.badge] ?? 0 : 0);
  const [groups, setGroups] = useState<NavGroupState>(loadState);
  const { pins, unpin } = usePins();
  const here = useLocation();
  const hereUrl = here.pathname + here.search;

  const toggle = useCallback((label: string, currentlyOpen: boolean) => {
    setGroups((prev) => {
      const next = toggleGroup(prev, label, currentlyOpen);
      try {
        localStorage.setItem(NAV_STATE_KEY, JSON.stringify(next));
      } catch {
        /* the fold lasts until reload */
      }
      return next;
    });
  }, []);

  const renderItem = (item: NavItem) => {
    const isActive = item.url === activeUrl;
    const Icon = item.icon;
    const count = countOf(item);
    const label = `${count} unread messages`;
    return (
      <SidebarMenuItem key={item.url}>
        <SidebarMenuButton
          isActive={isActive}
          asChild
          tooltip={item.title}
          className={cn(
            "relative cursor-pointer transition-colors",
            // The active item keeps its width (no weight change) and gets a bar on the left, so it is not colour alone.
            isActive && "bg-primary/10 font-medium text-primary hover:bg-primary/15 hover:text-primary before:absolute before:left-0 before:top-1.5 before:h-[calc(100%-0.75rem)] before:w-0.5 before:rounded-full before:bg-primary",
          )}
        >
          <Link to={item.url} aria-current={isActive ? "page" : undefined}>
            <Icon className="size-4 shrink-0" />
            <span>{item.title}</span>
          </Link>
        </SidebarMenuButton>
        {item.badge && count > 0 && (
          <SidebarMenuBadge className="bg-primary text-primary-foreground" aria-label={label}>
            {count > 99 ? "99+" : count}
          </SidebarMenuBadge>
        )}
      </SidebarMenuItem>
    );
  };

  return (
    <>
      {pins.length > 0 && (
        <SidebarGroup className="py-1">
          <SidebarGroupLabel className={STICKY_LABEL}>Pinned</SidebarGroupLabel>
          <SidebarMenu>
            {pins.slice(0, railOnly ? 3 : pins.length).map((pin) => {
              const isActive = hereUrl === pin.url;
              return (
                <SidebarMenuItem key={pin.url}>
                  <SidebarMenuButton asChild isActive={isActive} tooltip={pin.title} className="pr-8">
                    <Link to={pin.url} aria-current={isActive ? "page" : undefined}>
                      <PinIcon className="size-4 shrink-0" />
                      <span className="truncate">{pin.title}</span>
                    </Link>
                  </SidebarMenuButton>
                  <SidebarMenuAction aria-label={`Unpin ${pin.title}`} title={`Unpin ${pin.title}`} onClick={() => unpin(pin.url)} className="text-muted-foreground">
                    <XIcon />
                  </SidebarMenuAction>
                </SidebarMenuItem>
              );
            })}
          </SidebarMenu>
        </SidebarGroup>
      )}

      {sections.map((section, index) => {
        const holdsActive = section.items.some((i) => i.url === activeUrl);
        const open = !section.collapsible || railOnly || isGroupOpen(groups, section.label, section.defaultOpen ?? true, holdsActive);
        const waiting = section.items.reduce((n, i) => n + countOf(i), 0);
        const id = `nav-group-${section.label || "top"}`.replace(/\s+/g, "-").toLowerCase();
        return (
          <SidebarGroup key={section.label || "top"} className="py-1">
            {/* In the icon rail the labels are gone, so a thin line keeps the groups apart. */}
            {index > 0 && <SidebarSeparator className="mx-0 mb-1 hidden group-data-[collapsible=icon]:block" />}
            {section.label &&
              (section.collapsible && !railOnly ? (
                <SidebarGroupLabel asChild className={STICKY_LABEL}>
                  <button
                    type="button"
                    aria-expanded={open}
                    aria-controls={id}
                    disabled={holdsActive}
                    onClick={() => toggle(section.label, open)}
                    className="w-full justify-between hover:text-sidebar-foreground disabled:cursor-default"
                  >
                    <span className="flex items-center gap-1.5">
                      {section.label}
                      {!open && waiting > 0 && <span aria-label={`${waiting} waiting in ${section.label}`} className="size-1.5 rounded-full bg-primary" />}
                    </span>
                    <ChevronRightIcon aria-hidden className={cn("size-3.5 transition-transform", open && "rotate-90", holdsActive && "opacity-0")} />
                  </button>
                </SidebarGroupLabel>
              ) : (
                <SidebarGroupLabel className={STICKY_LABEL}>{section.label}</SidebarGroupLabel>
              ))}
            {open && <SidebarMenu id={id}>{section.items.map(renderItem)}</SidebarMenu>}
          </SidebarGroup>
        );
      })}
    </>
  );
}

/** Settings and other account links, at the bottom of the sidebar above the user menu. */
export function NavFooterLinks({ items, currentPath }: { items: NavItem[]; currentPath: string }) {
  const activeUrl = activeNavUrl(currentPath, [{ label: "", items }]);
  return (
    <SidebarMenu>
      {items.map((item) => {
        const isActive = item.url === activeUrl;
        const Icon = item.icon;
        return (
          <SidebarMenuItem key={item.url}>
            <SidebarMenuButton
              asChild
              isActive={isActive}
              tooltip={item.title}
              className={cn("relative", isActive && "bg-primary/10 font-medium text-primary hover:bg-primary/15 hover:text-primary before:absolute before:left-0 before:top-1.5 before:h-[calc(100%-0.75rem)] before:w-0.5 before:rounded-full before:bg-primary")}
            >
              <Link to={item.url} aria-current={isActive ? "page" : undefined}>
                <Icon className="size-4 shrink-0" />
                <span>{item.title}</span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        );
      })}
    </SidebarMenu>
  );
}
