import { SparklesIcon } from "lucide-react";
import { EmptyState, SectionCard } from "@/components/ds";
import { Button } from "@/components/ui/button";
import type { CareerDocument, InterviewPrepDoc, PrepQuestion } from "@/lib/api/career-api";
import { noDashes, relativeDay } from "./career-format";
import { useWriteAi } from "./career-hooks";
import { AiCost, CareerNotice } from "./CareerStates";
import { SaveToDocsButton } from "./SaveToDocsButton";

function Questions({ title, items }: { title: string; items: PrepQuestion[] }) {
  if (!items.length) return null;
  return (
    <section aria-label={title} className="space-y-2">
      <h3 className="text-sm font-semibold">{title}</h3>
      <ol className="space-y-3">
        {items.map((q, i) => (
          <li key={i} className="rounded-lg border p-3">
            <p className="break-words font-medium">{noDashes(q.question)}</p>
            {q.why_they_ask && <p className="mt-1.5 break-words text-sm text-muted-foreground"><span className="font-medium text-foreground">Why they ask: </span>{noDashes(q.why_they_ask)}</p>}
            {q.how_to_answer && <p className="mt-1 break-words text-sm text-muted-foreground"><span className="font-medium text-foreground">How to answer: </span>{noDashes(q.how_to_answer)}</p>}
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Interview prep from the posting and the company page: likely questions with why they are asked and how to answer from your own examples. */
export function InterviewPanel({ appId, canWrite, prep }: { appId: string; canWrite: boolean; prep?: CareerDocument<InterviewPrepDoc> }) {
  const ai = useWriteAi();
  const write = () => ai.mutate({ id: appId, kind: "interview_prep" });
  return (
    <SectionCard
      title="Interview prep"
      description="Likely questions for this job and company, with a hint that points to your own examples."
      actions={prep ? <div className="flex flex-wrap items-center gap-2"><AiCost /><Button size="sm" variant="outline" onClick={write} disabled={!canWrite || ai.isPending} className="gap-1.5 max-sm:h-11"><SparklesIcon className="size-4" aria-hidden /> {ai.isPending ? "Preparing..." : "Prepare again"}</Button></div> : undefined}
    >
      <CareerNotice error={ai.error} onDismiss={() => ai.reset()} className="mb-3" />
      {!prep ? (
        <EmptyState
          icon={SparklesIcon}
          title="No prep yet"
          description={canWrite ? "Prepare questions for this job. It uses AI credits and may read the company's LinkedIn page once." : "Your workspace role can read prep but not write new prep."}
          action={canWrite ? { label: ai.isPending ? "Preparing..." : "Prepare for the interview", onClick: write } : undefined}
          className="rounded-lg py-10"
        />
      ) : (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-xs text-muted-foreground">Written {relativeDay(prep.created_at)}</p>{canWrite && <SaveToDocsButton appId={appId} kind="interview_prep" />}</div>
          <Questions title="About the role" items={prep.body.role_questions} />
          <Questions title="About you" items={prep.body.behavioral_questions} />
          <Questions title="About the company" items={prep.body.company_questions} />
          <div className="grid gap-4 md:grid-cols-2">
            {prep.body.questions_to_ask.length > 0 && (
              <section aria-label="Questions to ask them" className="space-y-2 rounded-lg bg-muted/40 p-3">
                <h3 className="text-sm font-semibold">Questions to ask them</h3>
                <ul className="list-disc space-y-1 pl-5 text-sm">{prep.body.questions_to_ask.map((q, i) => <li key={i} className="break-words">{noDashes(q)}</li>)}</ul>
              </section>
            )}
            {prep.body.prepare.length > 0 && (
              <section aria-label="What to prepare" className="space-y-2 rounded-lg bg-muted/40 p-3">
                <h3 className="text-sm font-semibold">What to prepare</h3>
                <ul className="list-disc space-y-1 pl-5 text-sm">{prep.body.prepare.map((q, i) => <li key={i} className="break-words">{noDashes(q)}</li>)}</ul>
              </section>
            )}
          </div>
        </div>
      )}
    </SectionCard>
  );
}
