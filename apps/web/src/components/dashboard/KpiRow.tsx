"use client";

import { MetricTile, RateTile, type MetricState } from "@/components/ds";
import { RANGE_LABEL, type KpiModel, type TimeRange } from "@/lib/dashboard-model";

/**
 * Four honest tiles. Rates show the count behind them and are marked directional under 20; a failed load says so and
 * offers Retry (never zeros); no data is a dash with a reason. Days are UTC, as the counters are stored.
 */
export function KpiRow({ kpis, range, state, acceptanceState = "ready", onRetry }: { kpis?: KpiModel; range: TimeRange; state: MetricState; acceptanceState?: MetricState; onRetry: () => void }) {
  const windowLabel = RANGE_LABEL[range];
  const failed = state === "error";
  const loading = state === "loading";
  return (
    <section aria-label="Key numbers" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <MetricTile
        label="Invites sent"
        value={kpis?.invites.value.toLocaleString("en-US")}
        detail="connection requests"
        window={windowLabel}
        definition="Connection requests sent in the range. Days are UTC."
        state={failed || loading ? state : "ready"}
        onRetry={onRetry}
      />
      {kpis?.acceptance && !failed && !loading ? (
        <RateTile label="Invites accepted" rate={kpis.acceptance} window={windowLabel} definition="Of the connection requests sent in the range, the share accepted so far. It uses the same counts as the Outreach funnel below. Acceptance lags invites by days, so recent weeks read low." />
      ) : (
        <MetricTile label="Invites accepted" window={windowLabel} state={failed || loading ? state : acceptanceState === "ready" ? "unavailable" : acceptanceState} onRetry={onRetry} />
      )}
      {kpis && !failed && !loading ? (
        <RateTile label="Reply rate" rate={kpis.reply} window={windowLabel} definition="Replies in the range divided by messages sent in the range." />
      ) : (
        <MetricTile label="Reply rate" window={windowLabel} state={failed || loading ? state : "unavailable"} onRetry={onRetry} />
      )}
      <MetricTile
        label="Campaigns sending"
        window="Now"
        value={kpis?.campaigns.sending.toLocaleString("en-US")}
        detail={kpis ? `of ${kpis.campaigns.total.toLocaleString("en-US")} ${kpis.campaigns.total === 1 ? "campaign" : "campaigns"}` : undefined}
        definition="Campaigns whose status is Active. They send inside their working hours and daily limits."
        state={failed || loading ? state : kpis ? "ready" : "unavailable"}
        unavailableText="No campaigns yet"
        onRetry={onRetry}
      />
    </section>
  );
}
