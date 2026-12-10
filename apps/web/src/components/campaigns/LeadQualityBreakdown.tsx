"use client";

import type { ReactNode } from "react";
import { PieChart, Pie, Cell, Tooltip, ResponsiveContainer } from "recharts";
import { motion, useReducedMotion } from "motion/react";

export interface LeadWithScores {
  score_grade?: string;
  location?: string;
  industry?: string;
  total_score?: number;
  [key: string]: any;
}

export interface LeadQualityBreakdownProps {
  leads: LeadWithScores[];
}

// Theme tokens, so both themes keep their contrast. Each grade also carries its letter and its count in the legend.
const GRADE_COLORS: Record<string, string> = {
  A: "hsl(var(--success))",
  B: "hsl(var(--info))",
  C: "hsl(var(--warning))",
  D: "hsl(var(--neutral))",
  F: "hsl(var(--danger))",
};

const GRADE_ORDER = ["A", "B", "C", "D", "F"];

function buildGradeData(leads: LeadWithScores[]) {
  const counts: Record<string, number> = { A: 0, B: 0, C: 0, D: 0, F: 0 };
  const gradeKeys = new Set(Object.keys(counts));
  for (const lead of leads) {
    const grade = lead.score_grade?.toUpperCase();
    if (grade && gradeKeys.has(grade)) {
      counts[grade]++;
    } else {
      counts.F++;
    }
  }
  return GRADE_ORDER.filter((g) => counts[g] > 0).map((g) => ({
    name: `Grade ${g}`,
    value: counts[g],
    color: GRADE_COLORS[g],
    grade: g,
  }));
}

function buildLocationData(leads: LeadWithScores[]) {
  const counts: Record<string, number> = {};
  for (const lead of leads) {
    const loc = lead.location || "Unknown";
    counts[loc] = (counts[loc] || 0) + 1;
  }
  return Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([location, count]) => ({ location, count }));
}

function buildIndustryData(leads: LeadWithScores[]) {
  const counts: Record<string, number> = {};
  for (const lead of leads) {
    const ind = lead.industry || "Unknown";
    counts[ind] = (counts[ind] || 0) + 1;
  }
  return Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([industry, count]) => ({ industry, count }));
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="min-w-0 rounded-xl border bg-card text-card-foreground">
      <h3 className="p-4 pb-2 text-base font-semibold leading-6 md:px-5 md:pt-5">{title}</h3>
      <div className="space-y-4 px-4 pb-4 md:px-5 md:pb-5">{children}</div>
    </section>
  );
}

function BarRow({ label, count, max, index, reduce }: { label: string; count: number; max: number; index: number; reduce: boolean }) {
  return (
    <li className="space-y-1">
      <div className="flex justify-between gap-3 text-sm">
        <span className="truncate">{label}</span>
        <span className="font-medium tabular-nums">{count}</span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-muted" aria-hidden>
        <motion.div
          className="h-full rounded-full bg-primary"
          initial={reduce ? false : { width: 0 }}
          animate={{ width: `${(count / max) * 100}%` }}
          transition={reduce ? { duration: 0 } : { duration: 0.5, delay: index * 0.05 }}
        />
      </div>
    </li>
  );
}

export function LeadQualityBreakdown({ leads }: LeadQualityBreakdownProps) {
  const reduce = !!useReducedMotion();
  if (!leads.length) {
    return (
      <div className="rounded-xl border border-dashed bg-card px-6 py-8 text-center text-sm text-muted-foreground">
        No lead data available.
      </div>
    );
  }

  const gradeData = buildGradeData(leads);
  const locationData = buildLocationData(leads);
  const industryData = buildIndustryData(leads);
  const maxLocation = locationData[0]?.count || 1;
  const maxIndustry = industryData[0]?.count || 1;

  const gradeAVg =
    gradeData.reduce((sum, g) => sum + (g.value * { A: 95, B: 82, C: 70, D: 55, F: 40 }[g.grade]!), 0) /
    leads.length;

  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
      {/* Grade Distribution */}
      <Panel title="Grade Distribution">
        <div className="h-40" role="img" aria-label={`Grades: ${gradeData.map((g) => `${g.name} ${g.value}`).join(", ")}`}>
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie data={gradeData} cx="50%" cy="50%" innerRadius={45} outerRadius={70} paddingAngle={3} dataKey="value" stroke="hsl(var(--card))" isAnimationActive={!reduce}>
                {gradeData.map((entry, index) => (
                  <Cell key={`cell-${index}`} fill={entry.color} />
                ))}
              </Pie>
              <Tooltip
                formatter={(value: number, name: string) => [`${value} leads`, name]}
                contentStyle={{ fontSize: 12, background: "hsl(var(--popover))", color: "hsl(var(--popover-foreground))", border: "1px solid hsl(var(--border))", borderRadius: 8 }}
              />
            </PieChart>
          </ResponsiveContainer>
        </div>
        {/* Legend */}
        <ul className="grid grid-cols-5 gap-1">
          {gradeData.map((g) => (
            <li key={g.grade} className="text-center">
              <span aria-hidden className="mx-auto mb-1 block size-3 rounded-full" style={{ backgroundColor: g.color }} />
              <div className="flex flex-col">
                <span className="text-xs font-semibold">Grade {g.grade}</span>
                <span className="text-xs tabular-nums text-muted-foreground">{g.value}</span>
              </div>
            </li>
          ))}
        </ul>
        <div className="border-t pt-3 text-center">
          <p className="text-xs text-muted-foreground">Avg Score</p>
          <p className="text-2xl font-semibold tabular-nums">{gradeAVg.toFixed(1)}</p>
        </div>
      </Panel>

      {/* Top Locations */}
      <Panel title="Top Locations">
        <ul className="space-y-3">
          {locationData.map(({ location, count }, index) => (
            <BarRow key={location} label={location} count={count} max={maxLocation} index={index} reduce={reduce} />
          ))}
        </ul>
      </Panel>

      {/* Top Industries */}
      <Panel title="Top Industries">
        <ul className="space-y-3">
          {industryData.map(({ industry, count }, index) => (
            <BarRow key={industry} label={industry} count={count} max={maxIndustry} index={index} reduce={reduce} />
          ))}
        </ul>
      </Panel>
    </div>
  );
}
