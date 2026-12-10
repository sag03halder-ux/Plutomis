import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { BellIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { isUnread, safeActionPath, timeAgo, type AppNotification } from "@/lib/notifications";

const API_URL = (() => {
  const raw = (import.meta as any).env?.VITE_API_URL;
  return typeof raw === "string" && raw ? raw.replace(/\/$/, "") : "";
})();

/** The bell in the header: the user's notifications, newest first, with a dot only while something is unread. */
export function NotificationBell() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<AppNotification[]>([]);
  const [unread, setUnread] = useState(0);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${API_URL}/api/v1/notifications?limit=10`, { credentials: "include" });
      const data = await res.json();
      if (data?.success) { setItems(data.notifications ?? []); setUnread(Number(data.unread_count ?? 0)); }
    } catch {
      /* the bell stays as it was */
    }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => { if (document.visibilityState === "visible") void load(); }, 60_000);
    return () => clearInterval(t);
  }, [load]);

  const markRead = async (ids: string[] | "all") => {
    try {
      await fetch(`${API_URL}/api/v1/notifications/read`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(ids === "all" ? { mark_all_read: true } : { notification_ids: ids }),
      });
    } catch {
      /* it will show as unread again on the next load */
    }
    void load();
  };

  const openItem = (n: AppNotification) => {
    if (isUnread(n)) void markRead([n.id]);
    const path = safeActionPath(n.action_url);
    setOpen(false);
    if (path) navigate(path);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" className="size-7 relative" data-testid="notification-bell">
          <BellIcon className="size-3.5" />
          {unread > 0 && <span className="absolute top-1 right-1 size-1.5 rounded-full bg-primary" data-testid="notification-dot" />}
          <span className="sr-only">{unread > 0 ? `Notifications, ${unread} unread` : "Notifications"}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-0" data-testid="notification-panel">
        <div className="flex items-center justify-between border-b px-3 py-2">
          <span className="text-sm font-medium">Notifications</span>
          {unread > 0 && <button className="text-xs text-primary hover:underline" onClick={() => void markRead("all")}>Mark all read</button>}
        </div>
        <div className="max-h-96 overflow-y-auto">
          {items.length === 0 && <p className="px-3 py-8 text-center text-sm text-muted-foreground">Nothing new.</p>}
          {items.map((n) => (
            <button key={n.id} onClick={() => openItem(n)} className="flex w-full gap-2 border-b px-3 py-3 text-left last:border-0 hover:bg-muted/50">
              <span className={`mt-1.5 size-1.5 shrink-0 rounded-full ${isUnread(n) ? "bg-primary" : "bg-transparent"}`} />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium leading-snug">{n.title}</span>
                <span className="mt-0.5 block text-xs text-muted-foreground">{n.body}</span>
                <span className="mt-1 block text-[11px] text-muted-foreground">
                  {timeAgo(n.created_at)}{safeActionPath(n.action_url) && n.action_label ? ` · ${n.action_label}` : ""}
                </span>
              </span>
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
