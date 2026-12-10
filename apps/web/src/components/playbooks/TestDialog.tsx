"use client";

import { useState } from "react";
import { CheckCircle2Icon, CircleSlashIcon, FlaskConicalIcon, Loader2Icon } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge, Tag, type Tone } from "@/components/ds";
import { useDryRun, useTestTargets } from "@/hooks/usePlaybooks";
import type { DryRule } from "@/lib/api/playbooks-api";
import { STEP_INFO } from "./format";

const STATUS: Record<DryRule["status"], { tone: Tone; label: string }> = {
  would_propose: { tone: "success", label: "Would propose" },
  conditions_not_met: { tone: "neutral", label: "Conditions do not hold" },
  held_back: { tone: "warning", label: "Held back by a limit" },
  out_of_scope: { tone: "neutral", label: "Out of scope" },
  nothing_to_propose: { tone: "warning", label: "Nothing to propose" },
  not_applicable: { tone: "neutral", label: "Not about this record" },
  switched_off: { tone: "neutral", label: "Rule is off" },
};

/** "Test with a recent lead": what WOULD be proposed for a real lead, meeting or deal. It writes nothing: no proposal, draft, task or note exists afterwards. */
export function TestDialog({ playbookId, open, onOpenChange }: { playbookId: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const targets = useTestTargets(open);
  const run = useDryRun(playbookId);
  const [pick, setPick] = useState<string>("");
  const all = [...(targets.data?.leads ?? []), ...(targets.data?.bookings ?? []), ...(targets.data?.deals ?? [])];
  const chosen = all.find((t) => `${t.type}:${t.id}` === pick);
  const go = () => chosen && run.mutate({ type: chosen.type, id: chosen.id });
  const out = run.data;
  return (
    <Dialog open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) run.reset(); }}>
      <DialogContent className="max-h-[92vh] max-w-2xl overflow-y-auto" data-testid="test-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><FlaskConicalIcon className="size-4" /> Test with a recent lead</DialogTitle>
          <DialogDescription>Pick a real lead, meeting or deal and see what this playbook would propose. Nothing is created, drafted or sent.</DialogDescription>
        </DialogHeader>
        {targets.isPending ? <Skeleton className="h-10 w-full" /> : targets.isError ? (
          <Alert variant="destructive" role="alert"><AlertDescription>Recent records could not be loaded. <button className="underline" onClick={() => void targets.refetch()}>Try again</button></AlertDescription></Alert>
        ) : all.length === 0 ? (
          <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">There is nothing to test with yet. Once a lead replies, a meeting is booked or a deal exists, it shows here.</p>
        ) : (
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-0 flex-1 basis-60">
              <Select value={pick} onValueChange={setPick}>
                <SelectTrigger aria-label="Record to test with" data-testid="test-target"><SelectValue placeholder="Choose a recent lead, meeting or deal" /></SelectTrigger>
                <SelectContent>
                  {([["Leads that replied", targets.data!.leads], ["Meetings", targets.data!.bookings], ["Deals", targets.data!.deals]] as const).filter(([, l]) => l.length > 0).map(([label, list]) => (
                    <SelectGroup key={label}><SelectLabel>{label}</SelectLabel>{list.map((t) => <SelectItem key={`${t.type}:${t.id}`} value={`${t.type}:${t.id}`}>{t.label}</SelectItem>)}</SelectGroup>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Button onClick={go} disabled={!chosen || run.isPending} data-testid="run-test">{run.isPending ? <Loader2Icon className="animate-spin" /> : <FlaskConicalIcon />} Run test</Button>
          </div>
        )}
        {out && (
          <div className="space-y-3" data-testid="test-result">
            <p className="flex items-center gap-2 rounded-md bg-muted/40 px-3 py-2 text-sm"><CheckCircle2Icon aria-hidden className="size-4 text-success-fg" /> {out.note}</p>
            {out.kill_switch && <Alert><AlertDescription>Playbooks are paused for the workspace, so nothing would run right now.</AlertDescription></Alert>}
            {out.playbook.status !== "on" && <p className="text-xs text-muted-foreground">This playbook is {out.playbook.status === "draft" ? "a draft" : "off"}. This is what it would do once it is on.</p>}
            <ul className="space-y-3">
              {out.rules.map((r) => (
                <li key={r.rule_id} className="space-y-2 rounded-lg border p-3" data-status={r.status}>
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="text-sm font-semibold">{r.title}</h4>
                    <StatusBadge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</StatusBadge>
                    <span className="text-xs text-muted-foreground">{r.trigger_label}, {r.timing}</span>
                  </div>
                  {r.reason && <p className="flex items-start gap-1.5 text-sm text-muted-foreground"><CircleSlashIcon aria-hidden className="mt-1 size-3.5 shrink-0" /> {r.reason}</p>}
                  {r.actions.length > 0 && (
                    <ul className="space-y-2">
                      {r.actions.map((a, i) => {
                        const Icon = STEP_INFO[a.kind].icon;
                        return (
                          <li key={i} className="space-y-1 rounded-md bg-muted/30 px-3 py-2 text-sm">
                            <p className="flex flex-wrap items-center gap-2"><Icon aria-hidden className="size-3.5" /> <span className="font-medium">{a.title}</span> <Tag>{a.runs_alone ? "Would run by itself, with undo" : "Would wait for you"}</Tag></p>
                            {a.preview && <p className="line-clamp-4 whitespace-pre-wrap text-muted-foreground">{a.preview}</p>}
                            {a.flags.map((f, j) => <p key={j} className="text-xs text-warning-fg">{f.message}</p>)}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                  {r.dropped.length > 0 && <p className="text-xs text-muted-foreground">Left out: {r.dropped.map((d) => `${d.kind.replace(/_/g, " ")} (${d.reason.replace(/_/g, " ")})`).join(", ")}</p>}
                </li>
              ))}
            </ul>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
