import { Link } from "react-router-dom";
import { AlertCircleIcon, UnplugIcon, RefreshCwIcon, SparklesIcon } from "lucide-react";
import { SectionCard, StatusBadge } from "@/components/ds";
import { Button } from "@/components/ui/button";
import type { ProfileAnswer } from "@/lib/api/career-api";
import { noDashes, relativeDay } from "./career-format";
import { useProfileTips, useReadLinkedIn, useWriteProfileTips } from "./career-hooks";
import { AiCost, CareerNotice, CopyButton } from "./CareerStates";

/** The person's own LinkedIn: connected or not, the profile as last read, the free checks and the AI suggestions. Plutomis never edits LinkedIn. */
export function LinkedInTipsPanel({ answer, canWrite }: { answer: ProfileAnswer; canWrite: boolean }) {
  const read = useReadLinkedIn();
  const tips = useProfileTips();
  const write = useWriteProfileTips();
  const li = answer.profile.linkedin;
  const latest = write.data?.latest ?? tips.data?.latest ?? null;
  const checks = write.data?.checks ?? tips.data?.checks ?? [];
  return (
    <div className="space-y-4">
      <SectionCard
        title="Your LinkedIn profile"
        description={answer.account.connected ? `Read with your own account${answer.account.name ? ` (${answer.account.name})` : ""}. Reading it uses one LinkedIn lookup.` : "Career uses only your own LinkedIn account, never a teammate's."}
        actions={answer.account.connected && canWrite ? (
          <Button size="sm" variant={li ? "outline" : "default"} onClick={() => read.mutate()} disabled={read.isPending} className="gap-1.5 max-sm:h-11">
            <RefreshCwIcon className="size-4" aria-hidden /> {read.isPending ? "Reading..." : li ? "Read again" : "Read my LinkedIn profile"}
          </Button>
        ) : undefined}
      >
        <CareerNotice error={read.error} onDismiss={() => read.reset()} className="mb-3" />
        {!answer.account.connected ? (
          <div className="flex flex-col items-start gap-3 rounded-lg border border-dashed p-4">
            <p className="flex items-center gap-2 text-sm"><UnplugIcon className="size-4" aria-hidden /> Your LinkedIn account is not connected.</p>
            <Button asChild size="sm" className="max-sm:h-11"><Link to="/accounts">Connect my LinkedIn account</Link></Button>
          </div>
        ) : !li ? (
          <p className="text-sm text-muted-foreground">Not read yet. Reading it lets the checks and drafts use your real experience.</p>
        ) : (
          <div className="space-y-4">
            <div className="space-y-1">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Headline</p>
              <p className="break-words text-sm">{li.headline || "Empty"}</p>
            </div>
            <div className="space-y-1">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">About</p>
              <p className="line-clamp-5 whitespace-pre-wrap break-words text-sm text-foreground/90">{li.about || "Empty"}</p>
            </div>
            {li.experience.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Experience</p>
                <ul className="space-y-1 text-sm">{li.experience.slice(0, 5).map((e, i) => <li key={i} className="truncate">{e.title}{e.company ? ` at ${e.company}` : ""}{e.current ? " (now)" : ""}</li>)}</ul>
              </div>
            )}
            {li.education.length > 0 && <p className="truncate text-sm text-muted-foreground">Education: {li.education.map((e) => e.school).join(", ")}</p>}
            {li.skills.length > 0 && (
              <ul className="flex flex-wrap gap-1.5" aria-label="Skills">{li.skills.slice(0, 20).map((s) => <li key={s}><StatusBadge tone="neutral">{s}</StatusBadge></li>)}</ul>
            )}
            {answer.profile.linkedin_read_at && <p className="text-xs text-muted-foreground">Read {relativeDay(answer.profile.linkedin_read_at)}</p>}
          </div>
        )}
      </SectionCard>

      <SectionCard
        title="Profile tips"
        description="Suggestions only. Plutomis never edits your LinkedIn."
        actions={li && canWrite ? <div className="flex flex-wrap items-center gap-2"><AiCost /><Button size="sm" onClick={() => write.mutate()} disabled={write.isPending} className="gap-1.5 max-sm:h-11"><SparklesIcon className="size-4" aria-hidden /> {write.isPending ? "Writing..." : latest ? "Suggest again" : "Suggest a stronger headline and About"}</Button></div> : undefined}
      >
        <CareerNotice error={write.error ?? tips.error} onDismiss={() => write.reset()} className="mb-3" />
        {!li ? (
          <p className="text-sm text-muted-foreground">Read your LinkedIn profile first. The tips are about your real profile.</p>
        ) : (
          <div className="space-y-5">
            {checks.length > 0 ? (
              <ul className="space-y-2" aria-label="Quick checks">
                {checks.map((c, i) => <li key={i} className="flex gap-2 text-sm"><AlertCircleIcon className="mt-0.5 size-4 shrink-0 text-warning-fg" aria-hidden /> <span className="break-words">{c}</span></li>)}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">The quick checks found nothing to fix.</p>
            )}
            {latest && (
              <div className="space-y-4 border-t pt-4">
                <div className="space-y-2">
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Headline options</p>
                  <ul className="space-y-2">{latest.body.headlines.map((h, i) => <li key={i} className="flex items-start gap-2 rounded-lg border p-3"><p className="min-w-0 flex-1 break-words text-sm">{noDashes(h)}</p><CopyButton text={h} what="Headline" size="icon" /></li>)}</ul>
                </div>
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2"><p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">About</p><CopyButton text={latest.body.about} what="About" label="Copy About" /></div>
                  <p className="whitespace-pre-wrap break-words rounded-lg bg-muted/40 p-3 text-sm">{noDashes(latest.body.about)}</p>
                </div>
                {latest.body.skills_to_add.length > 0 && (
                  <div className="space-y-2"><p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Skills to add</p><ul className="flex flex-wrap gap-1.5">{latest.body.skills_to_add.map((s) => <li key={s}><StatusBadge tone="info">{s}</StatusBadge></li>)}</ul></div>
                )}
                {latest.body.tips.length > 0 && (
                  <div className="space-y-2"><p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Also worth doing</p><ul className="list-disc space-y-1 pl-5 text-sm">{latest.body.tips.map((t, i) => <li key={i}>{noDashes(t)}</li>)}</ul></div>
                )}
                <p className="text-xs text-muted-foreground">Written {relativeDay(latest.created_at)}. Copy what you like and change it on LinkedIn yourself.</p>
              </div>
            )}
          </div>
        )}
      </SectionCard>
    </div>
  );
}
