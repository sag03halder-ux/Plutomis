"use client";

/**
 * "Fill from your SOPs": the review screen. The Brain reads your SOPs and proposes fields for the Business profile and suggestions for the bot, content
 * setup and booking. Each field shows what the profile says now, what is proposed, and the exact quote from your SOP it came from. You accept, edit then
 * accept, or dismiss each one. Nothing is applied until you do, and an applied field is written with a version note "from SOP: <title>".
 */
import { useState } from "react";
import { Link } from "react-router-dom";
import { formatDistanceToNow } from "date-fns";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangleIcon, ArrowLeftIcon, CheckIcon, ExternalLinkIcon, FileTextIcon, Loader2Icon, PencilIcon, SparklesIcon, XIcon } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { CountChip, EmptyState, SectionCard, StatusBadge, Tag } from "@/components/ds";
import { ApiError } from "@/lib/api/http";
import { decideFill, type FillRunResult, type Proposal, type ProposalEntry } from "@/lib/api/brain-check-api";
import { useBrainFill, useInvalidateBrain } from "@/hooks/useBrainCheck";
import { useAiTask } from "@/hooks/useAiTask";
import { TaskPanel, type TaskStep } from "@/components/ai-task/TaskPanel";
import { useBusinessProfile } from "@/hooks/useBusinessProfile";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { queryKeys } from "@/lib/query";
import { CreditsMeter } from "@/components/credits/CreditsMeter";
import { useEnforcedCredits } from "@/hooks/useAiCredits";
import { cn } from "@/lib/utils";
import { listText, plural } from "./format";

const TONES = ["professional", "casual", "authoritative", "friendly", "humorous", "bold"];
const SECTION_TITLE: Record<string, string> = { company: "Company", how_we_sell: "How we sell", segments: "Audience segments", keywords: "Keywords", voice: "Voice", red_lines: "Red lines" };
const AREA_TITLE: Record<string, string> = { knowledge: "Bot knowledge (added switched off)", safety: "Bot safety (saved to the bot draft)", content: "Content setup follows the profile", booking: "Booking" };

function Chips({ items, mark }: { items: string[]; mark?: Set<string> }) {
  if (items.length === 0) return <p className="text-sm text-muted-foreground">(empty)</p>;
  return (
    <ul className="flex flex-wrap gap-1.5">
      {items.map((i) => (
        <li key={i} className={cn("rounded-full border px-2 py-0.5 text-xs", mark && !mark.has(i.toLowerCase()) ? "border-primary/40 bg-primary/10 text-primary" : "bg-muted/50")}>{i}</li>
      ))}
    </ul>
  );
}

function Sources({ e }: { e: ProposalEntry }) {
  if (e.sources.length === 0) return <p className="text-xs text-muted-foreground">From your Business profile, not from a document.</p>;
  return (
    <div className="space-y-2">
      {e.sources.map((s) => (
        <figure key={`${s.doc_id}:${s.chunk_index}`} className="space-y-1">
          <blockquote className="border-l-2 border-primary/40 pl-3 text-sm leading-relaxed break-words">{s.quote}</blockquote>
          <figcaption>
            <Link to={`/docs/${s.doc_id}`} className="inline-flex items-center gap-1 text-xs text-primary hover:underline">
              <FileTextIcon className="size-3" /> {s.doc_title} (version {s.doc_version}, passage {s.chunk_index + 1}) <ExternalLinkIcon className="size-3" />
            </Link>
          </figcaption>
        </figure>
      ))}
    </div>
  );
}

export function EntryCard({ e, canDecide, busy, onAccept, onDismiss }: {
  e: ProposalEntry;
  canDecide: boolean;
  busy: boolean;
  onAccept: (a: { value?: unknown; edits?: Record<string, unknown> }) => void;
  onDismiss: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const isProfile = !!e.section;
  const [text, setText] = useState(Array.isArray(e.proposed) ? e.proposed.join("\n") : e.proposed);
  const [title, setTitle] = useState(String((e.payload as any)?.title ?? ""));
  const [quote, setQuote] = useState(false);
  const settled = e.decision.status === "applied" || e.decision.status === "dismissed";
  const infoOnly = !!(e.payload as any)?.info_only;
  const proposedList = Array.isArray(e.proposed) ? e.proposed : null;
  const currentList = Array.isArray(e.current) ? e.current : null;
  const have = new Set((currentList ?? []).map((x) => x.toLowerCase()));

  const accept = () => {
    if (isProfile) {
      if (!editing) return onAccept({});
      return onAccept({ value: e.value_kind === "list" ? text.split("\n").map((x) => x.trim()).filter(Boolean) : text });
    }
    const edits: Record<string, unknown> = {};
    if (editing) {
      if (title.trim() && title.trim() !== (e.payload as any)?.title) edits.title = title.trim();
      if (text.trim() && text !== e.proposed) edits.body = text.trim();
    }
    if (quote) edits.quote_allowed = true;
    onAccept({ edits: Object.keys(edits).length ? edits : undefined });
  };

  return (
    <article className={cn("space-y-3 rounded-lg border bg-card p-4", settled && "bg-muted/30")} aria-label={e.label}>
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="text-sm font-semibold">{e.label}</h4>
        {e.is_new && !settled && <Tag>New</Tag>}
        <Tag>{e.confidence} confidence</Tag>
        {e.decision.status === "applied" && <StatusBadge tone="success">{isProfile ? "Applied" : "Done"}{e.decision.edited ? ", edited" : ""}</StatusBadge>}
        {e.decision.status === "dismissed" && <StatusBadge tone="neutral">Dismissed</StatusBadge>}
        {e.decision.status === "failed" && <StatusBadge tone="danger">Failed, try again</StatusBadge>}
      </div>

      {!settled && (
        <>
          <div className="grid gap-4 md:grid-cols-2">
            <div className="min-w-0 space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground">{isProfile ? "Your profile now" : e.area === "safety" || e.area === "content" || e.area === "booking" ? "Now" : "Now"}</p>
              {currentList ? <Chips items={currentList} /> : <p className={cn("rounded bg-muted/50 px-2 py-1.5 text-sm break-words", !e.current && "text-muted-foreground")}>{listText(e.current) || (isProfile && e.section === "segments" && e.current === null ? "(new segment)" : "(empty)")}</p>}
            </div>
            <div className="min-w-0 space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground">Proposed</p>
              {editing ? (
                <div className="space-y-2">
                  {!isProfile && e.fix_kind === "knowledge_item_create" && <Input value={title} onChange={(x) => setTitle(x.target.value)} aria-label="Title" maxLength={300} />}
                  {e.value_kind === "enum" ? (
                    <Select value={text} onValueChange={setText}>
                      <SelectTrigger aria-label="Tone"><SelectValue /></SelectTrigger>
                      <SelectContent>{TONES.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}</SelectContent>
                    </Select>
                  ) : (
                    <Textarea value={text} onChange={(x) => setText(x.target.value)} rows={e.value_kind === "list" ? 5 : 4} aria-label={`Edit ${e.label}`} />
                  )}
                  {e.value_kind === "list" && <p className="text-xs text-muted-foreground">One item per line.</p>}
                </div>
              ) : proposedList ? (
                <Chips items={proposedList} mark={have} />
              ) : (
                <p className="rounded border border-primary/30 bg-primary/5 px-2 py-1.5 text-sm whitespace-pre-line break-words">{listText(e.proposed)}</p>
              )}
            </div>
          </div>
          <div className="space-y-1.5"><p className="text-xs font-medium text-muted-foreground">What your SOP says</p><Sources e={e} /></div>
          {e.fix_kind === "knowledge_item_create" && (e.payload as any)?.item_kind === "pricing_item" && (
            e.quote_eligible ? (
              <label className="flex items-start gap-2 text-sm"><Checkbox checked={quote} onCheckedChange={(v) => setQuote(v === true)} className="mt-0.5" /><span>Let the bot quote this price. <span className="text-muted-foreground">The SOP states it. Leave it off if you are not sure.</span></span></label>
            ) : (
              <p className="text-xs text-muted-foreground">The SOP does not clearly state a price for this, so the bot will not be able to quote it.</p>
            )
          )}
          {canDecide ? (
            <div className="flex flex-wrap items-center gap-2">
              {infoOnly ? (
                <Button size="sm" variant="outline" asChild><Link to={String((e.payload as any).href ?? "/calendar?tab=settings")}>Open calendar settings <ExternalLinkIcon /></Link></Button>
              ) : editing ? (
                <>
                  <Button size="sm" onClick={accept} disabled={busy}><CheckIcon /> Accept edited</Button>
                  <Button size="sm" variant="ghost" onClick={() => setEditing(false)} disabled={busy}>Cancel edit</Button>
                </>
              ) : (
                <>
                  <Button size="sm" onClick={accept} disabled={busy}><CheckIcon /> Accept</Button>
                  {e.value_kind !== undefined || e.fix_kind === "knowledge_item_create" ? <Button size="sm" variant="outline" onClick={() => setEditing(true)} disabled={busy}><PencilIcon /> Edit</Button> : null}
                </>
              )}
              <Button size="sm" variant="ghost" onClick={onDismiss} disabled={busy}><XIcon /> {infoOnly ? "Done, dismiss" : "Dismiss"}</Button>
            </div>
          ) : <p className="text-xs text-muted-foreground">Only admins and owners can accept or dismiss fields.</p>}
        </>
      )}
      {settled && e.sources[0] && <p className="truncate text-xs text-muted-foreground">From {e.sources[0].doc_title}: {e.sources[0].quote}</p>}
    </article>
  );
}

function Group({ title, entries, canDecide, busy, onAccept, onDismiss }: {
  title: string;
  entries: ProposalEntry[];
  canDecide: boolean;
  busy: boolean;
  onAccept: (e: ProposalEntry, a: { value?: unknown; edits?: Record<string, unknown> }) => void;
  onDismiss: (e: ProposalEntry) => void;
}) {
  return (
    <section className="space-y-3" aria-label={title}>
      <h4 className="flex items-center gap-2 text-sm font-semibold text-muted-foreground">{title} <CountChip>{entries.length}</CountChip></h4>
      {entries.map((e) => <EntryCard key={e.id} e={e} canDecide={canDecide} busy={busy} onAccept={(a) => onAccept(e, a)} onDismiss={() => onDismiss(e)} />)}
    </section>
  );
}

function split(p: Proposal | null | undefined, key: "section" | "area") {
  const by = new Map<string, ProposalEntry[]>();
  for (const e of p?.entries ?? []) {
    const k = String(e[key] ?? "other");
    by.set(k, [...(by.get(k) ?? []), e]);
  }
  return [...by.entries()];
}

const FILL_STEPS: TaskStep[] = [
  { id: "read", stage: "read", label: "Reading your SOPs" },
  { id: "ask", stage: "ask", label: "Finding what to fill in" },
  { id: "save", stage: "save", label: "Writing the proposals" },
];

/** What to tell the person about a finished read, from the stored result (so it is the same after a refresh). */
function fillNote(r: FillRunResult, credits = false): string | null {
  const dropped = r.dropped.reduce((n, d) => n + (d.reason === "quote not found in the SOP" ? d.count : 0), 0);
  return r.reused ? "Nothing changed in your SOPs or profile since the last read, so these are the same proposals."
    : r.model_state === "budget" ? (credits ? "The daily safety limit was reached part way: what could be read is shown." : "The model budget ran out part way: what could be read is shown.")
    : r.model_state === "unavailable" ? "The model could not be reached for part of this: what could be read is shown."
    : dropped > 0 ? `${plural(dropped, "suggestion was", "suggestions were")} left out because its quote was not found in your SOP.` : null;
}

export function FillReview({ onBack }: { onBack: () => void }) {
  const { workspaceId } = useWorkspace();
  const fill = useBrainFill();
  const profile = useBusinessProfile();
  const invalidate = useInvalidateBrain();
  const qc = useQueryClient();
  const credits = useEnforcedCredits(); // null unless AI credits are enforced
  const noCredits = !!credits && !credits.unlimited && credits.state === "exhausted";
  const [conflict, setConflict] = useState<string | null>(null);

  const refresh = () => {
    invalidate();
    void qc.invalidateQueries({ queryKey: queryKeys.businessProfile.all(workspaceId) });
    void qc.invalidateQueries({ queryKey: queryKeys.bot.all(workspaceId) });
  };
  // Reading the SOPs runs on the server and keeps its result, so a refresh shows it running or what it found (hooks/useAiTask).
  const task = useAiTask<FillRunResult>("brain.fill", { onFinished: () => { refresh(); setConflict(null); } });
  const read = { mutate: (force: boolean) => task.start(force ? { force: true } : undefined), isPending: task.isRunning || task.starting };
  const decide = useMutation({
    mutationFn: (a: { p: Proposal; entry: ProposalEntry; action: "accept" | "dismiss"; value?: unknown; edits?: Record<string, unknown> }) =>
      decideFill(a.p.id, [{ entry_id: a.entry.id, action: a.action, ...(a.value !== undefined ? { value: a.value } : {}), ...(a.edits ? { edits: a.edits } : {}) }], a.p.kind === "profile_fill" ? profile.data?.revision ?? 0 : undefined),
    onSuccess: (r, a) => {
      refresh();
      setConflict(null);
      if (a.action === "dismiss") toast.success("Dismissed. It will not come back unless your SOP changes.");
      else {
        const res = r.results[0];
        toast.success(res?.summary ?? "Applied", { description: res?.notes?.[0], duration: res?.undoable ? 8000 : 4000 });
      }
    },
    onError: (e: Error) => {
      if (e instanceof ApiError && e.status === 409) {
        setConflict(e.message);
        refresh();
      } else toast.error(e.message || "Could not apply that");
    },
  });

  const o = fill.data;
  const canDecide = !!o?.permissions.can_apply;
  const send = (p: Proposal | null | undefined) => (e: ProposalEntry, a: { value?: unknown; edits?: Record<string, unknown> }) => p && decide.mutate({ p, entry: e, action: "accept", ...a });
  const drop = (p: Proposal | null | undefined) => (e: ProposalEntry) => p && decide.mutate({ p, entry: e, action: "dismiss" });

  if (fill.isError && !o) {
    return (
      <div className="space-y-4">
        <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeftIcon /> Back to Brain check</Button>
        <EmptyState variant="error" title="Could not load the proposals" description="Your profile and settings are untouched." action={{ label: "Try again", onClick: () => void fill.refetch() }} />
      </div>
    );
  }
  if (!o) {
    return <div className="space-y-4" aria-busy="true"><Skeleton className="h-8 w-56" /><Skeleton className="h-24 w-full" /><Skeleton className="h-48 w-full" /></div>;
  }

  const pf = o.profile_fill;
  const ss = o.settings_sync;
  const sources = pf?.sources ?? ss?.sources ?? [];
  const open = (p: Proposal | null) => p && p.status === "proposed";
  const pendingTotal = (open(pf) ? pf!.counts.pending : 0) + (open(ss) ? ss!.counts.pending : 0);
  const running = read.isPending;

  return (
    <div className="space-y-5">
      <Button variant="ghost" size="sm" className="-ml-2" onClick={onBack}><ArrowLeftIcon /> Back to Brain check</Button>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2 className="flex items-center gap-2 text-2xl font-semibold tracking-tight"><SparklesIcon className="size-6 text-primary" aria-hidden /> Fill from your SOPs</h2>
          <p className="max-w-2xl text-sm text-muted-foreground">The Brain reads your SOPs and proposes what to put in your Business profile and settings. Every field shows the sentence of your SOP it came from. Nothing is applied until you accept it.</p>
        </div>
        <Button onClick={() => read.mutate(false)} disabled={!o.permissions.can_run || running || o.sop_count === 0 || o.budget.state === "exhausted" || noCredits} title={noCredits ? "Your AI credits are used up" : o.permissions.can_run ? undefined : "Viewers can read the proposals but not make new ones"}>
          {running ? <Loader2Icon className="animate-spin" /> : <SparklesIcon />} {running ? "Reading your SOPs" : pf ? "Read again" : "Read my SOPs"}
        </Button>
      </div>

      {o.sop_changed.changed && (
        <Alert>
          <SparklesIcon className="size-4" />
          <AlertTitle>Your SOP changed since the last fill</AlertTitle>
          <AlertDescription>{o.sop_changed.docs.map((d) => `${d.title} (${d.reason === "edited" ? "edited" : d.reason === "new" ? "new" : "removed"})`).join(", ")}. Press Read again to see only what is new.</AlertDescription>
        </Alert>
      )}
      {credits && <div><CreditsMeter variant="chip" /></div>}
      {noCredits && (
        <Alert variant="destructive" data-testid="fill-credits-exhausted">
          <AlertTriangleIcon className="size-4" />
          <AlertTitle>Your AI credits are used up</AlertTitle>
          <AlertDescription>Reading your SOPs is paused until your credits reset. The proposals below are still here to decide on. <Link to="/settings?tab=usage" className="font-medium underline underline-offset-2">{credits?.can_buy ? "Add credits" : "See usage"}</Link></AlertDescription>
        </Alert>
      )}
      {o.budget.state === "exhausted" && (
        <Alert className="border-warning/40">
          <AlertTriangleIcon className="size-4" />
          <AlertTitle>{credits ? "The daily safety limit for the Brain is reached" : "The model budget for today is used up"}</AlertTitle>
          <AlertDescription>Reading your SOPs again is paused until midnight UTC{credits ? ", even if you still have credits" : ""}. The proposals below are still here to decide on.</AlertDescription>
        </Alert>
      )}
      {task.task && (
        <TaskPanel
          task={task.task}
          steps={FILL_STEPS}
          runningTitle="Reading your SOPs"
          canRetry={o.permissions.can_run}
          onRetry={() => read.mutate(false)}
          onDismiss={task.dismiss}
          renderResult={(r) => <p className="text-sm" role="status">{fillNote(r, !!credits) ?? "Done. The proposals are below."}</p>}
        />
      )}
      {conflict && (
        <Alert variant="destructive" role="alert">
          <AlertTriangleIcon className="size-4" />
          <AlertTitle>Nothing was applied</AlertTitle>
          <AlertDescription>{conflict} The proposals were refreshed; read your SOPs again if a field looks out of date.</AlertDescription>
        </Alert>
      )}

      {o.sop_count === 0 ? (
        <EmptyState variant="first-use" icon={FileTextIcon} title="There is no SOP to read yet" description="Import or write your SOP in Docs and give it a role such as SOP, pricing or policy. Then come back and the Brain will propose your profile from it." action={{ label: "Open Docs", href: "/docs" }} />
      ) : !pf && !ss ? (
        <EmptyState variant="first-use" icon={SparklesIcon} title="Read your SOPs to get proposals" description={`The Brain will read ${plural(o.sop_count, "document", "documents")} (SOPs, policies, pricing, FAQs and anything you tagged for Pluto) and propose your profile. It takes about a minute and uses the model budget.`} action={o.permissions.can_run ? { label: "Read my SOPs", onClick: () => read.mutate(false) } : undefined} />
      ) : (
        <>
          <SectionCard title="What was read" description={pf ? `Last read ${pf.created_at ? formatDistanceToNow(new Date(pf.created_at), { addSuffix: true }) : "just now"}. ${pendingTotal > 0 ? `${plural(pendingTotal, "field is", "fields are")} waiting for you.` : "Nothing is waiting for you."}` : undefined}>
            <ul className="flex flex-wrap gap-2">
              {sources.map((s) => (
                <li key={s.doc_id}><Link to={`/docs/${s.doc_id}`} className="inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs hover:bg-muted/50"><FileTextIcon className="size-3" /> {s.title} <span className="text-muted-foreground">version {s.version}</span></Link></li>
              ))}
            </ul>
          </SectionCard>

          <section className="space-y-4" aria-label="Business profile proposals">
            <h3 className="text-base font-semibold">Business profile</h3>
            {pf && pf.entries.length > 0 ? split(pf, "section").map(([k, items]) => (
              <Group key={k} title={SECTION_TITLE[k] ?? k} entries={items} canDecide={canDecide && pf.status === "proposed"} busy={decide.isPending} onAccept={send(pf)} onDismiss={drop(pf)} />
            )) : <EmptyState variant="no-results" title="No new profile fields" description="Your profile already says what your SOPs say, or you decided on those fields before." />}
          </section>

          <section className="space-y-4" aria-label="Settings suggestions">
            <h3 className="text-base font-semibold">Settings suggestions</h3>
            {ss && ss.entries.length > 0 ? split(ss, "area").map(([k, items]) => (
              <Group key={k} title={AREA_TITLE[k] ?? k} entries={items} canDecide={canDecide && ss.status === "proposed"} busy={decide.isPending} onAccept={send(ss)} onDismiss={drop(ss)} />
            )) : <EmptyState variant="no-results" title="No settings suggestions" description="The bot, content setup and booking already match what your SOPs and profile say." />}
          </section>
        </>
      )}
    </div>
  );
}
