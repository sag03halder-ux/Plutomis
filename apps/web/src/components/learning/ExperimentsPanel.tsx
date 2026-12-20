"use client";

import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { AlertTriangleIcon, FlaskConicalIcon, PlusIcon } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ds";
import { adoptExperiment, dismissExperiment, setupExperiment, stopExperiment, type Arm, type Experiment, type Overview } from "@/lib/api/learning-api";
import { useInvalidateLearning, useLearningExperiments } from "@/hooks/useLearning";
import { ExperimentCard } from "./ExperimentCard";
import { AssignDialog, ExperimentDialog } from "./ExperimentDialog";

export function ExperimentsPanel({ overview }: { overview: Overview }) {
  const q = useLearningExperiments();
  const invalidate = useInvalidateLearning();
  const [creating, setCreating] = useState(false);
  const [assigning, setAssigning] = useState<{ exp: Experiment; arm: Arm } | null>(null);
  const can = overview.permissions;
  const done = (msg: string) => () => { invalidate(); toast.success(msg); };
  const fail = (e: Error) => { toast.error(e.message || "That did not work"); invalidate(); };
  const setup = useMutation({ mutationFn: (e: Experiment) => setupExperiment(e.id), onSuccess: done("Variant B is now a template. Next, choose a campaign for each text."), onError: fail });
  const stop = useMutation({ mutationFn: (e: Experiment) => stopExperiment(e.id), onSuccess: done("Stopped. No winner is named."), onError: fail });
  const dismiss = useMutation({ mutationFn: (e: Experiment) => dismissExperiment(e.id), onSuccess: done("Dismissed"), onError: fail });
  const adopt = useMutation({ mutationFn: (e: Experiment) => adoptExperiment(e.id), onSuccess: (r) => { invalidate(); toast.success(r.message); }, onError: fail });
  const busy = setup.isPending || stop.isPending || dismiss.isPending || adopt.isPending;
  const rows = q.data ?? [];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm text-muted-foreground">Compare two wordings of a message honestly. You give each wording its own campaign; the tracker counts what those campaigns record and says "not enough data yet" until each wording has at least {overview.settings.experiment_min_sample} attempts. It never sends or starts anything.</p>
        {can.can_dismiss && <Button onClick={() => setCreating(true)}><PlusIcon /> New experiment</Button>}
      </div>
      {q.isLoading ? (
        <div className="space-y-3" aria-busy="true" aria-label="Loading experiments"><Skeleton className="h-64 w-full" /></div>
      ) : q.isError ? (
        <Alert variant="destructive" role="alert">
          <AlertTriangleIcon className="size-4" />
          <AlertTitle>We could not load the experiments</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-3">Nothing was changed. <Button variant="outline" size="sm" onClick={() => q.refetch()}>Try again</Button></AlertDescription>
        </Alert>
      ) : rows.length === 0 ? (
        <EmptyState variant="first-use" icon={FlaskConicalIcon} title="No experiments yet" description="Pick a message template, write a second wording and see which gets more replies or acceptances. Pluto can suggest one too." action={can.can_dismiss ? { label: "New experiment", onClick: () => setCreating(true) } : undefined} />
      ) : (
        <ul className="space-y-3">
          {rows.map((e) => (
            <li key={e.id}>
              <ExperimentCard exp={e} canAdmin={can.can_accept} canPropose={can.can_dismiss} busy={busy} onSetup={(x) => setup.mutate(x)} onAssign={(x, a) => setAssigning({ exp: x, arm: a })} onStop={(x) => stop.mutate(x)} onDismiss={(x) => dismiss.mutate(x)} onAdopt={(x) => adopt.mutate(x)} />
            </li>
          ))}
        </ul>
      )}
      <ExperimentDialog open={creating} onClose={() => setCreating(false)} defaultMin={overview.settings.experiment_min_sample} />
      <AssignDialog target={assigning} onClose={() => setAssigning(null)} />
    </div>
  );
}
