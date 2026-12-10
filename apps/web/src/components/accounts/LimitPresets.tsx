"use client";

import { useId } from "react";
import { cn } from "@/lib/utils";

export interface PresetOption<Id extends string> {
  id: Id;
  name: string;
  blurb: string;
  /** The numbers it sets, one per line. Empty for Custom. */
  lines?: string[];
  /** Takes the whole row (Custom). */
  wide?: boolean;
}

/**
 * Gentle, Balanced, Faster and Custom as selectable cards. They are real radio buttons, so the arrow keys move between them
 * and a screen reader hears "Balanced, 2 of 4". Choosing one only changes the form; nothing is saved until Save changes.
 */
export function LimitPresets<Id extends string>({ options, value, onChange, label }: { options: PresetOption<Id>[]; value: Id; onChange: (id: Id) => void; label: string }) {
  const name = useId();
  return (
    <div role="radiogroup" aria-label={label} className="grid gap-2.5 sm:grid-cols-3 sm:gap-3">
      {options.map((o) => {
        const checked = o.id === value;
        return (
          <label key={o.id} className={cn(o.wide && "sm:col-span-3", "relative flex cursor-pointer flex-col gap-2 rounded-lg border bg-card p-3.5 transition-colors hover:bg-muted/40 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-offset-2 has-[:focus-visible]:ring-offset-background", checked && "border-primary bg-primary/5 ring-1 ring-primary")}>
            <input type="radio" name={name} value={o.id} checked={checked} onChange={() => onChange(o.id)} className="sr-only" />
            <span className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold">{o.name}</span>
              <span aria-hidden className={cn("grid size-4 shrink-0 place-items-center rounded-full border", checked ? "border-primary bg-primary" : "border-input")}>
                {checked && <span className="size-1.5 rounded-full bg-primary-foreground" />}
              </span>
            </span>
            <span className="text-xs leading-5 text-muted-foreground">{o.blurb}</span>
            {o.lines && o.lines.length > 0 && (
              <span className="mt-auto flex flex-wrap gap-x-3 gap-y-0.5 border-t pt-2 text-xs tabular-nums sm:flex-col">
                {o.lines.map((l) => (
                  <span key={l}>{l}</span>
                ))}
              </span>
            )}
          </label>
        );
      })}
    </div>
  );
}
