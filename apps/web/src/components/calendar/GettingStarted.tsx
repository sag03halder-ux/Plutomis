"use client";

import { Link } from "react-router-dom";
import { CheckCircle2Icon, CircleIcon } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useCalendarConnections } from "@/hooks/useCalendarConnections";
import { useMeetingTypes, useSchedules } from "@/hooks/useBooking";
import { cn } from "@/lib/utils";

/** A short checklist shown until the basics exist: weekly hours, a meeting type, and (optional) Google Calendar. */
export function GettingStarted() {
  const { user } = useAuth();
  const schedules = useSchedules();
  const types = useMeetingTypes();
  const connections = useCalendarConnections();
  if (schedules.isPending || types.isPending) return null;
  const hasHours = (schedules.data ?? []).some((s) => s.user_id === user?.id && s.weekly.length > 0);
  const hasType = (types.data ?? []).some((t) => t.is_active);
  const hasGoogle = (connections.data ?? []).some((c) => c.is_mine && c.status === "active");
  if (hasHours && hasType) return null;
  const steps = [
    { done: hasHours, label: "Set your weekly hours", text: "The times people can book.", to: "/calendar?tab=settings" },
    { done: hasType, label: "Create a meeting type", text: "For example a 30 minute intro call.", to: "/calendar?tab=settings&section=types" },
    { done: hasGoogle, label: "Connect Google Calendar (optional)", text: "Checks your busy time and adds Meet links.", to: "/settings?tab=calendar" },
  ];
  return (
    <section aria-labelledby="gs-title" className="rounded-xl border bg-card p-4">
      <h2 id="gs-title" className="text-sm font-semibold">Set up booking in three steps</h2>
      <ol className="mt-3 grid gap-3 sm:grid-cols-3">
        {steps.map((s, i) => (
          <li key={s.label}>
            <Link to={s.to} className={cn("flex items-start gap-3 rounded-lg border p-3 transition-colors hover:bg-muted", s.done && "bg-muted/40")}>
              {s.done ? <CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-emerald-600" aria-label="Done" /> : <CircleIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-label={`Step ${i + 1}, not done`} />}
              <span className="min-w-0">
                <span className="block text-sm font-medium">{s.label}</span>
                <span className="block text-xs text-muted-foreground">{s.text}</span>
              </span>
            </Link>
          </li>
        ))}
      </ol>
    </section>
  );
}
