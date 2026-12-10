"use client";

import { AlertTriangle, ShieldCheck } from "lucide-react";
import { toneBorder, toneSurface } from "@/components/ds/tone";
import { cn } from "@/lib/utils";
import type { SafetyNote } from "./limits-model";

/** The sentence under the limits. It changes colour and words as the numbers rise, and says it is guidance, not a measurement. */
export function SafetyNoteBox({ note }: { note: SafetyNote }) {
  const Icon = note.level === "steady" ? ShieldCheck : AlertTriangle;
  return (
    <div role="status" aria-live="polite" data-level={note.level} className={cn("flex items-start gap-3 rounded-lg border px-4 py-3", toneSurface[note.tone], toneBorder[note.tone])}>
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <div className="text-sm">
        <p className="font-medium">{note.title}</p>
        <p className="mt-0.5 opacity-90">{note.detail}</p>
      </div>
    </div>
  );
}
