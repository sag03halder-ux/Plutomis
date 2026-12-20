"use client";

/**
 * The setup score: what a workspace needs before outreach runs well, each step with a plain reason and what is true right now, the next best step first.
 * "Do it with Pluto" either starts a Pluto request (it makes drafts and plans, never runs anything) or opens the right screen when only a person can do
 * it (connecting accounts, inviting people). "Skip for now" hides a step for a week and never raises the score. On Today the card shows for workspaces under
 * the threshold and can be closed; in Pluto panel the full checklist is always there.
 */

import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowRight, Check, ChevronDown, CircleDashed, CircleDot, Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, SectionCard } from "@/components/ds";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useSetupQuery } from "@/hooks/useProactive";
import { proactiveApi, type SetupItem, type SetupView } from "@/lib/api/proactive-api";
import { useCopilotOptional } from "@/components/copilot/CopilotProvider";
import { cn } from "@/lib/utils";

function StateIcon({ state }: { state: SetupItem["state"] }) {
  if (state === "done") return <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-success-bg text-success-fg"><Check aria-hidden className="size-3" /><span className="sr-only">Done</span></span>;
  if (state === "partial") return <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-warning-bg text-warning-fg"><CircleDot aria-hidden className="size-3" /><span className="sr-only">Partly done</span></span>;
  return <span className="flex size-5 shrink-0 items-center justify-center rounded-full border text-muted-foreground"><CircleDashed aria-hidden className="size-3" /><span className="sr-only">Not done</span></span>;
}

function useSetupActions() {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const copilot = useCopilotOptional();
  const put = (s: SetupView) => qc.setQueryData(["copilot", workspaceId, "setup"], s);
  const skip = useMutation({
    mutationFn: ({ key, on }: { key: string; on: boolean }) => proactiveApi.skipSetup(key, on),
    onSuccess: (s, v) => {
      put(s);
      if (v.on) toast("Skipped for a week", { description: "It stays on the list and does not count as done.", action: { label: "Undo", onClick: () => skip.mutate({ key: v.key, on: false }) } });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "That did not work"),
  });
  const local = useMutation({ mutationFn: (on: boolean) => proactiveApi.chooseLocalCalendar(on), onSuccess: (s) => { put(s); toast.success("Local calendar mode recorded as your choice"); }, onError: (e) => toast.error(e instanceof Error ? e.message : "That did not work") });
  const close = useMutation({ mutationFn: (closed: boolean) => proactiveApi.closeSetupCard(closed), onSuccess: put });
  const doIt = (item: SetupItem, afterOpen?: () => void) => {
    const a = item.action;
    if (a.kind === "screen") { navigate(a.href); afterOpen?.(); return; }
    if (a.kind === "interview") { if (copilot) copilot.openPanel("interview"); else navigate(a.href); return; }
    if (copilot) { copilot.openPanel("chat"); void copilot.chat.send(a.prompt); } else navigate(a.href);
  };
  return { skip, local, close, doIt, copilot };
}

function ItemRow({ item, first, onDo, onSkip, onLocal, busy, copilotName, copilotOff }: {
  item: SetupItem; first: boolean; onDo: () => void; onSkip: () => void; onLocal?: () => void; busy: boolean; copilotName: string; copilotOff: boolean;
}) {
  const [open, setOpen] = useState(first);
  const actionable = item.state !== "done";
  const copilotAction = item.action.kind !== "screen";
  return (
    <li className="py-3 first:pt-0 last:pb-0">
      <div className="flex items-start gap-3">
        <StateIcon state={item.state} />
        <div className="min-w-0 flex-1">
          <button type="button" className="flex w-full items-start gap-2 text-left" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            <span className="min-w-0 flex-1">
              <span className={cn("block text-sm font-medium leading-snug", item.state === "done" && "text-muted-foreground")}>{item.label}</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">{item.detail}{item.skipped_until ? " Skipped for now." : ""}</span>
            </span>
            <span className="shrink-0 pt-0.5 text-xs tabular-nums text-muted-foreground">{item.state === "done" ? `+${item.weight}` : item.state === "partial" ? `${item.points} of ${item.weight}` : `0 of ${item.weight}`}</span>
            <ChevronDown aria-hidden className={cn("mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} />
          </button>
          {open && (
            <div className="mt-2 space-y-2.5">
              <p className="text-sm text-muted-foreground">{item.why}</p>
              {actionable && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="sm" onClick={onDo} disabled={busy || (copilotAction && copilotOff)} title={copilotAction && copilotOff ? `${copilotName} is switched off for this workspace` : undefined}>
                    {copilotAction ? <Sparkles /> : <ArrowRight />} {item.action.kind === "screen" ? item.action.label : `Do it with ${copilotName}`}
                  </Button>
                  {item.key === "calendar" && onLocal && <Button size="sm" variant="outline" onClick={onLocal} disabled={busy}>Use local mode on purpose</Button>}
                  {!item.skipped_until && <Button size="sm" variant="ghost" onClick={onSkip} disabled={busy}>Skip for now</Button>}
                  {item.human_only && <span className="text-xs text-muted-foreground">Only you can do this one.</span>}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </li>
  );
}

export function SetupScoreBlock({ variant, onNavigate }: { variant: "card" | "panel"; onNavigate?: () => void }) {
  const q = useSetupQuery();
  const [all, setAll] = useState(variant === "panel");
  const { skip, local, close, doIt, copilot } = useSetupActions();
  const copilotName = copilot?.name ?? "Pluto";
  const copilotOff = !!copilot?.disabled;
  const s = q.data;

  if (q.isPending) return <SectionCard title="Setup score"><div aria-busy="true" className="space-y-3"><Skeleton className="h-4 w-1/3" /><Skeleton className="h-2 w-full" /><Skeleton className="h-12 w-full" /></div></SectionCard>;
  if (q.isError || !s) return <SectionCard title="Setup score"><EmptyState variant="error" title="Could not load the setup score" description="This is not a score of zero: the load itself failed." action={{ label: "Retry", onClick: () => q.refetch() }} className="border-0 p-4" /></SectionCard>;
  if (variant === "card" && (!s.below_threshold || s.card_closed)) return null;

  const next = s.items.find((i) => i.key === s.next) ?? null;
  const rest = s.items.filter((i) => i.key !== s.next);
  const shown = all ? [...(next ? [next] : []), ...rest] : next ? [next] : [];
  const busy = skip.isPending || local.isPending;
  const wrap = (fn: () => void) => () => { fn(); onNavigate?.(); };

  return (
    <SectionCard
      title={`Setup score: ${s.score} of 100`}
      description={s.score >= s.threshold ? "Your workspace is set up. These are the finishing touches." : `${s.done} of ${s.items.length} steps done. Each step says what is true now, never more.`}
      actions={variant === "card" ? <Button size="icon" variant="ghost" className="size-7" aria-label="Hide the setup card" onClick={() => close.mutate(true)}><X /></Button> : undefined}
    >
      <div className="space-y-4">
        <Progress value={s.score} aria-label={`Setup score ${s.score} of 100`} className="h-2" />
        {shown.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing is left, or everything left is skipped for now.</p>
        ) : (
          <>
            {next && !all && <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Next best step</p>}
            <ul className="divide-y" aria-label="Setup steps">
              {shown.map((item) => (
                <ItemRow
                  key={item.key} item={item} first={item.key === s.next} busy={busy} copilotName={copilotName} copilotOff={copilotOff}
                  onDo={wrap(() => doIt(item))} onSkip={() => skip.mutate({ key: item.key, on: true })} onLocal={copilot?.settings?.can_edit ? () => local.mutate(true) : undefined}
                />
              ))}
            </ul>
          </>
        )}
        {variant === "card" && (
          <Button variant="link" size="sm" className="h-auto p-0" onClick={() => setAll((a) => !a)}>{all ? "Show only the next step" : `See all ${s.items.length} steps`}</Button>
        )}
      </div>
    </SectionCard>
  );
}
