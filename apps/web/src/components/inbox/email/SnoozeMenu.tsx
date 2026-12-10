"use client";

import { useState } from "react";
import { ClockIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { snoozePresets } from "@/lib/email-inbox";

interface Props {
  onSnooze: (until: Date) => void;
  onClear?: () => void;
  snoozedUntil?: string | null;
  disabled?: boolean;
  /** Icon-only trigger (list toolbars) or a labelled one. */
  compact?: boolean;
}

export function SnoozeMenu({ onSnooze, onClear, snoozedUntil, disabled, compact }: Props) {
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState("");
  const presets = snoozePresets();
  const pick = (d: Date) => {
    setOpen(false);
    onSnooze(d);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size={compact ? "icon" : "sm"} disabled={disabled} aria-label="Snooze" title="Snooze" className={compact ? "size-8" : "h-8"}>
          <ClockIcon className="size-4" />
          {!compact && <span className="ml-1.5">Snooze</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 space-y-1 p-2">
        {snoozedUntil && (
          <div className="px-2 pb-1 text-xs text-muted-foreground">Snoozed until {new Date(snoozedUntil).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" })}</div>
        )}
        {presets.map((p) => (
          <Button key={p.id} type="button" variant="ghost" size="sm" className="w-full justify-between" onClick={() => pick(p.at)}>
            <span>{p.label}</span>
            <span className="text-xs text-muted-foreground">{p.at.toLocaleString("en-US", { weekday: "short", hour: "numeric" })}</span>
          </Button>
        ))}
        <div className="space-y-1.5 border-t pt-2">
          <label className="px-2 text-xs text-muted-foreground" htmlFor="snooze-custom">Pick a time</label>
          <div className="flex gap-1.5 px-1">
            <Input id="snooze-custom" type="datetime-local" value={custom} onChange={(e) => setCustom(e.target.value)} className="h-8 text-xs" />
            <Button type="button" size="sm" className="h-8" disabled={!custom || new Date(custom).getTime() <= Date.now()} onClick={() => pick(new Date(custom))}>
              Set
            </Button>
          </div>
        </div>
        {snoozedUntil && onClear && (
          <Button type="button" variant="ghost" size="sm" className="w-full justify-start text-muted-foreground" onClick={() => { setOpen(false); onClear(); }}>
            Bring back now
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );
}
