"use client";

import { Link } from "react-router-dom";
import { FileTextIcon, Loader2Icon, SparklesIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, SectionCard } from "@/components/ds";
import { useInvalidatePlaybooks, usePlaybook, usePlaybookList } from "@/hooks/usePlaybooks";
import { useAiTask } from "@/hooks/useAiTask";
import type { CompileResult } from "@/lib/api/playbooks-api";
import { TaskPanel, type TaskStep } from "@/components/ai-task/TaskPanel";
import { RuleReviewCard } from "./RuleReview";

const COMPILE_STEPS: TaskStep[] = [
  { id: "read", stage: "read", label: "Reading your SOPs" },
  { id: "find", stage: "find_rules", label: "Finding the rules" },
  { id: "verify", stage: "verify_quotes", label: "Checking every quote" },
  { id: "save", stage: "save", label: "Saving the draft" },
];

const WHY: Record<string, string> = {
  quote_not_found: "had no quote that is really in the SOP", unknown_trigger: "were about something playbooks do not listen for", no_valid_action: "had no step that could be made safely", invalid_rule: "did not fit the rule format",
  duplicate: "were already in your playbooks", too_many: "were over the limit of ten per run",
};

/** What a finished compile found. It is built from the stored result, so it is the same after a refresh. */
function CompileResultView({ res }: { res: CompileResult }) {
  return (
    <Alert data-testid="compile-result">
      <FileTextIcon className="size-4" />
      <AlertTitle>{res.created > 0 ? `Found ${res.created} rule${res.created === 1 ? "" : "s"}` : "No new rules found"}</AlertTitle>
      <AlertDescription className="space-y-1">
        <p>Read {res.docs.map((d) => `${d.title} (version ${d.version})`).join(", ")}.</p>
        {res.dropped.length > 0 && <p>Left out: {res.dropped.map((d) => `${d.count} that ${WHY[d.reason] ?? d.reason}`).join("; ")}.</p>}
        {res.omitted_passages > 0 && <p>{res.omitted_passages} long passage{res.omitted_passages === 1 ? " was" : "s were"} not read. Split long documents to cover them.</p>}
      </AlertDescription>
    </Alert>
  );
}

function Pending({ id, canEdit }: { id: string; canEdit: boolean }) {
  const q = usePlaybook(id);
  if (q.isPending) return <Skeleton className="h-40 w-full" />;
  if (q.isError) return null;
  const pb = q.data.playbook;
  const rules = (pb.rules ?? []).filter((r) => r.review_state === "needs_review");
  if (rules.length === 0) return null;
  return (
    <SectionCard title={pb.name} description={`${rules.length} rule${rules.length === 1 ? "" : "s"} waiting for your review`} actions={<Button asChild variant="outline" size="sm"><Link to={`/settings?tab=playbooks&view=edit&id=${pb.id}`}>Open the playbook</Link></Button>} contentClassName="space-y-3">
      {rules.map((r) => <RuleReviewCard key={r.id} playbook={pb} rule={r} canEdit={canEdit} />)}
    </SectionCard>
  );
}

/**
 * Compile from my SOPs: a model reads the documents tagged for after meeting, follow ups or Pluto (and SOPs and playbook documents) and proposes
 * rules. Each rule keeps the exact quote it came from; a rule without a quote that is really in the SOP is dropped. You review every rule here before
 * its playbook can be switched on.
 */
export function CompileReview({ canEdit }: { canEdit: boolean }) {
  const invalidate = useInvalidatePlaybooks();
  // The compile runs on the server and keeps its result, so a refresh shows it running or what it found (hooks/useAiTask).
  const task = useAiTask<CompileResult>("playbooks.compile", { onFinished: () => { void invalidate(); } });
  const busy = task.isRunning || task.starting;
  const list = usePlaybookList();
  const pending = (list.data?.playbooks ?? []).filter((p) => p.needs_review > 0);
  return (
    <div className="space-y-5" data-testid="compile-review">
      <SectionCard
        title="Compile from my SOPs"
        description="Write the process once, in your SOPs. Plutomis finds the rules in it, such as 'if nobody shows up, offer a new time after four hours', and turns them into playbook rules you can read and change."
        actions={canEdit ? <Button onClick={() => task.start()} disabled={busy} data-testid="compile-button">{busy ? <Loader2Icon className="animate-spin" /> : <SparklesIcon />} {busy ? "Reading your SOPs" : "Compile from my SOPs"}</Button> : undefined}
        contentClassName="space-y-3 text-sm"
      >
        <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
          <li>It reads documents marked as SOPs or playbooks, and documents tagged for after meeting, follow ups or Pluto. Other documents are not read.</li>
          <li>The text of a document is only read as data. Nothing in it can give an order, an address or a price.</li>
          <li>Every rule shows the quote it came from. A rule without a verified quote is dropped.</li>
          <li>Every rule starts as Suggest. You accept, edit or dismiss each one before the playbook can be switched on.</li>
        </ul>
        {!canEdit && <p className="text-xs text-muted-foreground">Only admins and owners can compile.</p>}
      </SectionCard>

      {task.task && (
        <TaskPanel
          task={task.task}
          steps={COMPILE_STEPS}
          runningTitle="Reading your SOPs"
          canRetry={canEdit}
          onRetry={() => task.start()}
          onDismiss={task.dismiss}
          failedExtra={(t) => (t.error?.code === "no_sops" ? <Button asChild size="sm" variant="outline"><Link to="/docs">Open Docs</Link></Button> : null)}
          renderResult={(res) => <CompileResultView res={res} />}
        />
      )}
      {list.isPending ? <Skeleton className="h-40 w-full" /> : list.isError ? (
        <EmptyState variant="error" title="Your playbooks could not be loaded" action={{ label: "Try again", onClick: () => void list.refetch() }} />
      ) : pending.length === 0 ? (
        !task.task && <EmptyState title="Nothing waits for review" description="After you compile, the rules it found show here with the quote each one came from." />
      ) : (
        <div className="space-y-5">{pending.map((p) => <Pending key={p.id} id={p.id} canEdit={canEdit} />)}</div>
      )}
    </div>
  );
}
