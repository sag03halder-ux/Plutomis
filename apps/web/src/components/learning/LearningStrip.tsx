"use client";

import { Link } from "react-router-dom";
import { LightbulbIcon } from "lucide-react";
import { useLearningSummary } from "@/hooks/useLearning";

/** "N suggested improvements" in the Docs header, linking to the Learning tab. Nothing is shown when there are none, while loading, or when it is not available. */
export function LearningStrip() {
  const q = useLearningSummary();
  const n = q.data?.proposals_open ?? 0;
  if (q.isLoading || q.isError || n === 0) return null;
  return (
    <Link
      to="/settings?tab=business-profile&view=learning"
      className="mx-3 mb-2 flex items-center gap-2 rounded-md border bg-muted/30 px-2.5 py-1.5 text-xs hover:bg-muted/60"
      aria-label={`${n} suggested ${n === 1 ? "improvement" : "improvements"} for your SOPs and bot. Open Learning`}
    >
      <LightbulbIcon className="size-3.5 shrink-0 text-primary" aria-hidden />
      <span className="font-medium">{n} suggested {n === 1 ? "improvement" : "improvements"}</span>
      <span className="ml-auto truncate text-muted-foreground">Review</span>
    </Link>
  );
}
