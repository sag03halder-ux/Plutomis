import { cn } from "@/lib/utils";
import { SCORE_GRADES, SCORE_MAX, scoreBreakdown } from "@/lib/lead-score";
import { GRADE_CHIP, SCORE_PART_BAR } from "@/components/leads/lead-tones";

/**
 * A lead's score as the scoring service builds it: a total out of 100 made of four parts, each shown against its own
 * maximum (profile fit 30, engagement 30, activity 20, intent 20). The bar on top is the whole 100 split into those
 * four parts, so you can see which part is missing; the rows below give the exact numbers.
 */
export default function ScoreBreakdown({ score }: { score: Record<string, any> | null | undefined }) {
  const b = scoreBreakdown(score);
  if (!b) return null;

  return (
    <section className="space-y-3 rounded-xl border bg-card p-4" aria-label="Lead score details">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Lead score</h4>
        <span className={cn("rounded-md px-2 py-0.5 text-xs font-semibold", GRADE_CHIP[b.grade.key])}>{b.grade.label}</span>
      </div>

      <div className="flex items-baseline gap-1">
        <span className="text-3xl font-semibold tabular-nums leading-none">{b.total}</span>
        <span className="text-sm text-muted-foreground">/ {SCORE_MAX}</span>
      </div>

      {/* The 100 points, split into the four parts; each part fills as far as the lead earned it. */}
      <div className="flex h-2.5 w-full gap-0.5" role="img" aria-label={`Lead score ${b.total} out of ${SCORE_MAX}`}>
        {b.parts.map((p) => (
          <div key={p.key} className="h-full overflow-hidden rounded-full bg-muted" style={{ width: `${(p.max / SCORE_MAX) * 100}%` }} title={`${p.label}: ${p.value} of ${p.max}`}>
            <div className={cn("h-full rounded-full", SCORE_PART_BAR[p.key])} style={{ width: `${p.percent}%` }} />
          </div>
        ))}
      </div>

      <ul className="space-y-1.5">
        {b.parts.map((p) => (
          <li key={p.key} title={p.hint}>
            <div className="flex items-center justify-between text-xs">
              <span className="flex items-center gap-1.5 text-muted-foreground">
                <span aria-hidden className={cn("size-2 rounded-full", SCORE_PART_BAR[p.key])} />
                {p.label}
              </span>
              <span className="tabular-nums">
                <span className="font-medium text-foreground">{p.value}</span>
                <span className="text-muted-foreground"> / {p.max}</span>
              </span>
            </div>
          </li>
        ))}
      </ul>

      <p className="text-[11px] text-muted-foreground">
        {SCORE_GRADES.slice(0, -1).map((g) => `${g.label} ${g.min}+`).join(" · ")} · Cold below {SCORE_GRADES[SCORE_GRADES.length - 2].min}
      </p>
    </section>
  );
}
