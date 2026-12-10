"use client";

import { BrainIcon, TrendingUpIcon, TrendingDownIcon } from "lucide-react";

import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";

const insights = [
  { title: "Best Message Length",      value: "150–200 chars",    confidence: 94, trend: "up"     },
  { title: "Optimal Send Time",         value: "9–11 AM EST",    confidence: 87, trend: "up"     },
  { title: "Personalization Lift",       value: "+38% replies",   confidence: 91, trend: "up"     },
  { title: "Follow-up Timing",          value: "3 days optimal",  confidence: 82, trend: "neutral" },
  { title: "Connection Request Rate",   value: "67% acceptance", confidence: 89, trend: "up"     },
  { title: "Subject Line Pattern",       value: "Question format", confidence: 76, trend: "up"     },
];

export function MlInsights() {
  return (
    <Card>
      <CardHeader className="p-3 pb-2">
        <div className="flex items-center justify-between">
          <CardTitle className="text-sm flex items-center gap-1">
            <BrainIcon className="size-3" />
            ML Insights
          </CardTitle>
          <Badge variant="secondary" className="text-[10px] px-1 h-4">5m ago</Badge>
        </div>
      </CardHeader>
      <CardContent className="p-3 pt-1">
        <div className="flex flex-col gap-2">
          {insights.map((insight) => (
            <div key={insight.title} className="flex items-center justify-between gap-2">
              <div className="flex flex-col gap-0 flex-1 min-w-0">
                <div className="flex items-center gap-1">
                  <span className="text-xs font-medium truncate">{insight.title}</span>
                  {insight.trend === "up" && (
                    <TrendingUpIcon className="size-2 text-emerald-500 shrink-0" />
                  )}
                  {insight.trend === "down" && (
                    <TrendingDownIcon className="size-2 text-red-500 shrink-0" />
                  )}
                </div>
              </div>
              <div className="flex flex-col items-end gap-0 shrink-0">
                <span className="text-xs font-semibold">{insight.value}</span>
                <span className="text-[10px] text-muted-foreground">{insight.confidence}%</span>
              </div>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
