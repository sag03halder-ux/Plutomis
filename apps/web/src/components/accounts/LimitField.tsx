"use client";

import { useEffect, useId, useState } from "react";
import { Input } from "@/components/ui/input";
import { AccountSlider } from "./AccountSlider";

/**
 * One limit: a slider, a number box, and the allowed range written out under it. Typed text is kept as typed while editing
 * ("5" on the way to "50") and is clamped into the range when the box loses focus. It reports values; it never saves.
 */
export function LimitField({
  title,
  unitText,
  value,
  onChange,
  min,
  max,
  step,
  clamp,
  note,
}: {
  title: string;
  /** "a week" or "a day": read after the number. */
  unitText: string;
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  step: number;
  clamp: (typed: number) => number;
  /** Shown under the range, for example "About 14 a day". */
  note?: string;
}) {
  const id = useId();
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    const typed = parseInt(draft, 10);
    const next = Number.isFinite(typed) ? clamp(typed) : value;
    setDraft(String(next));
    onChange(next);
  };
  return (
    <div className="rounded-lg border bg-card p-4">
      <div className="mb-2 flex items-center justify-between gap-3">
        <label htmlFor={id} className="text-sm font-medium">
          {title}
        </label>
        <div className="flex items-center gap-2">
          <Input
            id={id}
            type="number"
            inputMode="numeric"
            min={min}
            max={max}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              const typed = parseInt(e.target.value, 10);
              if (Number.isFinite(typed) && typed >= min && typed <= max) onChange(typed);
            }}
            onBlur={commit}
            className="h-9 w-20 text-center tabular-nums"
          />
          <span className="text-sm text-muted-foreground">{unitText}</span>
        </div>
      </div>
      <AccountSlider value={[value]} onValueChange={([v]) => onChange(v)} min={min} max={max} step={step} thumbLabels={[`${title}, ${unitText}`]} valueText={(v) => `${v} ${unitText}`} />
      <div className="mt-1 flex items-center justify-between text-xs text-muted-foreground">
        <span>
          {min} lowest, {max} highest
        </span>
        {note && <span className="tabular-nums">{note}</span>}
      </div>
    </div>
  );
}
