"use client";

import { useMemo, useState } from "react";
import { SearchIcon } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useBookingList, useViewerTimeZone } from "@/hooks/useBooking";
import { formatInstant } from "@/lib/calendar-time";
import { cn } from "@/lib/utils";

/** Pick one booked meeting (recent first, then upcoming). Recordings only ever belong to a booked meeting. */
export function BookingPicker({ value, onChange }: { value: string | null; onChange: (id: string | null) => void }) {
  const [tz] = useViewerTimeZone();
  const [q, setQ] = useState("");
  const past = useBookingList({ range: "past", limit: 50 });
  const upcoming = useBookingList({ range: "upcoming", limit: 20 });
  const rows = useMemo(() => {
    const all = [...(past.data?.bookings ?? []), ...(upcoming.data?.bookings ?? [])].filter((b) => b.status !== "cancelled" && b.status !== "rescheduled");
    const seen = new Set<string>();
    const unique = all.filter((b) => (seen.has(b.id) ? false : (seen.add(b.id), true)));
    const needle = q.trim().toLowerCase();
    return unique.filter((b) => !needle || b.attendee.name.toLowerCase().includes(needle)).sort((a, b) => Date.parse(b.starts_at) - Date.parse(a.starts_at));
  }, [past.data, upcoming.data, q]);
  const loading = past.isPending || upcoming.isPending;
  return (
    <div className="space-y-2">
      <div className="relative">
        <SearchIcon aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by attendee" aria-label="Search booked meetings" className="pl-8" />
      </div>
      <div role="radiogroup" aria-label="Booked meetings" className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
        {loading ? (
          <Skeleton className="h-12 w-full" />
        ) : rows.length === 0 ? (
          <p className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">No booked meetings found. A recording belongs to a meeting booked in Plutomis.</p>
        ) : (
          rows.map((b) => (
            <label key={b.id} className={cn("flex cursor-pointer items-start gap-3 rounded-lg border p-2.5 text-sm has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring", value === b.id ? "border-primary bg-primary/5" : "hover:bg-muted/40")}>
              <input type="radio" name="booking" value={b.id} checked={value === b.id} onChange={() => onChange(b.id)} className="mt-1" />
              <span className="min-w-0">
                <span className="block truncate font-medium">{b.attendee.name}</span>
                <span className="block text-xs text-muted-foreground tabular-nums">{formatInstant(Date.parse(b.starts_at), tz)}</span>
              </span>
            </label>
          ))
        )}
      </div>
    </div>
  );
}
