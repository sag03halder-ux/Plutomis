"use client";

import { StarIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * A small grade panel: how many leads sit in each grade and the latest graded ones. It draws only what it is given. It used to
 * ship a made-up table of grades and people; with nothing to show it now says so.
 */
export interface GradeRow {
  grade: string;
  label: string;
  count: number;
  /** 0 to 100, the grade's share. */
  percent: number;
}

export interface RecentGraded {
  name: string;
  grade: string;
  company?: string;
  added?: string;
}

// The same primary-to-grey ramp as the quality bar on the Lists page.
const RAMP: Record<string, { bar: string; text: string }> = {
  "A+": { bar: "bg-primary", text: "text-primary" },
  elite: { bar: "bg-primary", text: "text-primary" },
  A: { bar: "bg-primary/70", text: "text-primary" },
  hot: { bar: "bg-primary/70", text: "text-primary" },
  B: { bar: "bg-primary/45", text: "text-primary/80" },
  warm: { bar: "bg-primary/45", text: "text-primary/80" },
  C: { bar: "bg-muted-foreground/30", text: "text-muted-foreground" },
  cold: { bar: "bg-muted-foreground/30", text: "text-muted-foreground" },
  D: { bar: "bg-danger", text: "text-danger-fg" },
};
const ramp = (grade: string) => RAMP[grade] ?? RAMP.C;

export function LeadGrades({ grades = [], recent = [] }: { grades?: GradeRow[]; recent?: RecentGraded[] }) {
  return (
    <section aria-labelledby="lead-grades-title" className="min-w-0 rounded-xl border bg-card text-card-foreground">
      <header className="p-4 pb-2">
        <h3 id="lead-grades-title" className="flex items-center gap-1.5 text-base font-semibold leading-6">
          <StarIcon aria-hidden className="size-4 text-muted-foreground" />
          Lead Grades
        </h3>
      </header>
      <div className="space-y-4 p-4 pt-2">
        {grades.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">No graded leads yet.</p>
        ) : (
          <ul className="flex flex-col gap-2.5">
            {grades.map((g) => (
              <li key={g.grade}>
                <div className="mb-1 flex items-center gap-2 text-sm">
                  <span className={cn("w-7 shrink-0 font-semibold", ramp(g.grade).text)}>{g.grade}</span>
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">{g.label}</span>
                  <span className="font-semibold tabular-nums">{g.count.toLocaleString()}</span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-muted" aria-hidden>
                  <div className={cn("h-full rounded-full", ramp(g.grade).bar)} style={{ width: `${Math.min(100, Math.max(0, g.percent))}%` }} />
                </div>
              </li>
            ))}
          </ul>
        )}
        {recent.length > 0 && (
          <div className="border-t pt-3">
            <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Recent</h4>
            <ul className="flex flex-col">
              {recent.map((lead) => (
                <li key={`${lead.name}-${lead.added ?? ""}`} className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 hover:bg-accent/60">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className={cn("w-7 shrink-0 text-sm font-semibold", ramp(lead.grade).text)}>{lead.grade}</span>
                    <span className="shrink-0 text-sm">{lead.name.split(" ")[0]}</span>
                    {lead.company && <span className="min-w-0 truncate text-sm text-muted-foreground">{lead.company}</span>}
                  </div>
                  {lead.added && <span className="shrink-0 text-xs text-muted-foreground">{lead.added}</span>}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
