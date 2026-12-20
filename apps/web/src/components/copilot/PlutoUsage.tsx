import { AlertTriangle } from "lucide-react";
import { useEnforcedCredits } from "@/hooks/useAiCredits";
import { CreditsMeter } from "@/components/credits/CreditsMeter";
import type { CopilotUsage } from "@/lib/api/copilot-api";
import { cn } from "@/lib/utils";

/** Share of the daily call budget at which the amber warning starts (the same 20 percent left the old counter used). */
export const nearlyUsed = (u: CopilotUsage) => u.exhausted || (u.budget > 0 && u.remaining / u.budget <= 0.2);

/**
 * What the Pluto headers (full page and side panel) say about limits.
 * - Credits enforced: the AI credit balance is the headline. The old "used/budget today" counter is gone; the daily call budget shows only as
 *   a quiet "safety limit" warning when it is nearly used or used up (the server still enforces it).
 * - Credits not enforced (off, shadow, loading, error): exactly the old "used/budget today" text, unchanged.
 */
export function PlutoUsage({ usage, variant }: { usage: CopilotUsage | undefined; variant: "page" | "panel" }) {
  const credits = useEnforcedCredits();
  const title = usage ? `Model calls used today by this workspace: ${usage.used} of ${usage.budget}. The daily safety limit resets at 00:00 UTC.` : undefined;
  if (!credits) {
    if (!usage) return null;
    const low = usage.budget > 0 && usage.remaining / usage.budget <= 0.2;
    return variant === "page"
      ? <span className={cn("hidden shrink-0 text-[11px] md:inline", low ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground")} title="Model calls used today by this workspace">{`${usage.used}/${usage.budget} today`}</span>
      : <span className={low ? "text-[11px] text-amber-700 dark:text-amber-300" : "hidden text-[11px] text-muted-foreground xl:inline"} title="Model calls used today by this workspace">{usage.used}/{usage.budget} today</span>;
  }
  const warn = !!usage && nearlyUsed(usage);
  const words = usage?.exhausted ? "Daily safety limit reached" : "Daily safety limit almost reached";
  const tone = usage?.exhausted ? "text-destructive" : "text-amber-700 dark:text-amber-300";
  return (
    <>
      {/* on a phone the page header has no room (the name would vanish): the chip under the input shows it there */}
      <CreditsMeter variant="chip" compact className={variant === "page" ? "hidden sm:inline-flex" : undefined} />
      {warn && variant === "page" && (
        <span data-testid="copilot-safety-limit" className={cn("hidden shrink-0 text-[11px] md:inline", tone)} title={title}>{words}</span>
      )}
      {/* the side panel is narrow: a small warning sign with the words in its tooltip, and the full explanation sits above the input once the limit is reached */}
      {warn && variant === "panel" && (
        <span data-testid="copilot-safety-limit" className={cn("inline-flex shrink-0 items-center", tone)} title={`${words}. ${title}`}>
          <AlertTriangle className="size-3.5" aria-hidden />
          <span className="sr-only">{words}</span>
        </span>
      )}
    </>
  );
}
