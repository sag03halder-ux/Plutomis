"use client";

import { safeExternalUrl } from "@/lib/safe-link";
import { ArrowLeftIcon, ClockIcon, ExternalLinkIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FOCUS_RING, TimeZoneSelect } from "@/components/calendar/calendar-ui";
import { hoursMinutesLabel } from "@/lib/calendar-time";
import { cn } from "@/lib/utils";
import { usePageLayout } from "./layout";
import { LocationIcon, locationLabel } from "./parts";

export interface MeetingInfo {
  name: string;
  description: string | null;
  duration_min: number;
  location_kind: string;
}

/** Visitor's time zone and the 12 or 24 hour clock. */
export function ZoneControls({ tz, onTz, hour12, onHour12, className, compact }: { tz: string; onTz: (tz: string) => void; hour12: boolean; onHour12: (v: boolean) => void; className?: string; compact?: boolean }) {
  if (compact) {
    return (
      <div className={cn("flex items-center gap-2", className)}>
        <TimeZoneSelect id="bk-tz" value={tz} onChange={onTz} size="sm" className="h-11 min-w-0 flex-1 rounded-xl bg-card" label="Your time zone" />
        <div role="radiogroup" aria-label="Clock" className="flex shrink-0 rounded-xl border bg-card p-0.5 text-xs font-medium">
          {[{ v: false, l: "24h" }, { v: true, l: "12h" }].map((o) => (
            <button key={o.l} type="button" role="radio" aria-checked={hour12 === o.v} onClick={() => onHour12(o.v)} className={cn("min-h-10 rounded-[10px] px-2.5 transition-colors", FOCUS_RING, hour12 === o.v ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground")}>{o.l}</button>
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className={cn("space-y-2", className)}>
      <div className="flex items-center justify-between gap-3">
        <label htmlFor="bk-tz" className="block text-xs font-medium text-muted-foreground">Your time zone</label>
        <div role="radiogroup" aria-label="Clock" className="flex shrink-0 rounded-lg border bg-card p-0.5 text-xs font-medium">
          {[{ v: false, l: "24h" }, { v: true, l: "12h" }].map((o) => (
            <button key={o.l} type="button" role="radio" aria-checked={hour12 === o.v} onClick={() => onHour12(o.v)} className={cn("min-h-7 rounded-md px-2.5 transition-colors", FOCUS_RING, hour12 === o.v ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground")}>{o.l}</button>
          ))}
        </div>
      </div>
      <TimeZoneSelect id="bk-tz" value={tz} onChange={onTz} size="sm" className="h-10 w-full rounded-xl bg-card" label="Your time zone" />
    </div>
  );
}

export function MetaChips({ meeting, className }: { meeting: MeetingInfo; className?: string }) {
  return (
    <ul className={cn("flex flex-wrap items-center gap-2 text-sm", className)}>
      <li className="inline-flex h-7 items-center gap-1.5 rounded-full bg-secondary px-2.5 font-medium text-secondary-foreground"><ClockIcon className="size-3.5" aria-hidden /> {hoursMinutesLabel(meeting.duration_min)}</li>
      <li className="inline-flex h-7 items-center gap-1.5 rounded-full bg-secondary px-2.5 font-medium text-secondary-foreground"><LocationIcon kind={meeting.location_kind} className="size-3.5" /> {locationLabel(meeting.location_kind)}</li>
    </ul>
  );
}

interface Props {
  meeting: MeetingInfo;
  hostName: string;
  tz: string;
  onTz: (tz: string) => void;
  hour12: boolean;
  onHour12: (v: boolean) => void;
  /** more than one meeting type: a way back to the cards */
  onBack?: () => void;
  /** the meeting is booked on another page: there is nothing to pick here */
  externalUrl?: string | null;
  /** the details step: the zone is settled, so its controls are left out */
  hideZone?: boolean;
}

/**
 * What the visitor is booking: name, how long, where, what to expect, and their time zone. A sticky card beside the chooser on a
 * desktop, a card above it on a tablet, one line under the host on a phone.
 */
export function MeetingCard({ meeting, hostName, tz, onTz, hour12, onHour12, onBack, externalUrl, hideZone }: Props) {
  const layout = usePageLayout();
  const back = onBack && (
    <button type="button" onClick={onBack} className={cn("-ml-1 mb-3 inline-flex min-h-9 items-center gap-1.5 rounded-lg px-1 text-sm font-medium text-muted-foreground hover:text-foreground", FOCUS_RING)}>
      <ArrowLeftIcon className="size-4" aria-hidden /> All meetings
    </button>
  );

  if (layout === "phone") {
    return (
      <div className="mb-6 space-y-4">
        {back}
        <div>
          <h2 className="text-lg font-semibold leading-snug tracking-tight">{meeting.name}</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            <span className="sr-only">With {hostName}: </span>
            {hoursMinutesLabel(meeting.duration_min)}, {locationLabel(meeting.location_kind)}
          </p>
          {meeting.description && !hideZone && <p className="mt-2 line-clamp-3 whitespace-pre-wrap break-words text-sm text-foreground/75">{meeting.description}</p>}
        </div>
        {!externalUrl && !hideZone && <ZoneControls compact tz={tz} onTz={onTz} hour12={hour12} onHour12={onHour12} />}
        {externalUrl && <ExternalButton url={externalUrl} />}
      </div>
    );
  }

  return (
    <aside aria-label="About this meeting" className={cn("rounded-2xl border bg-muted/40 p-6", layout === "desktop" && "sticky top-6 self-start")}>
      {back}
      <div className={cn(layout === "tablet" && "grid grid-cols-[minmax(0,1fr)_minmax(0,18rem)] gap-8")}>
        <div className="space-y-4">
          <div>
            <p className="text-sm text-muted-foreground">{hostName}</p>
            <h2 className="mt-1 text-xl font-semibold leading-snug tracking-tight">{meeting.name}</h2>
          </div>
          <MetaChips meeting={meeting} />
          {meeting.description && (
            <div>
              <p className="mb-1 text-xs font-medium text-muted-foreground">What to expect</p>
              <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground/80">{meeting.description}</p>
            </div>
          )}
        </div>
        {(externalUrl || !hideZone) && (
          <div className={cn(layout === "desktop" && "mt-6 border-t pt-5")}>
            {externalUrl ? <ExternalButton url={externalUrl} /> : <ZoneControls tz={tz} onTz={onTz} hour12={hour12} onHour12={onHour12} />}
          </div>
        )}
      </div>
    </aside>
  );
}

function ExternalButton({ url }: { url: string }) {
  const href = safeExternalUrl(url);
  if (!href) return null;
  return (
    <Button asChild className="w-full"><a href={href} target="_blank" rel="noopener noreferrer"><ExternalLinkIcon /> Book on the host's page</a></Button>
  );
}
