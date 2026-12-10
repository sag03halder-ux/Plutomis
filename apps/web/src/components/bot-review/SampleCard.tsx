/**
 * One automatically sent reply in the sampled list: what the person wrote, what the bot sent, the sources it used, and the marks: good, edited
 * (acceptable, but you would have changed it) or bad, with a reason. Marking is a person's judgement; bad marks count toward pausing automatic
 * sending for the campaign, and every mark feeds the graduation report.
 */
import { useState } from "react";
import { PencilIcon, ThumbsDownIcon, ThumbsUpIcon } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { MarkReason, SampleVerdict, SampleView } from "@/lib/api/bot-api";
import { MARK_REASON_LABEL, SAMPLE_REASON_LABEL } from "@/lib/bot-autonomy";
import { timeAgo } from "@/lib/bot-queue";

export function SampleCard({ sample, busy, canMark, onMark }: { sample: SampleView; busy: boolean; canMark: boolean; onMark: (id: string, verdict: SampleVerdict, note: string | null, reason: MarkReason | null) => void }) {
  const [note, setNote] = useState("");
  const [reason, setReason] = useState<MarkReason | "">(sample.mark_reason ?? "");
  const who = sample.lead.name || "A lead";
  const sub = [sample.lead.headline, sample.lead.company].filter(Boolean).join(", ");
  const marked = sample.verdict !== "pending";
  return (
    <article className="rounded-xl border bg-card" aria-label={`Automatic reply to ${who}`}>
      <header className="flex flex-wrap items-start gap-3 border-b px-4 py-3">
        <div className="min-w-0 flex-1 basis-56">
          <p className="text-sm font-semibold">{who}</p>
          {sub && <p className="truncate text-sm text-muted-foreground">{sub}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="outline">{SAMPLE_REASON_LABEL[sample.reason] ?? sample.reason}</Badge>
          {sample.campaign && <Badge variant="secondary" className="max-w-[12rem] truncate font-normal">{sample.campaign.name}</Badge>}
          {marked && <Badge variant={sample.verdict === "bad" ? "destructive" : "secondary"}>Marked {sample.verdict}{sample.mark_reason ? `: ${MARK_REASON_LABEL[sample.mark_reason]?.toLowerCase() ?? sample.mark_reason}` : ""}</Badge>}
          <span className="text-xs text-muted-foreground">Sent {timeAgo(sample.sent_at)}</span>
        </div>
      </header>
      <div className="space-y-4 px-4 py-4">
        {sample.context.length > 0 && (
          <div className="space-y-1.5">
            <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Their last message</h3>
            {sample.context.filter((m) => m.from === "lead").slice(-1).map((m, i) => <p key={i} className="max-w-prose whitespace-pre-wrap rounded-lg bg-muted px-3 py-2 text-sm">{m.text}</p>)}
          </div>
        )}
        <div className="space-y-1.5">
          <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">What the bot sent</h3>
          <p className="max-w-prose whitespace-pre-wrap rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-sm">{sample.sent_text}</p>
        </div>
        {sample.sources.length > 0 && (
          <ul className="flex flex-wrap gap-1.5" aria-label="Sources used">
            {sample.sources.map((s, i) => <li key={i}><Badge variant="secondary" className="max-w-[18rem] truncate font-normal">{s.title}</Badge></li>)}
          </ul>
        )}
        {sample.note && <p className="text-sm text-muted-foreground">Your note: {sample.note}</p>}
      </div>
      {canMark && (
        <footer className="flex flex-wrap items-center gap-2 border-t px-4 py-3">
          <Button variant={sample.verdict === "good" ? "default" : "outline"} disabled={busy} onClick={() => onMark(sample.id, "good", note.trim() || null, null)}>
            <ThumbsUpIcon className="size-4" aria-hidden /> Good
          </Button>
          <Button variant={sample.verdict === "edited" ? "secondary" : "outline"} disabled={busy} onClick={() => onMark(sample.id, "edited", note.trim() || null, reason || "other")}>
            <PencilIcon className="size-4" aria-hidden /> Edited
          </Button>
          <Button variant={sample.verdict === "bad" ? "destructive" : "outline"} disabled={busy} onClick={() => onMark(sample.id, "bad", note.trim() || null, reason || "other")}>
            <ThumbsDownIcon className="size-4" aria-hidden /> Bad
          </Button>
          <Select value={reason} onValueChange={(v) => setReason(v as MarkReason)}>
            <SelectTrigger className="w-full sm:w-52" aria-label="Reason for edited or bad">
              <SelectValue placeholder="Reason (edited or bad)" />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(MARK_REASON_LABEL).map(([v, label]) => <SelectItem key={v} value={v}>{label}</SelectItem>)}
            </SelectContent>
          </Select>
          <Input aria-label="Note (optional)" placeholder="Note (optional)" maxLength={500} className="min-w-40 flex-1" value={note} onChange={(e) => setNote(e.target.value)} />
          {marked && <Button variant="ghost" className="text-muted-foreground" disabled={busy} onClick={() => onMark(sample.id, "pending", null, null)}>Undo</Button>}
        </footer>
      )}
    </article>
  );
}
