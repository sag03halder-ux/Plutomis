"use client";

import { Info } from "lucide-react";
import { toneBorder, toneSurface } from "@/components/ds/tone";
import { cn } from "@/lib/utils";
import { AccountSlider } from "./AccountSlider";
import { DELAY_BOUNDS, DELAY_FIELDS, KIND_COPY, LINKEDIN_KINDS, PACING_IS_APPLIED, pacingSentence, perDayEstimate, type DelayRange, type LinkedInKind, type WeeklyLimits } from "./limits-model";
import type { LinkedInDelays } from "./types";

/**
 * The waits between actions, one range per kind. Each range has two thumbs ("shortest wait" and "longest wait") and a sentence
 * that says it in plain words, plus what the weekly limit works out to per day.
 */
export function PacingControls({ delays, weekly, onChange }: { delays: LinkedInDelays; weekly: WeeklyLimits; onChange: (field: keyof LinkedInDelays, v: number) => void }) {
  return (
    <div className="flex flex-col gap-4">
      {!PACING_IS_APPLIED && (
        <div className={cn("flex items-start gap-3 rounded-lg border px-4 py-3 text-sm", toneSurface.info, toneBorder.info)} role="note">
          <Info aria-hidden className="mt-0.5 size-4 shrink-0" />
          <p>These ranges are saved with the account. Plutomis does not read them when it sends yet, so changing them does not speed sending up or slow it down.</p>
        </div>
      )}
      {LINKEDIN_KINDS.map((k) => (
        <PacingRow key={k} kind={k} range={[delays[DELAY_FIELDS[k].min], delays[DELAY_FIELDS[k].max]]} weekly={weekly[k]} onChange={(r) => { onChange(DELAY_FIELDS[k].min, r[0]); onChange(DELAY_FIELDS[k].max, r[1]); }} />
      ))}
    </div>
  );
}

function PacingRow({ kind, range, weekly, onChange }: { kind: LinkedInKind; range: DelayRange; weekly: number; onChange: (r: DelayRange) => void }) {
  const title = KIND_COPY[kind].title;
  return (
    <div className="rounded-lg border bg-card p-4">
      <div className="mb-1 flex items-baseline justify-between gap-3">
        <h3 className="text-sm font-medium">{title}</h3>
        <span className="text-sm tabular-nums text-muted-foreground">
          {range[0]} to {range[1]} seconds
        </span>
      </div>
      <AccountSlider
        value={range}
        onValueChange={(v) => onChange([v[0], v[1]])}
        min={DELAY_BOUNDS.min}
        max={DELAY_BOUNDS.max}
        step={DELAY_BOUNDS.step}
        thumbLabels={[`${title}: shortest wait, seconds`, `${title}: longest wait, seconds`]}
        valueText={(v) => `${v} seconds`}
      />
      <p className="text-sm">{pacingSentence(kind, range)}</p>
      <p className="mt-1 text-xs text-muted-foreground">Your limit of {weekly} a week works out to about {perDayEstimate(weekly)} a day.</p>
    </div>
  );
}
