"use client";

import { Link } from "react-router-dom";
import { AlertTriangleIcon, CalendarCheck2Icon, InfoIcon } from "lucide-react";
import { useCalendarConnections } from "@/hooks/useCalendarConnections";
import { isCalendarUnavailable } from "@/lib/api/calendar-api";
import { cn } from "@/lib/utils";

/**
 * One line that says how the calendar is wired: local mode (no Google connection), a connection that needs renewing (booking is
 * paused for that host so nobody is double booked), or connected. Nothing is shown while it loads or when the status cannot be read.
 */
export function CalendarStatusBanner({ busyShown }: { busyShown: boolean | null }) {
  const q = useCalendarConnections();
  if (q.isPending) return null;
  const unavailable = isCalendarUnavailable(q.error);
  if (q.isError && !unavailable) return null;

  const mine = (q.data ?? []).filter((c) => c.is_mine);
  const broken = mine.find((c) => c.needs_reconnect || c.status !== "active");
  const active = mine.find((c) => c.status === "active" && !c.needs_reconnect);

  let tone: "info" | "warn" | "ok" = "info";
  let title = "";
  let text = "";
  let action: { to: string; label: string } | null = { to: "/settings?tab=calendar", label: "Open calendar settings" };

  if (unavailable) {
    title = "Local mode";
    text = "Google Calendar is not switched on for this server. Meetings are saved in Plutomis only.";
    action = null;
  } else if (broken) {
    tone = "warn";
    title = "Google Calendar needs to be reconnected";
    text = `The connection for ${broken.account_email} stopped working, so booking is paused for you and nobody can be double booked. Your meetings stay here.`;
    action = { to: "/settings?tab=calendar", label: "Reconnect" };
  } else if (!active) {
    title = "Local mode";
    text = "No Google Calendar is connected. Meetings are saved in Plutomis only, with no calendar events or Meet links.";
    action = { to: "/settings?tab=calendar", label: "Connect Google Calendar" };
  } else {
    tone = "ok";
    title = `Connected to Google Calendar (${active.account_email})`;
    text = busyShown === false ? "New meetings are written to your calendar and checked for conflicts. Your busy time from Google is not shown on this page yet." : "New meetings are written to your calendar and checked for conflicts.";
    action = null;
  }

  const Icon = tone === "warn" ? AlertTriangleIcon : tone === "ok" ? CalendarCheck2Icon : InfoIcon;
  return (
    <div
      role={tone === "warn" ? "alert" : "status"}
      className={cn("flex flex-wrap items-start gap-x-3 gap-y-2 rounded-xl border px-4 py-2.5", tone === "warn" && "border-amber-500/40 bg-amber-500/5", tone === "ok" && "bg-card", tone === "info" && "bg-muted/40")}
    >
      <Icon className={cn("mt-0.5 size-4 shrink-0", tone === "warn" ? "text-amber-600" : tone === "ok" ? "text-emerald-600" : "text-muted-foreground")} aria-hidden />
      {/* the text keeps at least 14rem; on a phone the link goes under it instead of squeezing it to a word per line */}
      <p className="min-w-0 flex-[1_1_14rem] text-sm text-muted-foreground">
        <span className="font-medium text-foreground">{title}. </span>
        {text}
      </p>
      {action && <Link to={action.to} className="shrink-0 text-sm font-medium text-primary underline-offset-2 hover:underline">{action.label}</Link>}
    </div>
  );
}
