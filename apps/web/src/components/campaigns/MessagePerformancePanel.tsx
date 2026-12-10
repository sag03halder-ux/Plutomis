"use client";

import { useState, useEffect } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PageLoader } from "@/components/PageLoader";
import { Badge } from "@/components/ui/badge";
import { campaignsApi, type CampaignMetricsResponse } from "@/lib/api/campaigns-api";
import { useAuth } from "@/contexts/AuthContext";
import { /* teamApi no longer needed */ } from "@/lib/team-api";
import {
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  LineChart,
  Line,
  CartesianGrid,
} from "recharts";
import { motion } from "motion/react";
import { Mail, Eye, MessageSquare, TrendingUp } from "lucide-react";

interface StatCardProps {
  label: string;
  value: number;
  icon: React.ReactNode;
  color: string;
  delay?: number;
}

function StatCard({ label, value, icon, color, delay = 0 }: StatCardProps) {
  return (
    <Card>
      <CardContent className="pt-6">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
              {label}
            </p>
            <motion.p
              className="text-2xl font-bold mt-1"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.4, delay }}
            >
              {value.toLocaleString()}
            </motion.p>
          </div>
          <div className={`p-2.5 rounded-lg ${color}`}>{icon}</div>
        </div>
      </CardContent>
    </Card>
  );
}

function MetricBar({
  label,
  value,
  total,
  color,
}: {
  label: string;
  value: number;
  total: number;
  color: string;
}) {
  const pct = total > 0 ? (value / total) * 100 : 0;
  return (
    <div className="space-y-1">
      <div className="flex justify-between text-xs">
        <span>{label}</span>
        <span className="font-medium tabular-nums">
          {value.toLocaleString()} ({pct.toFixed(1)}%)
        </span>
      </div>
      <div className="h-2 bg-muted rounded-full overflow-hidden">
        <motion.div
          className={`h-full rounded-full ${color}`}
          initial={{ width: 0 }}
          animate={{ width: `${pct}%` }}
          transition={{ duration: 0.7, ease: "easeOut" }}
        />
      </div>
    </div>
  );
}

export interface MessagePerformancePanelProps {
  campaignId: string;
}

export function MessagePerformancePanel({ campaignId }: MessagePerformancePanelProps) {
  const { user: authUser } = useAuth();
  const [metrics, setMetrics] = useState<CampaignMetricsResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!campaignId) return;

    const resolveAndFetch = async () => {
      setIsLoading(true);
      setError(null);

      const workspaceId = (authUser as any)?.activeWorkspaceId as string | undefined;

      if (!workspaceId) {
        setError("Could not determine workspace.");
        setIsLoading(false);
        return;
      }

      const { data, error } = await campaignsApi.getMetrics(campaignId, workspaceId);
      if (error) {
        setError(error.message);
      } else {
        setMetrics(data);
      }
      setIsLoading(false);
    };

    resolveAndFetch();
  }, [campaignId, authUser]);

  if (isLoading) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Message Performance</CardTitle>
        </CardHeader>
        <CardContent>
          <PageLoader size="section" />
        </CardContent>
      </Card>
    );
  }

  if (error || !metrics) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Message Performance</CardTitle>
        </CardHeader>
        <CardContent className="text-center text-muted-foreground text-sm py-8">
          {error || "No data available."}
        </CardContent>
      </Card>
    );
  }

  const {
    total_leads = 0,
    sent_count = 0,
    accepted_count = 0,
    messages_sent_count = 0,
    profile_views_count = 0,
    replies_received_count = 0,
    daily_metrics = [],
  } = metrics;

  // Build daily chart data
  const chartData = daily_metrics.slice(-14).map((d) => ({
    date: d.date,
    sent: d.connectionsSent || 0,
    accepted: d.connectionsAccepted || 0,
    replies: d.repliesReceived || 0,
  }));

  return (
    <div className="space-y-4">
      {/* Top-level stat cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <StatCard
          label="Total Leads"
          value={total_leads}
          icon={<TrendingUp className="w-4 h-4 text-slate-600" />}
          color="bg-slate-100"
          delay={0}
        />
        <StatCard
          label="Connections Sent"
          value={sent_count}
          icon={<Mail className="w-4 h-4 text-blue-600" />}
          color="bg-blue-100"
          delay={0.05}
        />
        <StatCard
          label="Accepted"
          value={accepted_count}
          icon={<Eye className="w-4 h-4 text-emerald-600" />}
          color="bg-emerald-100"
          delay={0.1}
        />
        <StatCard
          label="Replies"
          value={replies_received_count}
          icon={<MessageSquare className="w-4 h-4 text-purple-600" />}
          color="bg-purple-100"
          delay={0.15}
        />
      </div>

      {/* Rate metrics */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base flex items-center gap-2">
            Response Rates
            <Badge variant="outline" className="text-xs font-normal">
              Based on {sent_count.toLocaleString()} sent
            </Badge>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <MetricBar label="Open / Accepted Rate" value={accepted_count} total={sent_count} color="bg-emerald-500" />
          <MetricBar label="Response Rate" value={replies_received_count} total={sent_count} color="bg-purple-500" />
          <MetricBar label="Profile Views" value={profile_views_count} total={total_leads} color="bg-blue-500" />
          <MetricBar label="Messages Sent" value={messages_sent_count} total={total_leads} color="bg-orange-500" />
        </CardContent>
      </Card>

      {/* Daily chart */}
      {chartData.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Daily Activity (Last 14 Days)</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="h-48">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartData}>
                  <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
                  <XAxis
                    dataKey="date"
                    tick={{ fontSize: 11 }}
                    tickFormatter={(v) => v.slice(5)}
                  />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip contentStyle={{ fontSize: 12 }} />
                  <Line
                    type="monotone"
                    dataKey="sent"
                    stroke="#3b82f6"
                    strokeWidth={2}
                    dot={false}
                    name="Sent"
                  />
                  <Line
                    type="monotone"
                    dataKey="accepted"
                    stroke="#22c55e"
                    strokeWidth={2}
                    dot={false}
                    name="Accepted"
                  />
                  <Line
                    type="monotone"
                    dataKey="replies"
                    stroke="#a855f7"
                    strokeWidth={2}
                    dot={false}
                    name="Replies"
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
            <div className="flex gap-4 mt-2 justify-center">
              {[
                { color: "bg-blue-500", label: "Sent" },
                { color: "bg-emerald-500", label: "Accepted" },
                { color: "bg-purple-500", label: "Replies" },
              ].map(({ color, label }) => (
                <span key={label} className="flex items-center gap-1.5 text-xs">
                  <span className={`w-3 h-0.5 rounded ${color}`} />
                  {label}
                </span>
              ))}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
