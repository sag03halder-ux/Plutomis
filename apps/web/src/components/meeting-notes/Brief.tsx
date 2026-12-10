"use client";

import type { ReactNode } from "react";
import { CornerDownRightIcon } from "lucide-react";
import { SectionCard, Tag } from "@/components/ds";
import { CARE_LABEL, type Brief as BriefData, type BriefCommitment, type BriefItem, type CareKey } from "@/lib/api/meeting-notes-api";
import { EvidenceChips } from "./Transcript";

const CARE_ORDER: CareKey[] = ["needs", "pain", "budget", "timeline", "decision_makers", "competitors"];

const dueText = (c: BriefCommitment) => {
  if (c.due) {
    const d = new Date(`${c.due}T00:00:00Z`);
    return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(d);
  }
  return c.due_text ?? null;
};

/** One line of the brief: the words, then the moments of the call they rest on. */
export function BriefLine({ item, onEvidence, extra }: { item: BriefItem; onEvidence: (ms: number) => void; extra?: ReactNode }) {
  return (
    <li className="flex items-start gap-2.5 text-sm leading-6">
      <span aria-hidden className="mt-[0.7rem] size-1 shrink-0 rounded-full bg-muted-foreground/60" />
      <div className="min-w-0 flex-1">
        <span>{item.text}</span> {extra} <EvidenceChips ms={item.evidence_ms} onOpen={onEvidence} className="ml-0.5" />
      </div>
    </li>
  );
}

const Group = ({ title, children }: { title: string; children: ReactNode }) => (
  <div className="min-w-0 space-y-1.5">
    <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
    {children}
  </div>
);

/** The meeting brief: what to remember, what they care about, objections with an answer from your own knowledge, what each side promised, risks and next steps. */
export function BriefSections({ brief, onEvidence }: { brief: BriefData; onEvidence: (ms: number) => void }) {
  const cares = CARE_ORDER.filter((k) => (brief.cares?.[k]?.length ?? 0) > 0);
  const empty = brief.takeaways.length + cares.length + brief.objections.length + brief.commitments.ours.length + brief.commitments.theirs.length + brief.risks.length + brief.next_steps.length === 0;
  return (
    <div className="flex min-w-0 flex-col gap-4 md:gap-5" data-testid="brief">
      {empty && <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">Nothing stood out in this call, so the brief has no sections. The summary above says what was discussed.</p>}

      {brief.takeaways.length > 0 && (
        <SectionCard title="Key takeaways" contentClassName="space-y-1">
          <ul className="space-y-1.5" data-testid="takeaways">{brief.takeaways.map((t) => <BriefLine key={t.text} item={t} onEvidence={onEvidence} />)}</ul>
        </SectionCard>
      )}

      {cares.length > 0 && (
        <SectionCard title="What they care about" description="Needs, pain, budget, timeline, who decides and who they compare you with.">
          <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2" data-testid="cares">
            {cares.map((k) => (
              <Group key={k} title={CARE_LABEL[k]}>
                <ul className="space-y-1.5">{brief.cares[k].map((i) => <BriefLine key={i.text} item={i} onEvidence={onEvidence} />)}</ul>
              </Group>
            ))}
          </div>
        </SectionCard>
      )}

      {brief.objections.length > 0 && (
        <SectionCard title="Objections" description="With the answer from your own knowledge when there is one. Nothing is made up.">
          <ul className="space-y-4" data-testid="objections">
            {brief.objections.map((o) => (
              <li key={o.text} className="space-y-2">
                <p className="text-sm font-medium leading-6">{o.text} <EvidenceChips ms={o.evidence_ms} onOpen={onEvidence} className="ml-0.5 font-normal" /></p>
                {o.suggested_answer ? (
                  <div className="rounded-lg border border-primary/25 bg-primary/5 p-3" data-testid="suggested-answer">
                    <div className="mb-1 flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold uppercase tracking-wide text-primary">Suggested answer</span>
                      <Tag>{o.suggested_answer.source.title || o.suggested_answer.source.type.replace(/_/g, " ")}</Tag>
                      {o.suggested_answer.internal && <Tag className="text-warning-fg">Internal, do not quote</Tag>}
                    </div>
                    <p className="whitespace-pre-wrap text-sm leading-6">{o.suggested_answer.text.replace(/^(Objection|Guidance|Q|A):\s*/gim, "")}</p>
                  </div>
                ) : (
                  <p className="flex items-center gap-1.5 text-xs text-muted-foreground" data-testid="no-answer"><CornerDownRightIcon aria-hidden className="size-3.5" /> Nothing in your knowledge answers this yet.</p>
                )}
                {o.response && <p className="text-xs text-muted-foreground">What you said: {o.response}</p>}
              </li>
            ))}
          </ul>
        </SectionCard>
      )}

      {(brief.commitments.ours.length > 0 || brief.commitments.theirs.length > 0) && (
        <SectionCard title="Commitments">
          <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2" data-testid="commitments">
            {([["You said you would", brief.commitments.ours], ["They said they would", brief.commitments.theirs]] as const).map(([title, list]) => (
              <Group key={title} title={title}>
                {list.length === 0 ? <p className="text-sm text-muted-foreground">Nothing.</p> : (
                  <ul className="space-y-1.5">
                    {list.map((c) => <BriefLine key={c.text} item={c} onEvidence={onEvidence} extra={dueText(c) ? <Tag className="align-middle">{dueText(c)}</Tag> : null} />)}
                  </ul>
                )}
              </Group>
            ))}
          </div>
        </SectionCard>
      )}

      {(brief.risks.length > 0 || brief.next_steps.length > 0) && (
        <div className="grid gap-4 md:grid-cols-2 md:gap-5">
          {brief.risks.length > 0 && <SectionCard title="Risks"><ul className="space-y-1.5" data-testid="risks">{brief.risks.map((r) => <BriefLine key={r.text} item={r} onEvidence={onEvidence} />)}</ul></SectionCard>}
          {brief.next_steps.length > 0 && <SectionCard title="Next steps agreed"><ul className="space-y-1.5" data-testid="next-steps">{brief.next_steps.map((r) => <BriefLine key={r.text} item={r} onEvidence={onEvidence} />)}</ul></SectionCard>}
        </div>
      )}
    </div>
  );
}
