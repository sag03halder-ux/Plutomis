"use client";

/**
 * The page a client opens from a shortlist link: /shortlist/<token>. No login, no app shell, no cookies. It shows only what the agency chose to share
 * per candidate, and takes the client's answer on each one (interested, not interested, a question, with a comment) and, when names are hidden, a request
 * to see a name. Unknown, expired and revoked links show the same "This link is no longer active".
 */
import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, CircleHelp, EyeOff, Link2Off, Loader2, MapPin, ThumbsDown, ThumbsUp, WifiOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { getPublicShortlist, sendPublicFeedback, PublicShortlistError, type Feedback, type PublicCandidate, type PublicShortlist as Data } from "@/lib/api/recruit-agency-api";
import { cn } from "@/lib/utils";

const WORKPLACE: Record<string, string> = { on_site: "On site", hybrid: "Hybrid", remote: "Remote" };
const CHOICES: Array<{ value: Feedback; label: string; icon: typeof ThumbsUp }> = [
  { value: "interested", label: "Interested", icon: ThumbsUp },
  { value: "not_interested", label: "Not interested", icon: ThumbsDown },
  { value: "question", label: "I have a question", icon: CircleHelp },
];

function Frame({ title, children, wide }: { title: string; children: React.ReactNode; wide?: boolean }) {
  useEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex,nofollow";
    const ref = document.createElement("meta");
    ref.name = "referrer";
    ref.content = "no-referrer";
    document.head.append(meta, ref);
    const before = document.title;
    document.title = title;
    return () => { meta.remove(); ref.remove(); document.title = before; };
  }, [title]);
  return (
    <div className="min-h-svh bg-muted/50 px-4 py-8 text-foreground dark:bg-background sm:py-12" data-testid="public-shortlist">
      <main className={cn("mx-auto w-full", wide ? "max-w-3xl" : "max-w-md")}>{children}</main>
    </div>
  );
}

function Centered({ icon: Icon, title, children }: { icon: typeof WifiOff; title: string; children: React.ReactNode }) {
  return (
    <div className="mt-[10vh] rounded-xl border bg-card p-6 text-center shadow-sm">
      <Icon className="mx-auto size-8 text-muted-foreground" aria-hidden />
      <h1 className="mt-3 text-lg font-semibold">{title}</h1>
      <div className="mt-1 text-sm text-muted-foreground">{children}</div>
    </div>
  );
}

function CandidateCard({ c, token, hideNames }: { c: PublicCandidate; token: string; hideNames: boolean }) {
  const qc = useQueryClient();
  const [verdict, setVerdict] = useState<Feedback | null>(c.feedback);
  const [comment, setComment] = useState(c.feedback_comment ?? "");
  const [sent, setSent] = useState(false);
  const send = useMutation({
    mutationFn: (body: { verdict?: Feedback | null; comment?: string | null; ask_name?: true }) => sendPublicFeedback(token, { item_id: c.item_id, ...body }),
    onSuccess: (next) => {
      qc.setQueryData<Data>(["public-shortlist", token], (d) => (d ? { ...d, candidates: d.candidates.map((x) => (x.item_id === next.item_id ? next : x)) } : d));
      setSent(true);
    },
  });
  const dirty = verdict !== c.feedback || (comment.trim() || null) !== (c.feedback_comment ?? null);
  const title = c.name ?? c.label;
  const facts = [c.current_role && c.current_role !== c.headline ? c.current_role : null, c.location, c.years != null ? `${c.years} years of experience` : null].filter(Boolean);
  return (
    <li className="rounded-xl border bg-card p-5 shadow-sm" data-testid="public-candidate">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 break-words text-base font-semibold">{title}{c.name_hidden && <EyeOff className="size-4 text-muted-foreground" aria-label="Name hidden" />}</h2>
          {c.headline && <p className="break-words text-sm text-muted-foreground">{c.headline}</p>}
        </div>
        {c.feedback && <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium">You said: {CHOICES.find((x) => x.value === c.feedback)?.label}</span>}
      </div>
      {facts.length > 0 && <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">{facts.map((f, i) => <span key={i}>{f}</span>)}</p>}
      {c.note && <p className="mt-3 whitespace-pre-wrap break-words rounded-lg bg-muted/60 p-3 text-sm">{c.note}</p>}
      {c.fit && (c.fit.summary || c.fit.matches.length > 0) && (
        <div className="mt-3 text-sm">
          {c.fit.summary && <p>{c.fit.summary}</p>}
          {c.fit.matches.length > 0 && <ul className="mt-1.5 flex flex-wrap gap-1.5" aria-label="Requirements they meet">{c.fit.matches.map((m) => <li key={m} className="inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs"><Check className="size-3 text-success" aria-hidden />{m}</li>)}</ul>}
        </div>
      )}
      {c.skills && c.skills.length > 0 && <ul className="mt-3 flex flex-wrap gap-1.5" aria-label="Skills">{c.skills.map((s) => <li key={s} className="rounded-md bg-muted px-2 py-0.5 text-xs">{s}</li>)}</ul>}
      {hideNames && c.name_hidden && (
        <p className="mt-3 text-sm">
          {c.name_requested ? <span className="text-muted-foreground">You asked for this name. The agency will share it with you.</span> : (
            <Button type="button" variant="link" className="h-auto p-0 max-sm:h-11" disabled={send.isPending} onClick={() => send.mutate({ ask_name: true })}>Ask for this candidate's name</Button>
          )}
        </p>
      )}
      <div className="mt-4 border-t pt-4">
        <p className="mb-2 text-sm font-medium" id={`fb-${c.item_id}`}>Your answer</p>
        <div role="radiogroup" aria-labelledby={`fb-${c.item_id}`} className="grid gap-2 sm:grid-cols-3">
          {CHOICES.map((x) => (
            <button
              key={x.value}
              type="button"
              role="radio"
              aria-checked={verdict === x.value}
              onClick={() => { setVerdict(x.value); setSent(false); }}
              className={cn("flex items-center justify-center gap-2 rounded-md border px-3 py-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:py-3", verdict === x.value ? "border-primary bg-primary/5 font-medium" : "hover:bg-muted")}
            >
              <x.icon className="size-4" aria-hidden /> {x.label}
            </button>
          ))}
        </div>
        <Textarea value={comment} onChange={(e) => { setComment(e.target.value); setSent(false); }} rows={2} maxLength={2000} placeholder={verdict === "question" ? "What would you like to know?" : "A comment for the agency (optional)"} aria-label={`Comment on ${title}`} className="mt-2" />
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <Button type="button" disabled={!dirty || (!verdict && !comment.trim()) || send.isPending} onClick={() => send.mutate({ ...(verdict ? { verdict } : {}), comment: comment.trim() || null })} className="max-sm:h-11">
            {send.isPending && <Loader2 className="animate-spin" aria-hidden />} Send answer
          </Button>
          {sent && !send.isPending && <span className="inline-flex items-center gap-1 text-sm text-success-fg" role="status"><Check className="size-4" aria-hidden /> Sent to the agency</span>}
          {send.isError && <span className="text-sm text-danger-fg" role="alert">{send.error instanceof PublicShortlistError && send.error.inactive ? "This link is no longer active." : "Could not send. Try again."}</span>}
        </div>
      </div>
    </li>
  );
}

export default function PublicShortlistPage() {
  const { token = "" } = useParams();
  const q = useQuery({ queryKey: ["public-shortlist", token], retry: false, staleTime: 60_000, refetchOnWindowFocus: false, queryFn: ({ signal }) => getPublicShortlist(token, signal) });

  if (q.isPending) {
    return (
      <Frame title="Shortlist" wide>
        <div className="space-y-4" aria-busy="true" aria-label="Loading the shortlist"><Skeleton className="h-7 w-2/3" /><Skeleton className="h-4 w-1/2" />{[0, 1].map((i) => <Skeleton key={i} className="h-48 w-full rounded-xl" />)}</div>
      </Frame>
    );
  }
  if (q.isError) {
    if (q.error instanceof PublicShortlistError && q.error.inactive) {
      return <Frame title="This link is no longer active"><Centered icon={Link2Off} title="This link is no longer active">It may have expired or been switched off. Ask the agency that sent it for a new link.</Centered></Frame>;
    }
    return (
      <Frame title="Shortlist">
        <Centered icon={WifiOff} title="Could not load the shortlist">
          <p>Check your connection and try again.</p>
          <Button type="button" variant="outline" className="mt-4" onClick={() => void q.refetch()}>Try again</Button>
        </Centered>
      </Frame>
    );
  }
  const d = q.data;
  const where = [d.job.location, d.job.workplace ? WORKPLACE[d.job.workplace] : null].filter(Boolean).join(", ");
  return (
    <Frame title={d.title} wide>
      <header className="mb-6">
        <p className="text-sm text-muted-foreground">{[d.agency ? `From ${d.agency}` : null, d.client ? `for ${d.client}` : null].filter(Boolean).join(" ")}</p>
        <h1 className="mt-1 break-words text-2xl font-semibold tracking-tight">{d.title}</h1>
        <p className="mt-1 flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground"><span className="font-medium text-foreground">{d.job.title}</span>{where && <span className="inline-flex items-center gap-1"><MapPin className="size-3.5" aria-hidden />{where}</span>}<span>{d.candidates.length === 1 ? "1 candidate" : `${d.candidates.length} candidates`}</span></p>
        {d.intro && <p className="mt-4 whitespace-pre-wrap break-words rounded-xl border bg-card p-4 text-sm">{d.intro}</p>}
      </header>
      {!d.candidates.length ? (
        <Centered icon={CircleHelp} title="No candidates on this shortlist yet">The agency has not added anyone yet. Check back later.</Centered>
      ) : (
        <ul className="space-y-4" aria-label="Candidates">{d.candidates.map((c) => <CandidateCard key={c.item_id} c={c} token={token} hideNames={d.hide_names} />)}</ul>
      )}
      <p className="mt-8 text-center text-xs text-muted-foreground">This is a private link for you. The agency sees when it was opened and your answers, nothing else about you.</p>
    </Frame>
  );
}
