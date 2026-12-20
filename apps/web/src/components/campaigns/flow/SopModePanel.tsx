"use client";

/**
 * "Pluto follow-ups" for one follow-up message (server: migration 103, services/follow-ups). Sits above the message editor in the
 * follow-up modal: the choice between writing the text yourself and letting the AI write it for every lead, what the AI reads, which SOP
 * documents it will use, the Goal (required), and a preview for one lead that sends nothing.
 *
 * The editor below it keeps its place: in this mode its text is the FALLBACK, sent as written when the AI cannot write a safe message.
 */
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, ExternalLink, FileText, Loader2, PenLine, Search, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { StatusBadge, Tag } from "@/components/ds/StatusBadge";
import { followUpsApi, type FollowUpChannel, type FollowUpPreview, type SampleLead, type SopDoc } from "@/lib/api/follow-ups-api";
import { InlineNotice } from "./FlowParts";
import { AI_GOAL_MAX, goalProblem } from "@/lib/follow-up-goal";

export type FollowUpMode = "template" | "ai_sop";
/** Small controls get a 44 px tap area on a phone without changing how they look. */
const TAP = "relative after:absolute after:-inset-3 after:content-['']";
export { AI_GOAL_MAX };

const SOURCE_LABEL: Record<string, string> = { lead: "Lead's profile", sender: "Your profile", business: "Business Profile", sop: "SOP" };

/** What the lead's About text and posts looked like for a written text (server: follow_up_ai_messages.extras_status). */
export const EXTRAS_NOTE: Record<string, string> = {
  ok: "Their About text and recent posts were read from LinkedIn.",
  cached: "Their About text and recent posts were read from LinkedIn earlier.",
  none: "They have no public About text or posts of their own to use.",
  rate_limited: "LinkedIn asked us to slow down, so this was written without their About text and posts.",
  budget: "Today's profile reads for this LinkedIn account are used up, so this was written without their About text and posts.",
  throttled: "LinkedIn withheld parts of their profile, so this was written without their About text and posts.",
  error: "Their About text and posts could not be read, so this was written without them.",
  no_account: "There is no LinkedIn account to read their About text and posts with, so this was written without them.",
};

function ModeCard({ selected, onSelect, icon, title, children }: { selected: boolean; onSelect: () => void; icon: React.ReactNode; title: string; children: React.ReactNode }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={cn(
        "flex min-h-11 flex-1 items-start gap-3 rounded-lg border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        selected ? "border-primary bg-primary/5" : "bg-background hover:bg-muted/50",
      )}
    >
      <span className={cn("mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg", selected ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground")}>{icon}</span>
      <span className="min-w-0">
        <span className="block text-sm font-medium leading-5">{title}</span>
        <span className="mt-0.5 block text-xs leading-4 text-muted-foreground">{children}</span>
      </span>
    </button>
  );
}

export function SopModePanel({
  mode,
  onMode,
  goal,
  onGoal,
  docIds,
  onDocIds,
  review = false,
  onReview,
  channel = "linkedin",
  campaignId,
  stepIndex,
  fallbackText,
  fallbackSubject,
  showGoalError = false,
}: {
  mode: FollowUpMode;
  onMode: (mode: FollowUpMode) => void;
  goal: string;
  onGoal: (goal: string) => void;
  /** undefined = every document marked for follow-ups */
  docIds: string[] | undefined;
  onDocIds: (ids: string[] | undefined) => void;
  /** "Review each message before it is sent". */
  review?: boolean;
  onReview?: (review: boolean) => void;
  channel?: FollowUpChannel;
  campaignId?: string;
  stepIndex: number;
  fallbackText: string;
  /** Email: the subject of the person's own email, the fallback subject. */
  fallbackSubject?: string;
  /** Show the goal error straight away (a step that was saved without a goal); otherwise it shows once the person leaves the empty field. */
  showGoalError?: boolean;
}) {
  const ai = mode === "ai_sop";
  const [goalTouched, setGoalTouched] = useState(false);
  const goalError = goalProblem({ mode, ai_goal: goal });
  const showError = !!goalError && (goalTouched || showGoalError);
  const email = channel === "email";
  const noun = email ? "email" : "message";
  const [docs, setDocs] = useState<SopDoc[] | null>(null);
  const [docsError, setDocsError] = useState(false);

  useEffect(() => setGoalTouched(false), [stepIndex]);

  useEffect(() => {
    if (!ai) return;
    const ctl = new AbortController();
    setDocsError(false);
    followUpsApi
      .sopDocs(ctl.signal)
      .then(setDocs)
      .catch((e) => {
        if (e?.name !== "AbortError") setDocsError(true);
      });
    return () => ctl.abort();
  }, [ai]);

  return (
    <section aria-label="How this message is written" className="flex flex-col gap-4">
      <div role="radiogroup" aria-label="How this message is written" className="flex flex-col gap-2 sm:flex-row">
        <ModeCard selected={!ai} onSelect={() => onMode("template")} icon={<PenLine className="size-4" aria-hidden />} title="Write it myself">
          {email ? "Every lead gets the subject and text below, with their name and company filled in." : "Every lead gets the text below, with their name and company filled in."}
        </ModeCard>
        <ModeCard selected={ai} onSelect={() => onMode("ai_sop")} icon={<Sparkles className="size-4" aria-hidden />} title="Pluto follow-ups">
          {email ? "A different email for each lead, written by following your SOP." : "A different message for each lead, written by following your SOP."}
        </ModeCard>
      </div>

      {ai && (
        <>
          <InlineNotice tone="info">
            <p className="font-medium">What the AI reads</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs">
              <li>Your SOP documents marked for Follow-ups (tone, structure, offer, what to avoid).</li>
              <li>Your profile and your Business Profile.</li>
              <li>The lead&apos;s LinkedIn profile, including their About text and recent posts, and the messages they already got from you.</li>
            </ul>
            <p className="mt-1.5 text-xs">
              It only uses facts it finds there. Every {noun} is checked before it is sent. If a check fails, or anything is missing, the fallback text below is sent instead. If the AI cannot be reached, it tries again on the next cycles (up to 3 times) before using the fallback.
            </p>
          </InlineNotice>

          <SopDocs docs={docs} error={docsError} docIds={docIds} onDocIds={onDocIds} />

          <div className="grid gap-1.5">
            <Label htmlFor={`ai-goal-${stepIndex}`} className="text-xs font-medium text-muted-foreground">
              Goal <span aria-hidden className="text-danger-fg">*</span>
              <span className="sr-only"> (required)</span>
            </Label>
            <Input
              id={`ai-goal-${stepIndex}`}
              value={goal}
              required
              aria-required="true"
              aria-invalid={showError || undefined}
              aria-describedby={showError ? `ai-goal-error-${stepIndex} ai-goal-help-${stepIndex}` : `ai-goal-help-${stepIndex}`}
              maxLength={AI_GOAL_MAX}
              onChange={(e) => onGoal(e.target.value)}
              onBlur={() => setGoalTouched(true)}
              placeholder="For example: ask if they saw my last note, and offer a short call"
              className={cn("h-11 sm:h-9", showError && "border-danger focus-visible:ring-danger/40")}
            />
            {showError && (
              <p id={`ai-goal-error-${stepIndex}`} role="alert" className="text-xs font-medium text-danger-fg">
                {goalError}
              </p>
            )}
            <p id={`ai-goal-help-${stepIndex}`} className="text-xs text-muted-foreground">
              What this {noun} should achieve. Every {noun} written by AI needs one. {goal.length}/{AI_GOAL_MAX}
            </p>
          </div>

          {onReview && (
            <div className="flex items-start gap-3 rounded-lg border bg-background p-3" data-testid="sop-review">
              <Switch id={`ai-review-${stepIndex}`} checked={review} onCheckedChange={onReview} className={cn("mt-0.5", TAP)} />
              <div className="min-w-0">
                <Label htmlFor={`ai-review-${stepIndex}`} className="text-sm font-medium">
                  Review each {noun} before it is sent
                </Label>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {review
                    ? `On: each AI ${noun} waits in Follow-ups to review on the campaign page. Nothing is sent until you approve it. If nobody reviews it within 3 days it is skipped and marked, never sent.`
                    : `Off: AI ${noun}s are sent automatically, like your own text.`}
                </p>
              </div>
            </div>
          )}

          <PreviewBox campaignId={campaignId} stepIndex={stepIndex} fallbackText={fallbackText} fallbackSubject={fallbackSubject} goal={goal} docIds={docIds} channel={channel} />

          <p className="text-xs text-muted-foreground" data-testid="sop-fallback-note">
            Required: the fallback {email ? "subject and message" : "message"} below {email ? "are" : "is"} sent, with the lead&apos;s name and company filled in, whenever the AI cannot write a safe {noun} for a lead.
          </p>
        </>
      )}
    </section>
  );
}

function SopDocs({ docs, error, docIds, onDocIds }: { docs: SopDoc[] | null; error: boolean; docIds: string[] | undefined; onDocIds: (ids: string[] | undefined) => void }) {
  if (error) {
    return (
      <InlineNotice tone="warning" role="alert">
        Could not load your SOP documents. The AI still uses them when it writes; try opening this again to see which ones.
      </InlineNotice>
    );
  }
  if (docs === null) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
        <Loader2 className="size-4 animate-spin" aria-hidden /> Loading your SOP documents
      </p>
    );
  }
  if (docs.length === 0) {
    return (
      <InlineNotice tone="warning" role="alert">
        <p className="font-medium">No document is marked for Follow-ups</p>
        <p className="mt-0.5 text-xs">
          The AI has no SOP to follow, so every lead would get your fallback text. Open your SOP in Docs, then in its AI use settings mark it for Follow-ups.
        </p>
        <Link to="/docs" target="_blank" rel="noreferrer" className="mt-1.5 inline-flex min-h-8 items-center gap-1 text-xs font-medium underline underline-offset-2">
          Open Docs <ExternalLink className="size-3" aria-hidden />
        </Link>
      </InlineNotice>
    );
  }
  const all = docIds === undefined;
  const chosen = new Set(docIds ?? []);
  return (
    <div className="rounded-lg border bg-background p-3" data-testid="sop-docs">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium">SOP documents it will use</p>
        <Link to="/docs" target="_blank" rel="noreferrer" className="inline-flex min-h-8 items-center gap-1 text-xs font-medium text-primary underline underline-offset-2">
          Docs <ExternalLink className="size-3" aria-hidden />
        </Link>
      </div>
      <div className="mt-2 flex items-center gap-2">
        <Checkbox id="sop-all" className={TAP} checked={all} onCheckedChange={(v) => onDocIds(v ? undefined : docs.map((d) => d.id))} />
        <Label htmlFor="sop-all" className="text-sm font-normal">
          Every document marked for Follow-ups ({docs.length})
        </Label>
      </div>
      <ul className="mt-2 space-y-1">
        {docs.map((d) => (
          <li key={d.id} className="flex min-h-9 items-center gap-2">
            {!all && (
              <Checkbox
                id={`sop-doc-${d.id}`}
                className={TAP}
                aria-label={`Use ${d.title}`}
                checked={chosen.has(d.id)}
                onCheckedChange={(v) => {
                  const next = new Set(chosen);
                  if (v) next.add(d.id);
                  else next.delete(d.id);
                  onDocIds(next.size === 0 ? undefined : docs.map((x) => x.id).filter((x) => next.has(x)));
                }}
              />
            )}
            <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <Link to={`/docs/${encodeURIComponent(d.id)}`} target="_blank" rel="noreferrer" className="min-w-0 truncate text-sm underline-offset-2 hover:underline">
              {d.title}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

function PreviewBox({
  campaignId,
  stepIndex,
  fallbackText,
  fallbackSubject,
  goal,
  docIds,
  channel,
}: {
  campaignId?: string;
  stepIndex: number;
  fallbackText: string;
  fallbackSubject?: string;
  goal: string;
  docIds: string[] | undefined;
  channel: FollowUpChannel;
}) {
  const [q, setQ] = useState("");
  const [leads, setLeads] = useState<SampleLead[] | null>(null);
  const [leadsError, setLeadsError] = useState(false);
  const [leadId, setLeadId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<FollowUpPreview | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!campaignId) return;
    const ctl = new AbortController();
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(
      () => {
        setLeadsError(false);
        followUpsApi
          .sampleLeads(campaignId, q.trim(), ctl.signal)
          .then(setLeads)
          .catch((e) => {
            if (e?.name !== "AbortError") setLeadsError(true);
          });
      },
      q ? 300 : 0,
    );
    return () => {
      ctl.abort();
      if (timer.current) clearTimeout(timer.current);
    };
  }, [campaignId, q]);

  const run = async () => {
    if (!campaignId || !leadId) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(
        await followUpsApi.preview({
          campaign_id: campaignId,
          lead_id: leadId,
          step_index: stepIndex,
          ...(channel === "email" ? { channel } : {}),
          step: { message: fallbackText, ...(channel === "email" ? { subject: fallbackSubject ?? "" } : {}), ...(goal.trim() ? { ai_goal: goal.trim() } : {}), ...(docIds ? { sop_doc_ids: docIds } : {}) },
        }),
      );
    } catch (e: any) {
      setError(e?.code === "ai_credits_exhausted" ? "Your AI credits are used up, so no preview can be written. An owner or admin can add credits in Settings, Usage and credits." : e?.status === 429 ? "That was a lot of previews. Wait a minute and try again." : e?.status === 403 ? "Your role can view this campaign but not run a preview." : "Could not write a preview. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-lg border bg-background p-3" data-testid="sop-preview">
      <p className="text-sm font-medium">Preview for a lead</p>
      <p className="text-xs text-muted-foreground">See what the AI would write for one lead of this campaign. Nothing is sent and nothing is saved.</p>
      {!campaignId ? (
        <p className="mt-2 text-xs text-muted-foreground">Save the campaign first, then you can preview with its leads.</p>
      ) : (
        <>
          <div className="relative mt-2">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search leads by name" aria-label="Search leads by name" className="h-11 pl-9 sm:h-9" />
          </div>
          {leadsError ? (
            <p className="mt-2 text-xs text-danger-fg" role="alert">
              Could not load leads.
            </p>
          ) : leads === null ? (
            <p className="mt-2 flex items-center gap-2 text-xs text-muted-foreground" role="status">
              <Loader2 className="size-3.5 animate-spin" aria-hidden /> Loading leads
            </p>
          ) : leads.length === 0 ? (
            <p className="mt-2 text-xs text-muted-foreground">{q ? "No lead matches that name." : "This campaign has no leads yet. Import leads to preview with one."}</p>
          ) : (
            <ul role="listbox" aria-label="Leads to preview with" className="mt-2 max-h-44 space-y-1 overflow-y-auto overscroll-contain">
              {leads.map((l) => (
                <li key={l.id} role="option" aria-selected={leadId === l.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setLeadId(l.id);
                      setResult(null);
                      setError(null);
                    }}
                    className={cn("flex min-h-11 w-full flex-col items-start rounded-md border px-3 py-1.5 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-9", leadId === l.id ? "border-primary bg-primary/5" : "hover:bg-muted/50")}
                  >
                    <span className="font-medium leading-5">{l.name}</span>
                    {(l.headline || l.company) && <span className="line-clamp-1 text-xs text-muted-foreground">{[l.headline, l.company].filter(Boolean).join(" at ").slice(0, 120)}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Button type="button" variant="outline" className="h-11 sm:h-9" disabled={!leadId || busy || !fallbackText.trim()} onClick={run}>
              {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Sparkles className="size-4" aria-hidden />} Preview for a lead
            </Button>
            {!fallbackText.trim() && <span className="text-xs text-muted-foreground">Write the fallback text first.</span>}
          </div>
          {error && (
            <InlineNotice tone="danger" role="alert" className="mt-3">
              {error}
            </InlineNotice>
          )}
          {result && <PreviewResult r={result} />}
        </>
      )}
    </div>
  );
}

function PreviewResult({ r }: { r: FollowUpPreview }) {
  const ai = r.source === "ai";
  return (
    <div className="mt-3 rounded-lg border bg-muted/30 p-3" data-testid="sop-preview-result" aria-live="polite">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-xs font-medium text-muted-foreground">For {r.lead.name}</p>
        {ai ? <StatusBadge tone="success">Written by AI</StatusBadge> : <StatusBadge tone="warning">Fallback text used</StatusBadge>}
      </div>
      {r.subject && (
        <p className="mt-2 break-words text-sm font-medium leading-6">
          <span className="font-normal text-muted-foreground">Subject: </span>
          {r.subject}
        </p>
      )}
      <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6">{r.text}</p>
      {!ai && r.would_retry && (
        <p className="mt-2 flex items-start gap-1.5 text-xs text-warning-fg">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>The AI could not be reached. A real send would try again on the next cycles (up to 3 times) before using your fallback text, which is shown here.</span>
        </p>
      )}
      {!ai && !r.would_retry && (
        <p className="mt-2 flex items-start gap-1.5 text-xs text-warning-fg">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>{r.detail || "The AI could not write a safe message for this lead, so your fallback text would be sent."}</span>
        </p>
      )}
      {ai && r.facts.length > 0 && (
        <div className="mt-3">
          <p className="text-xs font-medium text-muted-foreground">Facts it used</p>
          <ul className="mt-1 space-y-1">
            {r.facts.map((f, i) => (
              <li key={i} className="flex flex-wrap items-baseline gap-1.5 text-xs">
                <Tag>{SOURCE_LABEL[f.source] ?? f.source}</Tag>
                <span className="min-w-0 break-words">&ldquo;{f.quote}&rdquo;</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {r.extras && EXTRAS_NOTE[r.extras] && <p className="mt-3 text-xs text-muted-foreground">{EXTRAS_NOTE[r.extras]}</p>}
      {r.docs.length > 0 && (
        <p className="mt-3 text-xs text-muted-foreground">
          SOP read: {r.docs.map((d) => d.title).join(", ")}
          {r.sender_name ? `. Written as ${r.sender_name}.` : "."}
        </p>
      )}
      <p className="mt-2 text-xs text-muted-foreground">Nothing was sent. Each lead gets their own message, and what is sent is saved with the facts it used.</p>
    </div>
  );
}
