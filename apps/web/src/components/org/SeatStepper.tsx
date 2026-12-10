"use client";

import { useState, type ReactNode } from "react";
import { Loader2, Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { OrgSeats } from "@/lib/api/org-api";
import { seatStepperModel } from "./org-model";

/**
 * A small popover to give a person several seats: a stepper from 1 to what is free (their own seats count as free), the pool as it
 * will look after the change ("3 of 3 seats assigned") and Save. Taking all their seats away stays in the row menu ("Unassign seat").
 * Nothing is sent until Save.
 */
export function SeatStepper({
  seats,
  member,
  name,
  busy,
  onSave,
  children,
}: {
  seats: OrgSeats;
  member: { seats?: number; has_seat: boolean } | null;
  name: string;
  busy: boolean;
  onSave: (quantity: number) => void;
  /** the trigger (a button or the seats chip) */
  children: ReactNode;
}) {
  const model = seatStepperModel(seats, member);
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState(model.current || 1);
  const change = (next: number) => setChosen(Math.min(model.max, Math.max(model.min, next)));

  return (
    <Popover
      open={open}
      onOpenChange={(v) => {
        setOpen(v);
        if (v) setChosen(model.current || 1); // always start from what they hold now
      }}
    >
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent align="start" className="w-64 space-y-3" data-testid="seat-stepper">
        <div>
          <p className="text-sm font-medium">Seats for {name}</p>
          <p className="text-xs text-muted-foreground">Each seat = 1 LinkedIn account + 1 email account.</p>
        </div>
        <div className="flex items-center justify-between gap-3">
          <Button type="button" variant="outline" size="icon" className="size-9" aria-label="Fewer seats" disabled={chosen <= model.min || busy} onClick={() => change(chosen - 1)}>
            <Minus className="size-4" aria-hidden />
          </Button>
          <output className="min-w-10 text-center text-2xl font-semibold tabular-nums" aria-live="polite" data-testid="seat-stepper-value">
            {chosen}
          </output>
          <Button type="button" variant="outline" size="icon" className="size-9" aria-label="More seats" disabled={chosen >= model.max || busy} onClick={() => change(chosen + 1)}>
            <Plus className="size-4" aria-hidden />
          </Button>
        </div>
        <div className="space-y-0.5 text-sm">
          <p className="tabular-nums" data-testid="seat-stepper-after">{model.afterLine(chosen)}</p>
          <p className="text-xs text-muted-foreground" data-testid="seat-stepper-rest">{model.restLine(chosen)}</p>
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)} disabled={busy}>
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={busy || chosen === model.current}
            onClick={() => {
              onSave(chosen);
              setOpen(false);
            }}
          >
            {busy && <Loader2 className="mr-1 size-3 animate-spin" aria-hidden />}
            Save
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
