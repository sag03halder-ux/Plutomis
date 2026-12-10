import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { campaignsApi } from "@/lib/api/campaigns-api";
import { accountsApi } from "@/lib/api/accounts-api";
import { campaignOverviewApi, campaignOverviewKeys } from "@/lib/api/campaign-overview-api";
import { acceptanceFromFunnel, type LeadCountsById, type TimeRange } from "@/lib/dashboard-model";
import { funnelApi } from "@/lib/api/funnel-api";
import { presetPeriod, viewerTimeZone } from "@/lib/funnel";
import { queryKeys } from "@/lib/query";
import { dashboardApi, fetchAttention, fetchCapacity, type AnalyticsTimeRange, type TopScoredLead } from "@/lib/api/dashboard-api";
import type { AtRiskLead, GradeBucket, RecentLead } from "@/components/lead-intelligence";
import type { SendTimeSlot } from "@/components/ai-insights";

/** Keys start with the workspace so a switch never shows another workspace's numbers. */
const key = (workspaceId: string | null, ...rest: unknown[]) => ["dashboard", workspaceId, ...rest] as const;

/** Throws the API error message so a failed call is an error state, never a page of zeros. */
function unwrap<T>(res: { data: T | null; error: { message: string } | null }): T {
  if (res.error) throw new Error(res.error.message);
  if (res.data === null) throw new Error("No data");
  return res.data;
}

export function useAttention() {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: key(workspaceId, "attention"),
    queryFn: ({ signal }) => fetchAttention(signal),
    enabled: !!workspaceId,
    staleTime: 15_000,
    refetchInterval: 60_000,
    retry: 1,
  });
}

export function useCapacity() {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: key(workspaceId, "capacity"),
    queryFn: ({ signal }) => fetchCapacity(signal),
    enabled: !!workspaceId,
    staleTime: 15_000,
    refetchInterval: 60_000,
    retry: 1,
  });
}

export function useAnalytics(range: AnalyticsTimeRange) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: key(workspaceId, "analytics", range),
    queryFn: async () => unwrap(await dashboardApi.getAnalytics(workspaceId!, { timeRange: range })),
    enabled: !!workspaceId,
    staleTime: 30_000,
    retry: 1,
  });
}

/**
 * The funnel numbers behind the Acceptance tile: the built-in Outreach funnel for the leads contacted in the range, the same request the
 * funnel widget below the tiles makes, so the tile and the funnel can never disagree about "sent" and "accepted".
 */
export function useFunnelAcceptance(range: TimeRange) {
  const { workspaceId } = useWorkspace();
  const tz = useMemo(viewerTimeZone, []);
  const req = useMemo(() => {
    const period = presetPeriod(range, tz);
    return { ...(period ? { ...period, anchor: "contacted_in_period" as const } : {}), tz, times: false };
  }, [tz, range]);
  return useQuery({
    queryKey: queryKeys.funnel.run(workspaceId, { tile: "acceptance", ...req }),
    queryFn: async ({ signal }) => acceptanceFromFunnel((await funnelApi.run(req, signal)).stages),
    enabled: !!workspaceId,
    staleTime: 60_000,
    retry: 1,
  });
}

export function useDashboardCampaigns() {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: key(workspaceId, "campaigns"),
    queryFn: async () => {
      const { data, error } = await campaignsApi.list(workspaceId!);
      if (error) throw new Error(error.message);
      return (Array.isArray(data) ? data : []) as any[];
    },
    enabled: !!workspaceId,
    staleTime: 30_000,
    retry: 1,
  });
}

/**
 * Lead counts per campaign from the campaign overview (the Campaigns page's source). The campaign rows' own counters are not kept for
 * every campaign, so the table falls back to these. A failure is not an error on the page: the table just shows what the rows say.
 */
export function useCampaignLeadCounts() {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: campaignOverviewKeys.all(workspaceId),
    queryFn: ({ signal }) => campaignOverviewApi.list(signal),
    select: (rows): LeadCountsById => new Map(rows.map((r) => [r.id, r.lead_counts])),
    enabled: !!workspaceId,
    staleTime: 30_000,
    retry: 1,
  });
}

/** Whether the workspace has any LinkedIn account; null while unknown (and when the call fails, the setup card stays away). */
export function useHasLinkedInAccount() {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: key(workspaceId, "has-account"),
    queryFn: async () => {
      const { data, error } = await accountsApi.listLinkedInAccounts({ workspace_id: workspaceId! });
      if (error) throw new Error(error.message);
      return Array.isArray(data) && data.length > 0;
    },
    enabled: !!workspaceId,
    staleTime: 60_000,
    retry: 1,
  });
}

const GRADE_DISPLAY: Record<string, { label: string; bar: string; text: string }> = {
  elite: { label: "Elite Lead", bar: "bg-emerald-500", text: "text-emerald-500" },
  hot: { label: "Hot Lead", bar: "bg-blue-500", text: "text-blue-500" },
  warm: { label: "Warm Lead", bar: "bg-amber-500", text: "text-amber-500" },
  cold: { label: "Cold Lead", bar: "bg-muted-foreground", text: "text-muted-foreground" },
};

export interface LeadIntelligenceData {
  atRisk: AtRiskLead[];
  grades: GradeBucket[];
  recent: RecentLead[];
}

/** At-risk leads, grade distribution and top scored leads. A part that fails stays empty; the card has its own empty states. */
export function useLeadIntelligence() {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: key(workspaceId, "lead-intelligence"),
    enabled: !!workspaceId,
    staleTime: 60_000,
    retry: 0,
    queryFn: async (): Promise<LeadIntelligenceData> => {
      const [churn, grades, top] = await Promise.all([
        dashboardApi.getChurnAlerts(workspaceId!),
        dashboardApi.getGradeDistribution(workspaceId!),
        dashboardApi.getTopScoredLeads(workspaceId!, 5),
      ]);
      const out: LeadIntelligenceData = { atRisk: [], grades: [], recent: [] };
      if (!churn.error && churn.data) {
        out.atRisk = (churn.data.alerts ?? []).map((a) => ({
          id: a.lead_id,
          // Real data only: no invented names.
          name: a.name || "Unknown lead",
          company: a.company || "",
          riskLevel: a.risk_level as "high" | "medium" | "low",
          daysSinceContact: a.days_since_contact,
          churnScore: a.churn_score,
          campaignId: a.campaign_id ?? undefined,
        }));
      }
      if (!grades.error && grades.data) {
        const dist = grades.data.distribution ?? [];
        const total = grades.data.total ?? dist.reduce((s, g) => s + g.count, 0);
        // Grades with no leads are left out: "Elite Lead 0" rows say nothing.
        out.grades = dist
          .filter((g) => g.count > 0)
          .map((g) => {
            const d = GRADE_DISPLAY[g.grade] ?? { label: g.grade, bar: "bg-muted-foreground", text: "text-muted-foreground" };
            return { grade: g.grade, label: d.label, count: g.count, percent: total > 0 ? Math.round((g.count / total) * 100) : 0, bar: d.bar, text: d.text };
          });
      }
      if (!top.error && top.data) {
        // The route has returned both a bare array and { data: [...] }; accept either.
        const topData = top.data as unknown;
        const leads = (Array.isArray(topData) ? topData : ((topData as { data?: unknown[] }).data ?? [])) as TopScoredLead[];
        out.recent = leads.map((l) => ({
          id: l.lead_id,
          name: l.name && !l.name.match(/^[a-f0-9]{6,}$/i) ? l.name : "Unknown lead",
          grade: l.grade,
          company: l.headline || "",
          addedAt: l.last_scored_at ?? undefined,
        }));
      }
      return out;
    },
  });
}

export interface SendTimesData {
  blocks: SendTimeSlot[];
  optimal: Array<{ day: string; hour: string; responseRate: number }>;
  timezone: string;
}

/** The send time heatmap. No invented scores: with no data the heatmap is empty. */
export function useSendTimes() {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: key(workspaceId, "send-times"),
    enabled: !!workspaceId,
    staleTime: 5 * 60_000,
    retry: 0,
    queryFn: async (): Promise<SendTimesData> => {
      const { data } = await dashboardApi.getSendTimes(workspaceId!);
      if (!data) return { blocks: [], optimal: [], timezone: "EST" };
      const slots = data.optimal_times ?? [];
      const hourScores = new Map<number, number>();
      for (const slot of slots) {
        const h = typeof slot.hour === "number" ? slot.hour : parseInt(String(slot.hour), 10);
        hourScores.set(h, Math.round((slot.expected_rate ?? 0) * 100));
      }
      const blocks: SendTimeSlot[] = [];
      if (slots.length) {
        for (let h = 8; h < 20; h++) {
          const next = h + 1;
          const label = `${h > 12 ? h - 12 : h}–${next > 12 ? next - 12 : next}${h >= 12 ? "pm" : "am"}`;
          blocks.push({ hour: label, score: hourScores.get(h) ?? 0 }); // 0 = no data for this hour
        }
      }
      return {
        blocks,
        optimal: slots.map((t) => ({ day: t.day, hour: String(t.hour), responseRate: t.expected_rate ?? 0 })),
        timezone: data.timezone || "EST",
      };
    },
  });
}
