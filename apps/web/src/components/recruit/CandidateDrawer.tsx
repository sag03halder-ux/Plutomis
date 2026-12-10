/**
 * One candidate, in a side panel: stage (and why, when rejected), the fit with its evidence, the AI line on request, an interview link, tags, notes,
 * the profile and the history. Refreshing the profile reads LinkedIn once (counted against the account's daily budget); the AI line uses AI credits.
 */
import { safeLinkedInUrl } from "@/lib/safe-link";
import { useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, CalendarPlus, Check, Copy, ExternalLink, Loader2, RefreshCw, Send, Sparkles, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { formatDay } from "@/components/crm/crm-format";
import { PersonAvatar, Tag } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useMeetingTypes } from "@/hooks/useBooking";
import { bookingApi } from "@/lib/api/booking-api";
import type { CandidateDetail, Job, Stage } from "@/lib/api/recruit-api";
import { REJECTION_LABEL, SOURCE_LABEL, STAGE_LABEL } from "@/lib/recruit";
import { ChipsInput, FitBadge, StageBadge } from "./RecruitBits";
import { MoveMenu } from "./CandidateBoard";
import { useCandidate, useCandidateActions, usePatchCandidate } from "./recruit-hooks";
import { CandidateAgency } from "./agency/CandidateAgency";
import { boardStages } from "@/lib/recruit";

function Section({ title, children, action }: { title: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="space-y-2 border-t px-6 py-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function Fit({ c, canWrite, jobId }: { c: CandidateDetail; canWrite: boolean; jobId: string }) {
  const { explain, refreshProfile } = useCandidateActions(jobId);
  const f = c.fit;
  return (
    <Section
      title="Fit for this job"
      action={<FitBadge fit={f} />}
    >
      {!f ? (
        <p className="text-sm text-muted-foreground">Not checked yet.</p>
      ) : (
        <div className="space-y-3">
          <p className="text-sm">{f.line}</p>
          {(f.met.length > 0 || f.missing.length > 0) && (
            <ul className="space-y-1 text-sm" aria-label="Must-haves">
              {f.met.map((m) => (
                <li key={m.requirement} className="flex items-start gap-2"><Check className="mt-0.5 size-4 shrink-0 text-success" aria-label="Met" /><span>{m.requirement} <span className="text-muted-foreground">(in {m.where})</span></span></li>
              ))}
              {f.missing.map((m) => (
                <li key={m} className="flex items-start gap-2"><X className="mt-0.5 size-4 shrink-0 text-danger" aria-label="Missing" /><span>{m} <span className="text-muted-foreground">(not found on the profile)</span></span></li>
              ))}
            </ul>
          )}
          {f.flags.length > 0 && (
            <ul className="space-y-1 text-sm" aria-label="Things to check">
              {f.flags.map((x) => <li key={x} className="flex items-start gap-2"><AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden /><span>{x}</span></li>)}
            </ul>
          )}
          <div className="rounded-lg bg-muted/50 p-3">
            {f.ai_line ? (
              <p className="flex items-start gap-2 text-sm"><Sparkles className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden /><span>{f.ai_line}</span></p>
            ) : (
              <p className="text-xs text-muted-foreground">The check above is by rules, from what is on the profile. Ask the AI for a one-line read of the whole profile (1 AI credit).</p>
            )}
            {canWrite && (
              <div className="mt-2 flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => explain.mutate(c.id)} disabled={explain.isPending} className="max-sm:h-11">
                  {explain.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Sparkles aria-hidden />} {f.ai_line ? "Ask again" : "Explain with AI"}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => refreshProfile.mutate(c.id)} disabled={refreshProfile.isPending} className="max-sm:h-11" title="Reads the full LinkedIn profile once. Counts against the account's daily budget.">
                  {refreshProfile.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <RefreshCw aria-hidden />} Refresh profile
                </Button>
              </div>
            )}
          </div>
        </div>
      )}
    </Section>
  );
}

function Interview({ c, job, canWrite }: { c: CandidateDetail; job: Job; canWrite: boolean }) {
  const types = useMeetingTypes();
  const [mt, setMt] = useState<string | null>(job.meeting_type_id);
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!canWrite) return null;
  const create = async () => {
    if (!mt || !c.lead_id) return;
    setBusy(true);
    try {
      const r = await bookingApi.createLink({ meeting_type_id: mt, lead_id: c.lead_id, expires_in_hours: 14 * 24 });
      setLink(`${window.location.origin}${r.link.path}`);
    } catch (e) {
      toast.error("Could not create the interview link", { description: e instanceof Error ? e.message : undefined });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section title="Interview">
      {link ? (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">Send this link to {c.name.split(" ")[0]}. It works once and expires in 14 days.</p>
          <div className="flex gap-2">
            <code className="min-w-0 flex-1 truncate rounded-md border bg-muted/50 px-2 py-1.5 text-xs">{link}</code>
            <Button size="sm" variant="outline" className="max-sm:h-11" onClick={() => { void navigator.clipboard?.writeText(link); toast.success("Link copied"); }}><Copy aria-hidden /> Copy</Button>
          </div>
        </div>
      ) : types.data && !types.data.length ? (
        <p className="text-sm text-muted-foreground">Create a meeting type in Calendar to send interview links.</p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Select value={mt ?? ""} onValueChange={setMt}>
            <SelectTrigger className="w-56 max-sm:h-11" aria-label="Meeting type"><SelectValue placeholder="Choose a meeting type" /></SelectTrigger>
            <SelectContent>{(types.data ?? []).map((m) => <SelectItem key={m.id} value={m.id}>{m.name} ({m.duration_min} min)</SelectItem>)}</SelectContent>
          </Select>
          <Button size="sm" onClick={create} disabled={!mt || !c.lead_id || busy} className="max-sm:h-11"><CalendarPlus aria-hidden /> Create interview link</Button>
        </div>
      )}
    </Section>
  );
}

function Notes({ c, canWrite, jobId }: { c: CandidateDetail; canWrite: boolean; jobId: string }) {
  const { note, dropNote } = useCandidateActions(jobId);
  const [text, setText] = useState("");
  return (
    <Section title="Notes">
      {canWrite && (
        <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); if (text.trim()) note.mutate({ id: c.id, body: text.trim() }, { onSuccess: () => setText("") }); }}>
          <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} maxLength={5000} placeholder="What you learned on the call, what to ask next" aria-label="New note" />
          <Button type="submit" size="sm" disabled={!text.trim() || note.isPending} className="max-sm:h-11">Add note</Button>
        </form>
      )}
      {c.notes.length === 0 ? <p className="text-sm text-muted-foreground">No notes yet.</p> : (
        <ul className="space-y-2">
          {c.notes.map((n) => (
            <li key={n.id} className="rounded-md border p-3 text-sm">
              <p className="whitespace-pre-wrap break-words">{n.body}</p>
              <div className="mt-1 flex items-center justify-between text-xs text-muted-foreground">
                <span>{formatDay(n.at)}</span>
                {canWrite && <Button size="sm" variant="ghost" className="h-7 px-2 max-sm:h-11" aria-label="Delete this note" onClick={() => dropNote.mutate({ id: c.id, noteId: n.id })}><Trash2 className="size-3.5" aria-hidden /></Button>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

/** `agency`: the workspace is in agency mode (agency stages, owner, client answers and placement). */
export function CandidateDrawer({ id, job, canWrite, onClose, onMove, agency = false }: { id: string | null; job: Job; canWrite: boolean; onClose: () => void; onMove: (c: { id: string; name: string; stage: Stage }, stage: Stage) => void; agency?: boolean }) {
  const q = useCandidate(id);
  const patch = usePatchCandidate(job.id);
  const c = q.data;
  return (
    <Sheet open={!!id} onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent className="flex w-full flex-col gap-0 overflow-y-auto p-0 sm:max-w-lg" data-testid="candidate-drawer">
        {q.isLoading ? (
          <div className="space-y-3 p-6" aria-busy="true" aria-label="Loading the candidate"><Skeleton className="h-6 w-1/2" /><Skeleton className="h-4 w-3/4" /><Skeleton className="h-24 w-full" /></div>
        ) : !c ? (
          <SheetHeader className="p-6"><SheetTitle>Candidate not found</SheetTitle><SheetDescription>They are no longer in this job's pipeline.</SheetDescription></SheetHeader>
        ) : (
          <>
            <SheetHeader className="space-y-3 p-6 pb-4">
              <div className="flex items-start gap-3">
                <PersonAvatar name={c.name} src={c.picture_url} className="size-12 shrink-0" />
                <div className="min-w-0">
                  <SheetTitle className="break-words text-left">{c.name}</SheetTitle>
                  <SheetDescription className="break-words text-left">{c.headline || "No headline"}</SheetDescription>
                  <p className="mt-1 text-xs text-muted-foreground">{[c.location, SOURCE_LABEL[c.source] ?? c.source, c.created_at ? `added ${formatDay(c.created_at)}` : null].filter(Boolean).join(" · ")}</p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <StageBadge stage={c.stage} auto={c.stage_auto} />
                {c.rejection_reason && <Tag>{REJECTION_LABEL[c.rejection_reason]}</Tag>}
                {c.open_to_work && <Tag>Open to work</Tag>}
                {canWrite && <MoveMenu c={c} onMove={(_, s) => onMove(c, s)} size="default" stages={boardStages(agency)} />}
                {safeLinkedInUrl(c.profile_url) && <Button asChild size="sm" variant="ghost" className="max-sm:h-11"><a href={safeLinkedInUrl(c.profile_url) ?? undefined} target="_blank" rel="noreferrer noopener"><ExternalLink aria-hidden /> LinkedIn profile</a></Button>}
              </div>
              {c.stage_auto && <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><Send className="size-3" aria-hidden /> Moved to {STAGE_LABEL[c.stage].toLowerCase()} by outreach. Move them yourself any time.</p>}
            </SheetHeader>
            <Fit c={c} canWrite={canWrite} jobId={job.id} />
            {agency && <CandidateAgency candidate={c} job={job} canWrite={canWrite} />}
            <Interview c={c} job={job} canWrite={canWrite} />
            <Section title="Tags">
              <ChipsInput label="Add a tag" value={c.tags} max={12} disabled={!canWrite || patch.isPending} placeholder="Add a tag" onChange={(tags) => patch.mutate({ id: c.id, body: { tags } })} />
            </Section>
            <Notes c={c} canWrite={canWrite} jobId={job.id} />
            {c.profile && (c.profile.skills.length > 0 || c.profile.positions.length > 0 || c.profile.summary) && (
              <Section title="Profile">
                {c.profile.summary && <p className="line-clamp-6 whitespace-pre-wrap text-sm text-muted-foreground">{c.profile.summary}</p>}
                {c.profile.skills.length > 0 && <div className="flex flex-wrap gap-1.5">{c.profile.skills.slice(0, 30).map((s) => <Tag key={s}>{s}</Tag>)}</div>}
                {c.profile.positions.length > 0 && (
                  <ul className="space-y-1 text-sm">{c.profile.positions.slice(0, 8).map((p, i) => <li key={i}><span className="font-medium">{p.title}</span>{p.company && <span className="text-muted-foreground"> at {p.company}</span>}{p.current && <span className="text-muted-foreground"> (now)</span>}</li>)}</ul>
                )}
              </Section>
            )}
            {c.other_jobs.length > 0 && (
              <Section title="Also in">
                <ul className="text-sm">{c.other_jobs.map((o) => <li key={o.job_id}><Link className="underline underline-offset-2" to={`/recruit/jobs/${o.job_id}`}>{o.title}</Link></li>)}</ul>
              </Section>
            )}
            <Section title="History">
              <ol className="space-y-1.5 text-sm">
                {c.history.map((h, i) => (
                  <li key={i} className="flex flex-wrap gap-x-2 text-muted-foreground">
                    <span className="text-foreground">{h.from ? `${STAGE_LABEL[h.from]} to ${STAGE_LABEL[h.to]}` : `Added as ${STAGE_LABEL[h.to].toLowerCase()}`}</span>
                    {h.rejection_reason && <span>({REJECTION_LABEL[h.rejection_reason]})</span>}
                    <span>{formatDay(h.at)}</span>
                  </li>
                ))}
              </ol>
            </Section>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
