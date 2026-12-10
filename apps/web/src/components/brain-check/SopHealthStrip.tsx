"use client";

import { Link } from "react-router-dom";
import { BrainIcon } from "lucide-react";
import { useBrainSummary } from "@/hooks/useBrainCheck";
import { toneText } from "@/components/ds";
import { cn } from "@/lib/utils";
import { scoreTone } from "./format";

/** A compact "SOP health" line in the Docs header that links to the Brain check. Quiet while loading and when the check is not available. */
export function SopHealthStrip() {
  const q = useBrainSummary();
  if (q.isLoading || q.isError || !q.data) return null;
  const s = q.data;
  return (
    <Link
      to="/settings?tab=business-profile&view=brain-check"
      className="mx-3 mb-2 flex items-center gap-2 rounded-md border bg-muted/30 px-2.5 py-1.5 text-xs hover:bg-muted/60"
      aria-label={s.has_run ? `SOP health ${s.score} out of 100, ${s.high} high priority findings. Open the Brain check` : "SOP health not checked yet. Open the Brain check"}
    >
      <BrainIcon className="size-3.5 shrink-0 text-primary" aria-hidden />
      <span className="font-medium">SOP health</span>
      {s.has_run ? (
        <>
          <span className={cn("font-semibold tabular-nums", toneText[scoreTone(s.score)])}>{s.score}</span>
          <span className="ml-auto truncate text-muted-foreground">{s.high > 0 ? `${s.high} high` : s.open > 0 ? `${s.open} open` : "all clear"}</span>
        </>
      ) : <span className="ml-auto text-muted-foreground">Run a check</span>}
    </Link>
  );
}
