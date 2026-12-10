"use client";

/**
 * Small pieces the calendar, the meetings list, the booking dialogs and the booking settings share: a keyboard focus style that
 * survives the global focus reset, status chips, the time zone picker and the "time in both zones" line.
 */

import * as React from "react";
import { CheckIcon, ChevronsUpDownIcon, CircleHelpIcon, ClockIcon, GlobeIcon, MailXIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { browserTimeZone, canonicalZone, formatClock, formatInstant, listTimeZones, zoneAbbreviation, zoneLabel } from "@/lib/calendar-time";
import { statusMeta, type InviteState, type StatusTone } from "@/lib/calendar-view";
import { cn } from "@/lib/utils";

/**
 * index.css removes every focus outline with !important, which makes keyboard focus invisible. These utilities carry a higher
 * specificity (and !important), so custom controls (event blocks, slot buttons, day cells) still show where the keyboard is.
 */
export const FOCUS_RING = "focus-visible:!outline focus-visible:!outline-2 focus-visible:!outline-offset-2 focus-visible:!outline-ring";

const TONE: Record<StatusTone, { chip: string; dot: string }> = {
  green: { chip: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 ring-emerald-500/25", dot: "bg-emerald-500" },
  blue: { chip: "bg-blue-500/10 text-blue-700 dark:text-blue-300 ring-blue-500/25", dot: "bg-blue-500" },
  amber: { chip: "bg-amber-500/10 text-amber-700 dark:text-amber-300 ring-amber-500/25", dot: "bg-amber-500" },
  red: { chip: "bg-red-500/10 text-red-700 dark:text-red-300 ring-red-500/25", dot: "bg-red-500" },
  slate: { chip: "bg-slate-500/10 text-slate-700 dark:text-slate-300 ring-slate-500/20", dot: "bg-slate-400" },
};

export const toneClasses = (tone: StatusTone) => TONE[tone];

export function StatusChip({ status, className }: { status: string; className?: string }) {
  const meta = statusMeta(status);
  const t = TONE[meta.tone];
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset", t.chip, className)} title={meta.hint}>
      <span className={cn("size-1.5 rounded-full", t.dot)} aria-hidden />
      {meta.label}
    </span>
  );
}

const INVITE_ICON = { accepted: CheckIcon, declined: XIcon, maybe: CircleHelpIcon, waiting: ClockIcon, no_invite: MailXIcon } as const;

/** The attendee's answer to the invitation: Accepted, Declined, Maybe, No reply yet, or No invite sent. */
export function InviteChip({ invite, className }: { invite: InviteState; className?: string }) {
  const t = TONE[invite.tone];
  const Icon = INVITE_ICON[invite.kind];
  return (
    <span className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset", t.chip, className)} title={invite.hint}>
      <Icon className="size-3" aria-hidden />
      {invite.label}
    </span>
  );
}

/** A searchable list of IANA zones, shown with their abbreviation and offset so a zone is never just a number. */
export function TimeZoneSelect({
  value,
  onChange,
  label = "Time zone",
  id,
  className,
  size = "default",
  align = "start",
}: {
  value: string;
  onChange: (tz: string) => void;
  label?: string;
  id?: string;
  className?: string;
  size?: "default" | "sm";
  align?: "start" | "end";
}) {
  const [open, setOpen] = React.useState(false);
  const zones = React.useMemo(() => {
    const list = listTimeZones();
    const mine = canonicalZone(value);
    return list.includes(mine) ? list : [mine, ...list];
  }, [value]);
  const now = Date.now();
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-label={`${label}: ${zoneLabel(value, now)}`}
          size={size === "sm" ? "sm" : "default"}
          className={cn("justify-between gap-2 font-normal", FOCUS_RING, className)}
        >
          <span className="flex min-w-0 items-center gap-2">
            <GlobeIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="truncate">{zoneLabel(value, now)}</span>
          </span>
          <ChevronsUpDownIcon className="size-4 shrink-0 opacity-50" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent align={align} className="w-[min(22rem,calc(100vw-2rem))] p-0">
        <Command
          filter={(itemValue, search) => (itemValue.toLowerCase().replace(/_/g, " ").includes(search.toLowerCase().replace(/_/g, " ")) ? 1 : 0)}
        >
          <CommandInput placeholder="Search a city or region" aria-label="Search time zones" />
          <CommandList>
            <CommandEmpty>No time zone matches.</CommandEmpty>
            <CommandGroup>
              {zones.map((z) => (
                <CommandItem
                  key={z}
                  value={`${z} ${zoneAbbreviation(now, z)}`}
                  onSelect={() => {
                    onChange(z);
                    setOpen(false);
                  }}
                >
                  <CheckIcon className={cn("size-4", canonicalZone(value) === z ? "opacity-100" : "opacity-0")} aria-hidden />
                  <span className="truncate">{zoneLabel(z, now)}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

export interface ZoneRowSpec {
  label: string;
  tz: string;
}

/**
 * One line per distinct zone: "Wed 4 Nov, 14:00 to 14:30 (Europe/Berlin)". Rows that share a zone are merged under one label
 * ("Host and attendee"), so the same time is never printed twice and every zone is named.
 */
export function TimeInZones({ startMs, endMs, rows, className }: { startMs: number; endMs: number; rows: ZoneRowSpec[]; className?: string }) {
  const merged = new Map<string, string[]>();
  for (const r of rows) merged.set(r.tz, [...(merged.get(r.tz) ?? []), r.label]);
  // "Host", "Host and attendee", "Host, attendee and you"
  const join = (l: string[]) => {
    const words = l.map((x, k) => (k === 0 ? x : x.toLowerCase()));
    return words.length <= 1 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
  };
  return (
    <dl className={cn("space-y-1.5 text-sm", className)}>
      {[...merged.entries()].map(([tz, labels]) => (
        <div key={tz} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
          <dt className="w-28 shrink-0 text-xs text-muted-foreground">{join(labels)}</dt>
          <dd className="min-w-0">
            <span className="font-medium">{formatInstant(startMs, tz, { withZone: false })}</span>
            <span className="text-muted-foreground"> to {formatClock(endMs, tz)} {zoneAbbreviation(startMs, tz)}</span>
            <span className="ml-1 text-xs text-muted-foreground">({tz.replace(/_/g, " ")})</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

export { browserTimeZone };
