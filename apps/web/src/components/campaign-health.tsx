"use client";

import {
  ActivityIcon,
  CheckCircle2Icon,
  AlertTriangleIcon,
  XCircleIcon,
} from "lucide-react";

import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";


const campaigns = [
  {
    name: "Tech Founders Outreach",
    health: 92,
    status: "healthy",
    lastActivity: "2m ago",
    openRate: 78,
    responseRate: 34,
  },
  {
    name: "VC Partners Campaign",
    health: 45,
    status: "at_risk",
    lastActivity: "3h ago",
    openRate: 32,
    responseRate: 8,
  },
  {
    name: "Startup Founders Q1",
    health: 87,
    status: "healthy",
    lastActivity: "5m ago",
    openRate: 71,
    responseRate: 28,
  },
  {
    name: "Enterprise SaaS",
    health: 61,
    status: "degraded",
    lastActivity: "1h ago",
    openRate: 55,
    responseRate: 15,
  },
  {
    name: "Angel Investors",
    health: 98,
    status: "healthy",
    lastActivity: "1m ago",
    openRate: 85,
    responseRate: 41,
  },
];

const statusConfig = {
  healthy: {
    label: "Healthy",
    dot: "bg-emerald-500",
    bar: "bg-emerald-500",
    badge: "bg-emerald-500/10 text-emerald-500 border-0",
    Icon: CheckCircle2Icon,
  },
  degraded: {
    label: "Degraded",
    dot: "bg-amber-500",
    bar: "bg-amber-500",
    badge: "bg-amber-500/10 text-amber-500 border-0",
    Icon: AlertTriangleIcon,
  },
  at_risk: {
    label: "At Risk",
    dot: "bg-red-500",
    bar: "bg-red-500",
    badge: "bg-red-500/10 text-red-500 border-0",
    Icon: XCircleIcon,
  },
};

export function CampaignHealth() {
  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between">
          <CardTitle className="text-sm font-semibold flex items-center gap-1.5">
            <ActivityIcon className="size-3.5 text-muted-foreground" />
            Campaign Health
          </CardTitle>
          <Badge className="bg-emerald-500/10 text-emerald-500 border-0 text-[10px] font-medium gap-1.5">
            <span className="size-1.5 rounded-full bg-emerald-500 inline-block pulse-dot" />
            Live
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {campaigns.map((campaign) => {
          const cfg = statusConfig[campaign.status as keyof typeof statusConfig];
          return (
            <div
              key={campaign.name}
              className="flex items-center gap-3 group hover:bg-muted/30 rounded-lg px-2 py-2 transition-colors"
            >
              {/* Health Ring */}
              <div className="relative size-9 shrink-0">
                <svg className="size-9 -rotate-90" viewBox="0 0 36 36">
                  <circle
                    cx="18" cy="18" r="15"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="3"
                    className="text-muted/30"
                  />
                  <circle
                    cx="18" cy="18" r="15"
                    fill="none"
                    stroke={cfg.bar.replace("bg-", "var(--")}
                    strokeWidth="3"
                    strokeDasharray={`${(campaign.health / 100) * 94.2} 94.2`}
                    strokeLinecap="round"
                    className="transition-all"
                  />
                </svg>
                <span className="absolute inset-0 flex items-center justify-center text-[10px] font-bold tabular-nums">
                  {campaign.health}
                </span>
              </div>

              {/* Info */}
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-semibold truncate">{campaign.name}</span>
                  <Badge className={`${cfg.badge} text-[10px] font-medium shrink-0 gap-1`}>
                    <span className={`size-1.5 rounded-full ${cfg.dot}`} />
                    {cfg.label}
                  </Badge>
                </div>
                <div className="flex items-center gap-3 mt-0.5">
                  <span className="text-[10px] text-muted-foreground">
                    <span className="font-medium text-foreground">Open</span> {campaign.openRate}%
                  </span>
                  <span className="text-[10px] text-muted-foreground">
                    <span className="font-medium text-foreground">Rsp</span> {campaign.responseRate}%
                  </span>
                  <span className="text-[10px] text-muted-foreground/50 ml-auto">
                    {campaign.lastActivity}
                  </span>
                </div>
              </div>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
