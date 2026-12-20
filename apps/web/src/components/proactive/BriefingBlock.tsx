"use client";

/**
 * The briefing: "Today I would do these 5 things" and, for the week, "the three things to change". The items are chosen by fixed rules from the app's own
 * data, each with a link and the number behind it; Pluto only words the summary (or a plain template does, when the model is off or the day's budget
 * is used up). Used by the Today card and by Pluto panel. It sends nothing to anyone.
 */

import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowRight, CheckCircle2, Loader2, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { CountChip, EmptyState, SectionCard, toneSurface, type Tone } from "@/components/ds";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useBriefingQuery } from "@/hooks/useProactive";
import { proactiveApi, type Briefing, type BriefingKind } from "@/lib/api/proactive-api";
import { useCopilotOptional } from "@/components/copilot/CopilotProvider";
import { cn } from "@/lib/utils";

const SEV_TONE: Record<string, Tone> = { danger: "danger", warning: "warning", info: "info" };
const KIND_TEXT: Record<BriefingKind, { tab: string; title: (n: number) => string; empty: string }> = {
  daily: { tab: "Today", title: (n) => (n === 0 ? "Nothing needs you today" : n === 1 ? "Today I would do this one thing" : `Today I would do these ${n} things`), empty: "Today's briefing" },
  weekly: { tab: "This week", title: (n) => (n === 0 ? "Nothing stands out this week" : n === 1 ? "This week I would change this one thing" : `This week I would change these ${n} things`), empty: "This week's briefing" },
};

function BriefingItems({ b, onNavigate }: { b: Briefing; onNavigate?: () => void }) {
  if (b.items.length === 0) {
    return (
      <div className="flex items-start gap-3 py-1">
        <CheckCircle2 aria-hidden className="mt-0.5 size-5 shrink-0 text-success" />
        <div>
          <p className="text-sm font-medium">{KIND_TEXT[b.kind].title(0)}</p>
          <p className="text-sm text-muted-foreground">{b.text}</p>
        </div>
      </div>
    );
  }
  return (
    <ol className="divide-y" aria-label={KIND_TEXT[b.kind].title(b.items.length)}>
      {b.items.map((it) => (
        <li key={it.key} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3 first:pt-0 last:pb-0">
          <span className={cn("flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold tabular-nums", toneSurface[SEV_TONE[it.severity] ?? "info"])}>{it.rank}</span>
          <div className="min-w-0 flex-[1_1_14rem]">
            <p className="text-sm font-medium">{it.title}</p>
            {it.detail && <p className="text-sm text-muted-foreground">{it.detail}</p>}
          </div>
          <span className="shrink-0 rounded-md bg-muted px-2 py-1 text-xs tabular-nums text-muted-foreground">
            {it.evidence.label}: <span className="font-semibold text-foreground">{it.evidence.value.toLocaleString("en-US")}</span>
          </span>
          <Button asChild size="sm" variant="outline">
            <Link to={it.href} onClick={onNavigate}>Open <ArrowRight aria-hidden /></Link>
          </Button>
        </li>
      ))}
    </ol>
  );
}

export function BriefingBlock({ onNavigate }: { variant?: "card" | "panel"; onNavigate?: () => void }) {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const [kind, setKind] = useState<BriefingKind>("daily");
  const q = useBriefingQuery(kind);
  const name = useCopilotOptional()?.name ?? "Pluto";
  const key = ["copilot", workspaceId, "briefing", kind] as const;
  const generate = useMutation({
    mutationFn: () => proactiveApi.generateBriefing(kind),
    onSuccess: (r) => qc.setQueryData(key, (old: any) => ({ ...(old ?? {}), briefing: r.briefing, can_have_briefing: true })),
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not make the briefing"),
  });
  const markRead = useMutation({ mutationFn: (id: string) => proactiveApi.readBriefing(id), onSuccess: (r) => qc.setQueryData(key, (old: any) => ({ ...(old ?? {}), briefing: r.briefing })) });
  const b = q.data?.briefing ?? null;
  const marked = useRef<string | null>(null);
  useEffect(() => {
    if (b && !b.read_at && marked.current !== b.id) {
      marked.current = b.id;
      markRead.mutate(b.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [b?.id, b?.read_at]);

  const switcher = (
    <div role="tablist" aria-label="Briefing period" className="inline-flex rounded-md border p-0.5 text-xs">
      {(["daily", "weekly"] as const).map((k) => (
        <button key={k} type="button" role="tab" aria-selected={kind === k} onClick={() => setKind(k)} className={cn("rounded px-2.5 py-1 font-medium transition-colors", kind === k ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground")}>
          {KIND_TEXT[k].tab}
        </button>
      ))}
    </div>
  );

  const body = q.isPending ? (
    <ul aria-busy="true" aria-label="The briefing is loading" className="divide-y">
      {[0, 1, 2].map((i) => (
        <li key={i} className="flex items-center gap-3 py-3"><Skeleton className="size-7 rounded-full" /><div className="flex-1 space-y-2"><Skeleton className="h-4 w-2/3" /><Skeleton className="h-3 w-1/2" /></div><Skeleton className="h-8 w-20" /></li>
      ))}
    </ul>
  ) : q.isError ? (
    <EmptyState variant="error" title="Could not load your briefing" description="This is not an empty briefing: the load itself failed." action={{ label: "Retry", onClick: () => q.refetch() }} className="border-0 p-4" />
  ) : q.data && !q.data.can_have_briefing ? (
    <p className="py-1 text-sm text-muted-foreground">Briefings are for people who can act on them. Your role can look at campaigns and people but has nothing to do here.</p>
  ) : !b ? (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0 flex-[1_1_16rem]">
        <p className="text-sm font-medium">{KIND_TEXT[kind].empty} is not made yet</p>
        <p className="text-sm text-muted-foreground">{q.data?.prefs.briefing_cadence === "off" ? "Briefings are off for you. You can make one now, or turn them on in Settings." : `${name} makes it at ${String(q.data?.prefs.briefing_hour ?? 8).padStart(2, "0")}:00 your time. You can make it now.`}</p>
      </div>
      <Button size="sm" onClick={() => generate.mutate()} disabled={generate.isPending}>{generate.isPending ? <Loader2 className="animate-spin" /> : <Sparkles />} Make it now</Button>
    </div>
  ) : (
    <div className="space-y-4">
      {b.items.length > 0 && b.text_source === "model" && b.text && <p className="text-sm text-muted-foreground" data-testid="briefing-summary">{b.text}</p>}
      <BriefingItems b={b} onNavigate={onNavigate} />
    </div>
  );

  const footer = (
    <span className="flex flex-wrap items-center justify-between gap-2">
      <span>Chosen by fixed rules from your own data. {b?.text_source === "model" ? `${name} worded the summary.` : "The summary is a plain template."}</span>
      <Link to="/settings?tab=copilot" onClick={onNavigate} className="font-medium text-primary hover:underline">Briefing settings</Link>
    </span>
  );

  return (
    <SectionCard
      title={<span className="inline-flex items-center gap-2">Briefing{b && b.items.length > 0 && <CountChip>{b.items.length}</CountChip>}</span>}
      description={b ? KIND_TEXT[kind].title(b.items.length) : undefined}
      actions={switcher}
      footer={b ? footer : undefined}
    >
      {body}
    </SectionCard>
  );
}
