"use client";

import { TrendingUpIcon, TrendingDownIcon, MinusIcon } from "lucide-react";
import { PageLoader } from "@/components/PageLoader";

export interface DashboardStats {
  profileViews: number;
  invitesSent: number;
  inMails: number;
  replies: number;
  accepted: number;
  messagesSent: number;
}

type TrendDirection = "up" | "down" | "neutral";

interface StatCardData {
  title: string;
  value: number;
  change: string;
  trend: TrendDirection;
  period: string;
  accent: string;
  accentBg: string;
}

const CARD_CONFIG: Array<{
  key: keyof DashboardStats;
  title: string;
  accent: string;
  accentBg: string;
}> = [
  { key: "profileViews", title: "Profile Views", accent: "text-blue-500", accentBg: "bg-blue-500/10" },
  { key: "invitesSent",  title: "Invites Sent",   accent: "text-violet-500", accentBg: "bg-violet-500/10" },
  { key: "inMails",      title: "InMails",        accent: "text-indigo-500", accentBg: "bg-indigo-500/10" },
  { key: "replies",      title: "Replies",         accent: "text-amber-500", accentBg: "bg-amber-500/10" },
  { key: "accepted",     title: "Acceptances",    accent: "text-emerald-500", accentBg: "bg-emerald-500/10" },
  { key: "messagesSent", title: "Messages Sent",  accent: "text-rose-500", accentBg: "bg-rose-500/10" },
];

function StatCard({
  title,
  value,
  change,
  trend,
  period,
  accentBg,
}: StatCardData) {
  return (
    <div className="group relative flex flex-col gap-2 rounded-xl border border-border/50 bg-card p-4 hover:border-border transition-all duration-200">
      {/* Top accent bar */}
      <div
        className={`absolute top-0 left-3 right-3 h-[2px] rounded-b-full ${accentBg} opacity-60 group-hover:opacity-100 transition-opacity`}
      />

      <div className="flex items-center justify-between pt-1">
        <span className="text-[11px] font-medium text-muted-foreground uppercase tracking-wide">
          {title}
        </span>
        <div
          className={`flex items-center gap-0.5 text-[11px] font-semibold tabular-nums ${
            trend === "up"
              ? "text-emerald-500"
              : trend === "down"
                ? "text-rose-500"
                : "text-muted-foreground"
          }`}
        >
          {trend === "up" ? (
            <TrendingUpIcon className="size-3" />
          ) : trend === "down" ? (
            <TrendingDownIcon className="size-3" />
          ) : (
            <MinusIcon className="size-3" />
          )}
          {change}
        </div>
      </div>

      <div className="flex items-end gap-2">
        <span className="text-2xl font-bold tracking-tight tabular-nums">
          {value.toLocaleString()}
        </span>
      </div>

      <span className="text-[10px] text-muted-foreground/60">{period}</span>
    </div>
  );
}

interface SectionCardsProps {
  stats?: DashboardStats;
  period?: string;
  isLoading?: boolean;
}

export function SectionCards({ stats, period = "Last 7 days", isLoading = false }: SectionCardsProps) {
  if (isLoading) {
    return <PageLoader size="section" />;
  }

  // Always render the 6 stat cards — never replace them with empty state.
  // If stats is undefined (api never returned), fall back to zeros.
  const effective = stats ?? {
    profileViews: 0,
    invitesSent: 0,
    inMails: 0,
    replies: 0,
    accepted: 0,
    messagesSent: 0,
  };

  const cards: StatCardData[] = CARD_CONFIG.map((c) => {
    const raw = effective[c.key];
    return {
      title: c.title,
      value: raw ?? 0,
      change: raw ? "+0" : "0",
      trend: "neutral" as TrendDirection,
      period,
      accent: c.accent,
      accentBg: c.accentBg,
    };
  });

  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
      {cards.map((card) => (
        <StatCard key={card.title} {...card} />
      ))}
    </div>
  );
}
