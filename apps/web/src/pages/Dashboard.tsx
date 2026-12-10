"use client";

/**
 * Today (the dashboard). In ten seconds: what needs me, and is outreach healthy this week.
 *
 *   header      date and time zone, range switch, New campaign (opens the dialog here)
 *   Needs you   ranked list from GET /api/v1/dashboard/attention, each row with its deep link
 *   key numbers four tiles, rates with their counts, no invented deltas, errors shown as errors
 *   activity    one chart, one series at a time
 *   funnel      the Outreach funnel widget (unchanged)
 *   campaigns   the five that matter, "x of y" columns
 *   right rail  capacity today per LinkedIn account, lead intelligence
 *   below       AI insights (collapsed), as before
 * Each region loads on its own: a slow or failed one never blanks the page.
 */
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PageContainer, PageHeader, SegmentedFilter, type MetricState } from "@/components/ds";
import { AttentionList } from "@/components/dashboard/AttentionList";
import { KpiRow } from "@/components/dashboard/KpiRow";
import { ActivityChart } from "@/components/dashboard/ActivityChart";
import { CapacityCard } from "@/components/dashboard/CapacityCard";
import { CampaignsTable } from "@/components/dashboard/CampaignsTable";
import { SetupCard } from "@/components/dashboard/SetupCard";
import { BriefingBlock } from "@/components/proactive/BriefingBlock";
import { SetupScoreBlock } from "@/components/proactive/SetupScoreBlock";
import { InterviewEntryCard } from "@/components/proactive/InterviewEntryCard";
import { FunnelWidget } from "@/components/funnel/FunnelWidget";
import { LeadIntelligence } from "@/components/lead-intelligence";
import { AiInsights } from "@/components/ai-insights";
import { CreateCampaignModal } from "@/components/campaigns/CreateCampaignModal";
import { buildKpis, RANGE_OPTIONS, todayLine, type TimeRange } from "@/lib/dashboard-model";
import {
  useAnalytics,
  useFunnelAcceptance,
  useAttention,
  useCapacity,
  useCampaignLeadCounts,
  useDashboardCampaigns,
  useHasLinkedInAccount,
  useLeadIntelligence,
  useSendTimes,
} from "@/hooks/useDashboard";

export default function DashboardPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [range, setRange] = useState<TimeRange>("7d");
  const [creating, setCreating] = useState(false);

  const attention = useAttention();
  const capacity = useCapacity();
  const analytics = useAnalytics(range);
  const acceptance = useFunnelAcceptance(range);
  const campaigns = useDashboardCampaigns();
  const overview = useCampaignLeadCounts();
  const hasAccount = useHasLinkedInAccount();
  const intel = useLeadIntelligence();
  const sendTimes = useSendTimes();

  // The command menu's "New campaign" links here with ?new=campaign: open the dialog once, then drop the param.
  useEffect(() => {
    if (params.get("new") !== "campaign") return;
    setCreating(true);
    const next = new URLSearchParams(params);
    next.delete("new");
    setParams(next, { replace: true });
  }, [params, setParams]);

  const kpis = useMemo(
    () => (analytics.data && campaigns.data ? buildKpis(analytics.data.stats, campaigns.data, acceptance.data ?? null) : undefined),
    [analytics.data, campaigns.data, acceptance.data],
  );
  const kpiState: MetricState = analytics.isError || campaigns.isError ? "error" : analytics.isPending || campaigns.isPending ? "loading" : "ready";
  const acceptanceState: MetricState = acceptance.isError ? "error" : acceptance.isPending ? "loading" : "ready";
  const timeZone = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", []);
  const today = useMemo(() => todayLine(new Date(), timeZone), [timeZone]);

  // First run only: no LinkedIn account and no campaign. Unknown (still loading or failed) never shows the setup card.
  const firstRun = hasAccount.data === false && campaigns.data?.length === 0;

  const refetchKpis = () => {
    analytics.refetch();
    campaigns.refetch();
    acceptance.refetch();
  };

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Today"
        description={today}
        actions={
          <>
            <SegmentedFilter label="Range" value={range} onChange={(v) => setRange(v as TimeRange)} options={RANGE_OPTIONS} />
            <Button onClick={() => setCreating(true)}>
              <PlusIcon aria-hidden /> New campaign
            </Button>
          </>
        }
      />

      {firstRun && <SetupCard hasAccount={false} onNewCampaign={() => setCreating(true)} />}

      <InterviewEntryCard />

      <BriefingBlock />

      <AttentionList data={attention.data} loading={attention.isPending} error={attention.isError && !attention.data} onRetry={() => attention.refetch()} />

      <SetupScoreBlock variant="card" />

      <KpiRow kpis={kpis} range={range} state={kpiState} acceptanceState={acceptanceState} onRetry={refetchKpis} />

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="flex min-w-0 flex-col gap-6">
          <ActivityChart chartData={analytics.data?.chartData} loading={analytics.isPending} error={analytics.isError} onRetry={() => analytics.refetch()} />
          <FunnelWidget range={range} />
          <CampaignsTable
            campaigns={campaigns.data}
            leadCounts={overview.data}
            loading={campaigns.isPending}
            error={campaigns.isError ? "The campaign list did not load." : null}
            onRetry={() => campaigns.refetch()}
            onNew={() => setCreating(true)}
          />
          <AiInsights
            gridData={sendTimes.data?.blocks ?? []}
            optimalTimes={sendTimes.data?.optimal ?? []}
            timezone={sendTimes.data?.timezone ?? "EST"}
            timezoneCounts={[]}
            isLoading={false}
            insufficientData={hasAccount.data === false && campaigns.data?.length === 0}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          <CapacityCard data={capacity.data} loading={capacity.isPending} error={capacity.isError} onRetry={() => capacity.refetch()} />
          <LeadIntelligence
            atRiskLeads={intel.data?.atRisk ?? []}
            gradeDistribution={intel.data?.grades ?? []}
            recentLeads={intel.data?.recent ?? []}
            isLoading={false}
          />
        </div>
      </div>

      {creating && (
        <CreateCampaignModal
          isOpen={creating}
          onClose={() => setCreating(false)}
          onSuccess={(id) => {
            setCreating(false);
            navigate(`/campaigndetails?id=${encodeURIComponent(id)}`);
          }}
        />
      )}
    </PageContainer>
  );
}
