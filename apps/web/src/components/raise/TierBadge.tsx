import { StatusBadge } from "@/components/ds";
import type { Tier } from "@/lib/api/funding-raise-api";
import { TIER_LABEL, TIER_TONE } from "@/lib/funding-raise";

/** The tier is always a word ("Strong match"); colour only supports it. */
export function TierBadge({ tier, score }: { tier: Tier; score?: number }) {
  return (
    <StatusBadge tone={TIER_TONE[tier]} className="font-medium">
      {TIER_LABEL[tier]}{typeof score === "number" ? `, ${score}` : ""}
    </StatusBadge>
  );
}
