import { Link } from "react-router-dom";
import { Coins } from "lucide-react";
import { useEnforcedCredits } from "@/hooks/useAiCredits";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import type { CreditsSummary } from "@/lib/api/ai-credits-api";
import { formatCredits, formatDate, remainingPercent, SETTINGS_USAGE_PATH } from "./format";

/** The words for the balance: "12,345 credits left", "No credits left", "Unlimited credits". Plain English, no model or token talk. */
export function creditsLabel(s: CreditsSummary): string {
  if (s.unlimited) return "Unlimited credits";
  if (s.state === "exhausted") return "No credits left";
  return `${formatCredits(s.remaining)} credits left`;
}

/** The shortest form, for a phone header: "14,210", "0" or "No limit". */
export function creditsShort(s: CreditsSummary): string {
  if (s.unlimited) return "No limit"; // (the compact chip is not shown on a phone at all for this: nothing to watch)
  if (s.state === "exhausted") return "0";
  return formatCredits(s.remaining);
}

/** The hover and screen reader text: the allowance and when it resets. */
export function creditsTitle(s: CreditsSummary): string {
  if (s.unlimited) return "Your workspace has no AI credit limit. See your usage.";
  const parts = [creditsLabel(s)];
  if (s.allowance) parts.push(`${s.on_trial ? "Trial credits" : "Monthly credits"}: ${formatCredits(s.allowance)}`);
  if (s.resets_at) parts.push(`${s.on_trial ? "Trial ends" : "Resets"} ${formatDate(s.resets_at)}`);
  return `${parts.join(". ")}. See your usage.`;
}

const toneText = (s: CreditsSummary) => (s.unlimited ? "text-muted-foreground" : s.state === "exhausted" ? "text-destructive" : s.state === "low" ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground");

interface Props {
  /** `chip` is a small pill (header, Pluto, near the input). `block` is a short card with the balance, a bar and the reset date (settings and AI panels). */
  variant?: "chip" | "block";
  /** Chip only: on a phone show just the short form (the number or 0; an unlimited account shows nothing on a phone, nothing to watch); the words come back from the `sm` width up. */
  compact?: boolean;
  /** Chip only: also close a drawer or panel when the link is used. */
  onNavigate?: () => void;
  className?: string;
}

/**
 * Your AI allowance, one component everywhere. It renders NOTHING unless credits are enforced for this workspace (the API says `enabled`):
 * while loading, on an error, and in off or shadow mode the old display stays exactly as it was. Links to Settings > Usage and credits.
 */
export function CreditsMeter({ variant = "chip", compact, onNavigate, className }: Props) {
  const s = useEnforcedCredits();
  if (!s) return null;
  const exhausted = !s.unlimited && s.state === "exhausted";
  const tone = toneText(s);

  if (variant === "chip") {
    return (
      <Link to={SETTINGS_USAGE_PATH} onClick={onNavigate} data-testid="credits-chip" data-state={s.unlimited ? "unlimited" : s.state ?? "ok"} aria-label={creditsTitle(s)} title={creditsTitle(s)} className={cn("inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 text-[11px] font-medium hover:bg-muted", compact && s.unlimited && "hidden sm:inline-flex", exhausted && "border-destructive/40 bg-destructive/5", tone, className)}>
        <Coins className="size-3" aria-hidden />
        {compact ? <><span className="tabular-nums sm:hidden">{creditsShort(s)}</span><span className="hidden sm:inline">{creditsLabel(s)}</span></> : creditsLabel(s)}
      </Link>
    );
  }

  const pct = remainingPercent(s);
  return (
    <div data-testid="credits-block" data-state={s.unlimited ? "unlimited" : s.state ?? "ok"} className={cn("rounded-lg border px-4 py-3", exhausted && "border-destructive/40 bg-destructive/5", s.state === "low" && !s.unlimited && "border-amber-500/40 bg-amber-500/5", className)}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <div className="flex items-center gap-2 text-sm font-medium"><Coins className="size-4 text-muted-foreground" aria-hidden />AI credits</div>
        <Link to={SETTINGS_USAGE_PATH} className="text-xs font-medium text-primary hover:underline">{exhausted && s.can_buy ? "Add credits" : "Usage and credits"}</Link>
      </div>
      <p className={cn("mt-1 text-2xl font-semibold tabular-nums leading-tight", exhausted && "text-destructive")} data-testid="credits-block-balance">
        {s.unlimited ? "Unlimited" : formatCredits(s.remaining)} <span className="text-sm font-normal text-muted-foreground">{s.unlimited ? "credits, no limit" : "credits left"}</span>
      </p>
      {!s.unlimited && (s.allowance ?? 0) > 0 && (
        <Progress value={pct} className={cn("mt-2 h-1.5", s.state === "low" && "[&>div]:bg-amber-500", exhausted && "[&>div]:bg-destructive")} aria-label="Share of this month's credits left" />
      )}
      <p className="mt-1.5 text-xs text-muted-foreground">
        {s.unlimited
          ? "Your workspace has no AI credit limit."
          : exhausted
            ? `AI features are paused${s.resets_at ? ` until your credits reset on ${formatDate(s.resets_at)}` : ""}.${s.can_buy ? "" : " An owner or admin can add more."}`
            : `${s.on_trial ? "Trial credits" : "Monthly credits"}: ${formatCredits(s.allowance)}${s.resets_at ? `. ${s.on_trial ? "Trial ends" : "Resets"} ${formatDate(s.resets_at)}.` : "."}`}
      </p>
    </div>
  );
}
