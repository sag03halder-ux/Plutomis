import { cn } from "@/lib/utils";
import { SCORE_MAX, resolveGrade } from "@/lib/lead-score";
import { GRADE_CHIP } from "@/components/leads/lead-tones";

/** A lead's score (out of 100) as a small chip in its grade shade, or a dashed "n/a" chip when it has not been scored yet. Same on every list. */
export default function LeadScore({ score, grade, className }: { score: unknown; grade?: string | null; className?: string }) {
  if (typeof score === "number") {
    const g = resolveGrade(grade, score);
    return (
      <span
        className={cn("inline-flex h-6 min-w-9 shrink-0 items-center justify-center rounded-md px-2 text-xs font-semibold tabular-nums", GRADE_CHIP[g.key], className)}
        title={`Lead score ${Math.round(score)} out of ${SCORE_MAX} (${g.label.toLowerCase()})`}
      >
        {Math.round(score)}
      </span>
    );
  }
  return (
    <span
      className={cn("inline-flex h-6 min-w-9 shrink-0 cursor-default items-center justify-center rounded-md border border-dashed border-border px-2 text-xs tabular-nums text-muted-foreground", className)}
      title="Not scored yet"
    >
      n/a
    </span>
  );
}
