import { SparklesIcon, TargetIcon } from "lucide-react";
import { SectionCard, StatusBadge, toneSolid } from "@/components/ds";
import { Button } from "@/components/ui/button";
import type { CareerDocument, FitDoc, KeywordCheck, TailorDoc } from "@/lib/api/career-api";
import { cn } from "@/lib/utils";
import { noDashes, relativeDay, scoreTone, scoreWord } from "./career-format";
import { useMatch, useWriteAi } from "./career-hooks";
import { AiCost, CareerNotice, CopyButton } from "./CareerStates";
import { SaveToDocsButton } from "./SaveToDocsButton";

function ScoreBar({ score, label }: { score: number; label: string }) {
  const tone = scoreTone(score);
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-3xl font-semibold tabular-nums">{score}<span className="text-base font-normal text-muted-foreground"> / 100</span></span>
        <StatusBadge tone={tone}>{scoreWord(score)}</StatusBadge>
      </div>
      <div className="h-2 w-full overflow-hidden rounded-full bg-muted" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={score}>
        <div className={cn("h-full rounded-full", toneSolid[tone])} style={{ width: `${Math.max(2, score)}%` }} />
      </div>
    </div>
  );
}

function Chips({ items, tone, required }: { items: string[]; tone: "success" | "warning"; required?: Set<string> }) {
  if (!items.length) return <p className="text-sm text-muted-foreground">None</p>;
  return (
    <ul className="flex flex-wrap gap-1.5">
      {items.map((t) => (
        <li key={t}>
          <StatusBadge tone={required?.has(t) ? "danger" : tone}>{t}{required?.has(t) ? " (asked for)" : ""}</StatusBadge>
        </li>
      ))}
    </ul>
  );
}

function List({ items }: { items: string[] }) {
  return <ul className="list-disc space-y-1 pl-5 text-sm">{items.map((x, i) => <li key={i} className="break-words">{noDashes(x)}</li>)}</ul>;
}

/**
 * Fit: the free keyword check first (what the posting names that the resume shows or misses), then two AI reads that only use the person's own facts:
 * an honest fit read and resume tailoring (summary and bullet rewrites with the original next to the suggestion).
 */
export function FitPanel({ appId, canWrite, check, onCheck, fit, tailor }: { appId: string; canWrite: boolean; check: KeywordCheck | null; onCheck: (c: KeywordCheck) => void; fit?: CareerDocument<FitDoc>; tailor?: CareerDocument<TailorDoc> }) {
  const match = useMatch();
  const ai = useWriteAi();
  const required = new Set(check?.required_missing ?? []);
  const busyKind = ai.isPending ? ai.variables?.kind : null;
  return (
    <div className="space-y-4">
      <SectionCard
        title="Keyword check"
        description="Free and instant: the skills and terms the posting names, found or missing in your resume and LinkedIn profile."
        actions={<Button size="sm" variant={check ? "outline" : "default"} onClick={() => match.mutate(appId, { onSuccess: onCheck })} disabled={match.isPending} className="gap-1.5 max-sm:h-11"><TargetIcon className="size-4" aria-hidden /> {match.isPending ? "Checking..." : check ? "Check again" : "Run the keyword check"}</Button>}
      >
        <CareerNotice error={match.error} onDismiss={() => match.reset()} className="mb-3" />
        {!check ? (
          <p className="text-sm text-muted-foreground">Run the check to see how your resume reads against this posting.</p>
        ) : !check.usable ? (
          <List items={check.notes} />
        ) : (
          <div className="space-y-4" data-testid="keyword-check">
            <ScoreBar score={check.score} label="Keyword match score" />
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2"><h3 className="text-sm font-semibold">Found in your resume ({check.matched.length})</h3><Chips items={check.matched} tone="success" /></div>
              <div className="space-y-2"><h3 className="text-sm font-semibold">Missing ({check.missing.length})</h3><Chips items={check.missing} tone="warning" required={required} /></div>
            </div>
            {check.notes.length > 0 && <div className="space-y-1.5"><h3 className="text-sm font-semibold">What to do</h3><List items={check.notes} /></div>}
            <p className="text-xs text-muted-foreground">Only add a word if it is true for you. A recruiter will ask about it.</p>
          </div>
        )}
      </SectionCard>

      <SectionCard
        title="AI fit read and resume tailoring"
        description="Written only from your resume and LinkedIn profile. Gaps are named, never papered over."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <AiCost />
            <Button size="sm" variant="outline" onClick={() => ai.mutate({ id: appId, kind: "fit" })} disabled={!canWrite || ai.isPending} className="gap-1.5 max-sm:h-11"><SparklesIcon className="size-4" aria-hidden /> {busyKind === "fit" ? "Reading..." : fit ? "New fit read" : "Fit read"}</Button>
            <Button size="sm" onClick={() => ai.mutate({ id: appId, kind: "tailor" })} disabled={!canWrite || ai.isPending} className="gap-1.5 max-sm:h-11"><SparklesIcon className="size-4" aria-hidden /> {busyKind === "tailor" ? "Writing..." : tailor ? "Tailor again" : "Tailor my resume"}</Button>
          </div>
        }
      >
        <CareerNotice error={ai.error} onDismiss={() => ai.reset()} className="mb-3" />
        {!canWrite && <p className="mb-3 text-sm text-muted-foreground">Your workspace role can read these drafts but not write new ones.</p>}
        {!fit && !tailor ? (
          <p className="text-sm text-muted-foreground">Nothing written yet. The fit read tells you honestly how you match; tailoring rewrites your summary and bullets for this job.</p>
        ) : (
          <div className="space-y-6">
            {fit && (
              <section aria-label="Fit read" className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-semibold">Fit read</h3><div className="flex flex-wrap items-center gap-2"><span className="text-xs text-muted-foreground">Written {relativeDay(fit.created_at)}</span>{canWrite && <SaveToDocsButton appId={appId} kind="fit" />}</div></div>
                <ScoreBar score={fit.body.score} label="AI fit score" />
                <p className="text-sm">{noDashes(fit.body.verdict)}</p>
                <div className="grid gap-4 md:grid-cols-3">
                  <div className="space-y-1.5"><h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Strengths</h4><List items={fit.body.strengths} /></div>
                  <div className="space-y-1.5"><h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Gaps</h4>{fit.body.gaps.length ? <List items={fit.body.gaps} /> : <p className="text-sm text-muted-foreground">None named</p>}</div>
                  <div className="space-y-1.5"><h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Before you apply</h4><List items={fit.body.advice} /></div>
                </div>
              </section>
            )}
            {tailor && (
              <section aria-label="Tailored resume" className="space-y-3 border-t pt-5 first:border-t-0 first:pt-0">
                <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-semibold">Tailored resume</h3><div className="flex flex-wrap items-center gap-2"><span className="text-xs text-muted-foreground">Written {relativeDay(tailor.created_at)}</span>{canWrite && <SaveToDocsButton appId={appId} kind="tailor" />}</div></div>
                <div className="space-y-2 rounded-lg border bg-muted/30 p-3">
                  <div className="flex items-center justify-between gap-2"><h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Summary</h4><CopyButton text={tailor.body.summary} what="Summary" size="icon" /></div>
                  <p className="text-sm">{noDashes(tailor.body.summary)}</p>
                </div>
                <ul className="space-y-3">
                  {tailor.body.bullets.map((b, i) => (
                    <li key={i} className="grid gap-2 rounded-lg border p-3 md:grid-cols-2">
                      <div className="space-y-1">
                        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{b.original ? "Your line" : "New line from your facts"}</p>
                        <p className="break-words text-sm text-muted-foreground">{b.original ? noDashes(b.original) : "Built only from what your resume already says."}</p>
                      </div>
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2"><p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Suggested</p><CopyButton text={b.suggested} what="Bullet" size="icon" /></div>
                        <p className="break-words text-sm">{noDashes(b.suggested)}</p>
                        {b.why && <p className="text-xs text-muted-foreground">Answers: {noDashes(b.why)}</p>}
                      </div>
                    </li>
                  ))}
                </ul>
                {tailor.body.keywords.length > 0 && <div className="space-y-1.5"><h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Words you can honestly add</h4><Chips items={tailor.body.keywords} tone="success" /></div>}
                {tailor.body.warnings.length > 0 && <div className="space-y-1.5"><h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Be careful</h4><List items={tailor.body.warnings} /></div>}
              </section>
            )}
          </div>
        )}
      </SectionCard>
    </div>
  );
}
