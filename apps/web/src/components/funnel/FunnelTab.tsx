"use client";

/** The Funnel tab of a campaign: the funnel of that campaign's leads (the same scope as its Audience tab). */
import { FunnelView } from "./FunnelView";

export default function FunnelTab({ campaignId }: { campaignId: string }) {
  return <FunnelView campaignId={campaignId} />;
}
