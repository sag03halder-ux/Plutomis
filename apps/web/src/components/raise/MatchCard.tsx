import { useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, Check, ChevronDown, Loader2, Plus } from "lucide-react";
import { ColdOutreachChip, ContactMethodChip, SectorChips, StageChips, TypeChip, UnverifiedBadge } from "@/components/funds/FundBadges";
import { Button } from "@/components/ui/button";
import type { Match } from "@/lib/api/funding-raise-api";
import { chequeText, fundTypeLabel } from "@/lib/fundraising";
import { fitLine } from "@/lib/funding-raise";
import { cn } from "@/lib/utils";
import { usePrefetchFund } from "./fund-prefetch";
import { TierBadge } from "./TierBadge";

const signalsCount = (s: string) => Number.parseInt(s, 10);

/**
 * One investor ranked for the founder, readable in one glance: the name, the tier and score, ONE line on why they fit (the first reason), the first
 * warning if there is one, and one button: Add to pipeline (one click, nothing is sent). "Why" opens the rest: every reason and warning, the stages and
 * sectors, how they like to be approached and how many signals the score is based on.
 */
export function MatchCard({ match, canWrite, adding, onAdd }: { match: Match; canWrite: boolean; adding: boolean; onAdd: () => void }) {
  const [open, setOpen] = useState(false);
  const f = match.fund;
  const cheque = chequeText(f.cheque_min_usd, f.cheque_max_usd);
  const fit = fitLine(match.reasons);
  const thin = signalsCount(match.signals_used) > 0 && signalsCount(match.signals_used) < 4;
  const more = match.reasons.filter((r) => r.trim()).length - (fit?.used ?? 0) + Math.max(0, match.warnings.length - 1);
  const prefetchFund = usePrefetchFund();
  const detailsId = `match-why-${f.id}`;
  return (
    <li className="rounded-xl border bg-card p-4 transition-colors hover:border-foreground/20" data-testid="match-card" data-tier={match.tier}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="min-w-0 flex-1 basis-64 space-y-1.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Link to={`/funds/${f.slug}`} onPointerEnter={() => prefetchFund(f.slug)} onFocus={() => prefetchFund(f.slug)} className="min-w-0 truncate text-base font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{f.name}</Link>
            <TierBadge tier={match.tier} score={match.score} />
          </div>
          {fit && <p className="flex gap-2 text-sm" data-testid="fit-line"><Check className="mt-0.5 size-4 shrink-0 text-success" aria-hidden /><span>{fit.text}</span></p>}
          {match.warnings[0] && (
            <p className="flex gap-2 text-sm text-warning-fg" data-testid="warning-line"><AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden /><span><span className="font-medium">Heads up: </span>{match.warnings[0]}</span></p>
          )}
          <p className="text-xs text-muted-foreground">
            {fundTypeLabel(f.fund_type)}. {f.country}{cheque ? `. Cheque ${cheque}` : ". Cheque not stated"}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2 max-sm:w-full">
          <Button type="button" variant="ghost" size="sm" className="max-sm:h-11 max-sm:flex-1" aria-expanded={open} aria-controls={detailsId} onClick={() => setOpen((v) => !v)}>
            Why{more > 0 ? ` (${more} more)` : ""} <ChevronDown className={cn("transition-transform", open && "rotate-180")} aria-hidden />
          </Button>
          {match.in_pipeline ? (
            <Button asChild variant="secondary" size="sm" className="max-sm:h-11 max-sm:flex-1" data-testid="in-pipeline">
              <Link to={match.target_id ? `/raise/pipeline?investor=${encodeURIComponent(match.target_id)}` : "/raise/pipeline"}><Check aria-hidden /> In your pipeline</Link>
            </Button>
          ) : canWrite ? (
            <Button type="button" size="sm" onClick={onAdd} disabled={adding} className="max-sm:h-11 max-sm:flex-1" aria-label={`Add ${f.name} to your pipeline`}>
              {adding ? <Loader2 className="animate-spin" aria-hidden /> : <Plus aria-hidden />} Add to pipeline
            </Button>
          ) : null}
        </div>
      </div>

      {open && (
        <div id={detailsId} className="mt-4 space-y-3 border-t pt-4" data-testid="match-why">
          {match.reasons.length > 0 && (
            <ul className="space-y-1 text-sm" aria-label={`Why ${f.name} matches`}>
              {match.reasons.map((r) => <li key={r} className="flex gap-2"><Check className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden /><span>{r}</span></li>)}
            </ul>
          )}
          {match.warnings.length > 0 && (
            <ul className="space-y-1 rounded-lg border border-warning/40 bg-warning-bg p-2.5 text-sm" aria-label={`Heads up about ${f.name}`}>
              {match.warnings.map((w) => <li key={w} className="flex gap-2"><AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning-fg" aria-hidden /><span><span className="font-medium">Heads up: </span>{w}</span></li>)}
            </ul>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <TypeChip type={f.fund_type} label={fundTypeLabel(f.fund_type)} />
            {!f.verified && <UnverifiedBadge />}
            <StageChips items={f.stages} max={4} />
            <SectorChips items={f.sectors} max={4} />
            {f.cold_outreach && <ColdOutreachChip value={f.cold_outreach} />}
            {f.contact_method && <ContactMethodChip method={f.contact_method} />}
          </div>
          <p className="text-xs text-muted-foreground" title="How many of the six signals had data for this investor. Missing data never lowers a score.">
            Based on {match.signals_used} signals{thin ? ". Thin record, read the reasons before you add them" : ""}. Missing data never lowers a score.
          </p>
        </div>
      )}
    </li>
  );
}
