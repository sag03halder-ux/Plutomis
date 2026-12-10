"use client";

import {
  AlertCircleIcon,
  BanIcon,
  FlameIcon,
  GemIcon,
  SnowflakeIcon,
  StarIcon,
  SunIcon,
  type LucideIcon,
} from "lucide-react";

import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { PageLoader } from "@/components/PageLoader";
import { StatusBadge } from "@/components/ds/StatusBadge";
import type { Tone } from "@/components/ds/tone";
import { cn } from "@/lib/utils";

// ─── Types ───────────────────────────────────────────────────────────────────

export interface AtRiskLead {
  id: string;
  name: string;
  company: string;
  profilePictureUrl?: string;
  riskLevel: "high" | "medium" | "low";
  daysSinceContact: number;
  churnScore?: number;
  campaignId?: string;
}

export interface GradeBucket {
  grade: string;   // "A+", "A", "B", "C", "D" or "elite","hot","warm","cold"
  label: string;    // "Hot Lead", "Warm Lead", etc.
  count: number;
  percent: number; // 0-100
  bar: string;      // not used: the card styles each grade itself so every list shows grades the same way
  text: string;     // not used (see bar)
}

export interface RecentLead {
  id: string;
  name: string;
  grade: string;
  company: string;
  addedAt?: string; // ISO date string or relative string
}

export interface LeadIntelligenceProps {
  atRiskLeads?: AtRiskLead[];
  gradeDistribution?: GradeBucket[];
  recentLeads?: RecentLead[];
  isLoading?: boolean;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

const riskTone: Record<AtRiskLead["riskLevel"], Tone> = { high: "danger", medium: "warning", low: "info" };

// Map grade strings to display config (handles both letter grades and
// semantic grade names returned by /api/v1/analytics/lead-grades).
// The bars use the same ramp as the quality bar on the Lists page (the primary colour fading to grey), so a grade looks the
// same everywhere; each grade also has its own icon and its word, so colour is never the only signal.
type GradeDisplay = { label: string; bar: string; text: string; icon: LucideIcon };
const ELITE: GradeDisplay = { label: "Elite Lead", bar: "bg-primary", text: "text-primary", icon: GemIcon };
const HOT: GradeDisplay = { label: "Hot Lead", bar: "bg-primary/70", text: "text-primary", icon: FlameIcon };
const WARM: GradeDisplay = { label: "Warm Lead", bar: "bg-primary/45", text: "text-primary/80", icon: SunIcon };
const COLD: GradeDisplay = { label: "Cold Lead", bar: "bg-muted-foreground/30", text: "text-muted-foreground", icon: SnowflakeIcon };
const DEAD: GradeDisplay = { label: "Unreachable", bar: "bg-danger", text: "text-danger-fg", icon: BanIcon };

const gradeDisplayMap: Record<string, GradeDisplay> = {
  "A+": ELITE, elite: ELITE,
  "A": HOT,    hot: HOT,
  "B": WARM,   warm: WARM,
  "C": COLD,   cold: COLD,
  "D": DEAD,
};

function gradeDisplay(grade: string): GradeDisplay {
  return gradeDisplayMap[grade] ?? COLD;
}

/** Grade glyph. The word ("Hot Lead") lives in the title/aria-label, not the layout. */
function GradeIcon({ grade, label, className }: { grade: string; label: string; className: string }) {
  const Icon = gradeDisplay(grade).icon;
  return (
    <span title={label} className="flex w-4 shrink-0 justify-center">
      <Icon role="img" aria-label={label} className={className} />
    </span>
  );
}

function initials(name: string): string {
  return name
    .split(" ")
    .map((p) => p[0])
    .join("")
    .toUpperCase()
    .slice(0, 2);
}

function timeAgo(days: number): string {
  if (days <= 0) return "Today";
  if (days === 1) return "1d ago";
  if (days < 7) return `${days}d ago`;
  if (days < 30) return `${Math.floor(days / 7)}w ago`;
  return `${Math.floor(days / 30)}mo ago`;
}

function relativeAdded(dateStr?: string): string {
  if (!dateStr) return "Recently";
  try {
    const diff = Date.now() - new Date(dateStr).getTime();
    const hours = Math.floor(diff / 3600000);
    if (hours < 1) return "Just now";
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days < 7) return `${days}d ago`;
    return `${Math.floor(days / 7)}w ago`;
  } catch {
    return "Recently";
  }
}

// ─── Main Component ───────────────────────────────────────────────────────────

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h4>
      {children}
    </div>
  );
}

function EmptyLine({ children }: { children: React.ReactNode }) {
  return <p className="flex min-h-[150px] items-center justify-center py-2 text-center text-sm text-muted-foreground">{children}</p>;
}

export function LeadIntelligence({
  atRiskLeads = [],
  gradeDistribution = [],
  recentLeads = [],
  isLoading = false,
}: LeadIntelligenceProps) {
  const highCount = atRiskLeads.filter((l) => l.riskLevel === "high").length;
  const totalLeads = gradeDistribution.reduce((sum, g) => sum + g.count, 0);

  if (isLoading) return <PageLoader size="section" />;

  const hasData = atRiskLeads.length > 0 || gradeDistribution.length > 0 || recentLeads.length > 0;

  return (
    <section aria-labelledby="lead-intelligence-title" className="min-w-0 rounded-xl border bg-card text-card-foreground">
      <header className="flex flex-wrap items-center justify-between gap-2 p-4 pb-2">
        <h3 id="lead-intelligence-title" className="flex items-center gap-1.5 text-base font-semibold leading-6">
          <AlertCircleIcon aria-hidden className="size-4 text-muted-foreground" />
          Lead Intelligence
        </h3>
        <div className="flex items-center gap-1.5">
          <StatusBadge tone={highCount > 0 ? "danger" : "neutral"}>{highCount} High Risk</StatusBadge>
          <span className="inline-flex h-5 items-center gap-1 rounded-full border px-2 text-xs font-medium tabular-nums text-muted-foreground" title="Graded leads">
            <StarIcon aria-hidden className="size-3" />
            {totalLeads.toLocaleString()}
          </span>
        </div>
      </header>

      <div className="flex flex-col gap-4 p-4 pt-2">
        {/* ── At-Risk Leads ── */}
        <Block title="At-Risk Leads">
          {!hasData && atRiskLeads.length === 0 && <EmptyLine>No at-risk leads detected.</EmptyLine>}

          <ul className="flex flex-col gap-1">
            {atRiskLeads.slice(0, 5).map((lead) => {
              const reconnectChance = lead.churnScore != null
                ? Math.max(5, Math.min(95, Math.round((1 - lead.churnScore) * 100)))
                : 50;

              return (
                <li key={lead.id} className="group flex items-center gap-2.5 rounded-lg px-2 py-2 transition-colors hover:bg-accent/60 focus-within:bg-accent/60">
                  <Avatar className="size-8 shrink-0 ring-1 ring-border">
                    <AvatarFallback className="bg-muted text-xs font-semibold">{initials(lead.name)}</AvatarFallback>
                  </Avatar>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-sm font-medium">{lead.name}</span>
                      <StatusBadge tone={riskTone[lead.riskLevel] ?? "info"} className="shrink-0">
                        {lead.riskLevel.charAt(0).toUpperCase() + lead.riskLevel.slice(1)}
                      </StatusBadge>
                    </div>
                    <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <span className="truncate">{lead.company || "—"}</span>
                      <span aria-hidden>·</span>
                      <span className="shrink-0 font-medium tabular-nums" title="Chance to reconnect">{reconnectChance}%</span>
                      <span className="ml-auto shrink-0">{timeAgo(lead.daysSinceContact)}</span>
                    </div>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 shrink-0 px-2 text-xs opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 max-sm:h-11 max-sm:opacity-100"
                  >
                    Re-engage
                  </Button>
                </li>
              );
            })}
          </ul>
        </Block>

        <div className="border-t" />

        {/* ── Grade Distribution ── */}
        <Block title="Grade Distribution">
          {gradeDistribution.length === 0 && <EmptyLine>No graded leads yet.</EmptyLine>}

          <ul className="flex flex-col gap-2.5">
            {gradeDistribution.map((g) => {
              const gd = gradeDisplay(g.grade);
              return (
                <li key={g.grade} className="flex items-center gap-2">
                  <GradeIcon grade={g.grade} label={g.label} className={cn("size-4", gd.text)} />
                  <div className="min-w-0 flex-1">
                    <div className="mb-1 flex items-center justify-between gap-2 text-sm">
                      <span className="text-muted-foreground">{g.label}</span>
                      <span className="font-semibold tabular-nums">{g.count.toLocaleString()}</span>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-muted" aria-hidden>
                      <div className={cn("h-full rounded-full", gd.bar)} style={{ width: `${g.percent}%` }} />
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </Block>

        <div className="border-t" />

        {/* ── Recently Added ── */}
        <Block title="Top Scored">
          {recentLeads.length === 0 && <EmptyLine>No recent leads.</EmptyLine>}

          <ul className="flex flex-col">
            {recentLeads.map((lead) => {
              const gd = gradeDisplay(lead.grade);
              return (
                <li key={lead.id} className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 transition-colors hover:bg-accent/60">
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <GradeIcon grade={lead.grade} label={gd.label} className={cn("size-4", gd.text)} />
                    <span className="shrink-0 text-sm font-medium">{lead.name}</span>
                    <span aria-hidden className="shrink-0 text-muted-foreground">·</span>
                    <span className="min-w-0 truncate text-sm text-muted-foreground">{lead.company}</span>
                  </div>
                  <span className="shrink-0 text-xs text-muted-foreground">{lead.addedAt ? relativeAdded(lead.addedAt) : "—"}</span>
                </li>
              );
            })}
          </ul>
        </Block>
      </div>
    </section>
  );
}
