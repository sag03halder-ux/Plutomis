import { useEffect, useState } from "react";
import { SparklesIcon } from "lucide-react";
import { EmptyState, SectionCard } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { CareerDocument, CoverLetterDoc } from "@/lib/api/career-api";
import { noDashes, relativeDay } from "./career-format";
import { useWriteAi } from "./career-hooks";
import { AiCost, CareerNotice, CopyButton } from "./CareerStates";
import { SaveToDocsButton } from "./SaveToDocsButton";

/** The cover letter draft: edit it here, copy it, send it yourself. Regenerate writes a new one (the edits here are not kept). */
export function LetterPanel({ appId, canWrite, letter }: { appId: string; canWrite: boolean; letter?: CareerDocument<CoverLetterDoc> }) {
  const ai = useWriteAi();
  const [subject, setSubject] = useState("");
  const [text, setText] = useState("");
  useEffect(() => {
    setSubject(noDashes(letter?.body.subject ?? ""));
    setText(noDashes(letter?.body.letter ?? ""));
  }, [letter?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const write = () => ai.mutate({ id: appId, kind: "cover_letter" });
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  return (
    <SectionCard
      title="Cover letter"
      description="A draft from your own facts and this posting. Edit it, copy it, and send it yourself."
      actions={letter ? <div className="flex flex-wrap items-center gap-2"><AiCost /><Button size="sm" variant="outline" onClick={write} disabled={!canWrite || ai.isPending} className="gap-1.5 max-sm:h-11"><SparklesIcon className="size-4" aria-hidden /> {ai.isPending ? "Writing..." : "Write a new one"}</Button></div> : undefined}
    >
      <CareerNotice error={ai.error} onDismiss={() => ai.reset()} className="mb-3" />
      {!letter ? (
        <EmptyState
          icon={SparklesIcon}
          title="No letter yet"
          description={canWrite ? "Write a first draft. It uses AI credits and only facts from your resume and LinkedIn profile." : "Your workspace role can read letters but not write new ones."}
          action={canWrite ? { label: ai.isPending ? "Writing..." : "Write a cover letter", onClick: write } : undefined}
          className="rounded-lg py-10"
        />
      ) : (
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="cl-subject">Subject</Label>
            <div className="flex gap-2"><Input id="cl-subject" value={subject} onChange={(e) => setSubject(e.target.value)} className="max-sm:h-11" /><CopyButton text={subject} what="Subject" size="icon" /></div>
          </div>
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2"><Label htmlFor="cl-text">Letter</Label><span className="text-xs text-muted-foreground">{words} words · written {relativeDay(letter.created_at)}</span></div>
            <Textarea id="cl-text" value={text} onChange={(e) => setText(e.target.value)} rows={14} className="text-sm leading-relaxed" />
          </div>
          <div className="flex flex-wrap gap-2"><CopyButton text={text} label="Copy letter" what="Letter" />{canWrite && <SaveToDocsButton appId={appId} kind="cover_letter" text={subject.trim() ? `${subject.trim()}\n\n${text}` : text} disabled={!text.trim()} />}</div>
          <p className="text-xs text-muted-foreground">Your edits stay in this box until you leave the page. Copy it or save it to Docs before you write a new one.</p>
        </div>
      )}
    </SectionCard>
  );
}
