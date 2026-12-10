"use client";

import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { BellIcon, CheckCheckIcon } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { useNotifications } from "@/hooks/useNotifications";
import { isNotificationRead, type NotificationRow } from "@/lib/api/notifications-api";
import { cn } from "@/lib/utils";
import { friendlyDates } from "@/lib/notification-text";

/** An in-app path for the row's link, or null. External and non-http(s) targets are ignored. */
function internalPath(actionUrl: string | null): string | null {
  if (!actionUrl) return null;
  if (actionUrl.startsWith("/") && !actionUrl.startsWith("//")) return actionUrl;
  try {
    const url = new URL(actionUrl);
    if (url.origin === window.location.origin) return url.pathname + url.search + url.hash;
  } catch {
    // not a URL
  }
  return null;
}

/** created_at comes from MySQL without a zone; treat it as UTC. */
function timeAgo(createdAt: string | null): string {
  if (!createdAt) return "";
  const hasZone = /[zZ]|[+-]\d{2}:?\d{2}$/.test(createdAt);
  const date = new Date(hasZone ? createdAt : createdAt.replace(" ", "T") + "Z");
  return Number.isNaN(date.getTime()) ? "" : formatDistanceToNow(date, { addSuffix: true });
}

export function NotificationBell() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const { notifications, unreadCount, isLoading, isError, markOne, markAll, markAllPending } = useNotifications();

  const handleSelect = (n: NotificationRow) => {
    if (!isNotificationRead(n)) markOne(n.id);
    const path = internalPath(n.action_url);
    if (path) {
      setOpen(false);
      navigate(path);
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" className="size-8 relative">
          <BellIcon className="size-4" />
          {unreadCount > 0 && (
            <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-xs font-semibold leading-none text-primary-foreground">
              {unreadCount > 99 ? "99+" : unreadCount}
            </span>
          )}
          <span className="sr-only">{unreadCount > 0 ? `Notifications, ${unreadCount} unread` : "Notifications"}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={8} className="w-[min(20rem,calc(100vw-1rem))] p-0">
        <div className="flex items-center justify-between border-b px-3 py-2">
          <span className="text-sm font-semibold">Notifications</span>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 gap-1 px-2 text-xs"
            disabled={unreadCount === 0 || markAllPending}
            onClick={markAll}
          >
            <CheckCheckIcon className="size-3.5" />
            Mark all read
          </Button>
        </div>

        {isLoading ? (
          <div className="space-y-3 p-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-10 w-full" />
            ))}
          </div>
        ) : isError && notifications.length === 0 ? (
          <p className="px-3 py-8 text-center text-sm text-muted-foreground">Could not load notifications.</p>
        ) : notifications.length === 0 ? (
          <p className="px-3 py-8 text-center text-sm text-muted-foreground">You are all caught up.</p>
        ) : (
          <ScrollArea className="max-h-96">
            <ul>
              {notifications.map((n) => {
                const unread = !isNotificationRead(n);
                const linked = internalPath(n.action_url) !== null;
                return (
                  <li key={n.id} className="border-b last:border-b-0">
                    <button
                      type="button"
                      onClick={() => handleSelect(n)}
                      className={cn(
                        "flex w-full gap-2 px-3 py-2.5 text-left transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none",
                        unread && "bg-primary/5",
                        !linked && !unread && "cursor-default",
                      )}
                    >
                      <span
                        aria-hidden
                        className={cn("mt-1.5 size-1.5 shrink-0 rounded-full", unread ? "bg-primary" : "bg-transparent")}
                      />
                      <span className="min-w-0 flex-1">
                        <span className={cn("line-clamp-2 break-words text-sm [overflow-wrap:anywhere]", unread && "font-semibold")}>
                          {friendlyDates(n.title) || "Notification"}
                        </span>
                        {n.body && <span className="line-clamp-3 break-words text-xs text-muted-foreground [overflow-wrap:anywhere]">{friendlyDates(n.body)}</span>}
                        <span className="mt-0.5 block text-[11px] text-muted-foreground">{timeAgo(n.created_at)}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </ScrollArea>
        )}
      </PopoverContent>
    </Popover>
  );
}
