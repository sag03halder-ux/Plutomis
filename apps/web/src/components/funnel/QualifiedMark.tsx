/**
 * "Mark as qualified" for one lead, shared by the lead modal and the bot review queue. The log is append-only: there is no way to
 * take a mark back. Once a lead has a mark the action is off and the history shows who marked it, when, and the note.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BadgeCheckIcon } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { markQualified, qualifiedHistory, type QualifiedMark as Mark } from "@/lib/api/funnel-api";
import { queryKeys } from "@/lib/query";
import { cn } from "@/lib/utils";

export const NOTE_MAX = 500;
export const PERMANENT_NOTE = "Marking is permanent and counts this lead in the Qualified step of your funnels. It cannot be undone, it is recorded in the history.";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "1 Nov 2026" in UTC, so the same mark reads the same on every machine. Empty for a missing or unreadable time. */
export function formatMarkDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

const WHO: Record<Mark["by"], string> = { human: "A person", bot: "The AI bot", system: "The system", contact: "The contact" };

/** The plain-language line for one mark. */
export function describeMark(mark: Mark): { who: string; date: string; line: string; note: string | null } {
  const who = WHO[mark.by] ?? "The system";
  const date = formatMarkDate(mark.at);
  return { who, date, line: date ? `${who} marked this lead qualified on ${date}` : `${who} marked this lead qualified`, note: mark.note?.trim() || null };
}

function History({ marks }: { marks: Mark[] }) {
  return (
    <ol className="space-y-1.5" aria-label="Qualified history">
      {marks.map((m, i) => {
        const d = describeMark(m);
        return (
          <li key={`${m.at ?? "x"}-${i}`} className="text-xs">
            <p className="text-foreground">{d.line}</p>
            {d.note && <p className="mt-0.5 whitespace-pre-wrap text-muted-foreground">Note: {d.note}</p>}
          </li>
        );
      })}
    </ol>
  );
}

export function QualifiedMark({ leadId, canWrite, compact = false }: { leadId: string; canWrite: boolean; compact?: boolean }) {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const key = queryKeys.funnel.qualified(workspaceId, leadId);
  const history = useQuery({ queryKey: key, queryFn: ({ signal }) => qualifiedHistory(leadId, signal), enabled: !!leadId });
  const mark = useMutation({
    mutationFn: () => markQualified(leadId, note),
    onSuccess: async (res) => {
      toast.success(res.newly_marked ? "Marked as qualified" : "This lead was already qualified");
      setOpen(false);
      setNote("");
      await Promise.all([qc.invalidateQueries({ queryKey: key }), qc.invalidateQueries({ queryKey: queryKeys.funnel.all(workspaceId) })]);
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not mark this lead as qualified. Try again."),
  });

  const marks = history.data?.marks ?? [];
  const qualified = marks.length > 0;
  const first = marks[0];

  return (
    <section aria-label="Qualified" className={cn("space-y-2", compact ? "text-xs" : "text-sm")}>
      {history.isPending ? (
        <div className="space-y-1.5" role="status" aria-label="Loading qualified history">
          <Skeleton className="h-5 w-40" />
          <Skeleton className="h-4 w-56" />
        </div>
      ) : history.isError ? (
        <div role="alert" className="flex flex-wrap items-center gap-2">
          <span className="text-destructive">Could not load the qualified history.</span>
          <Button type="button" size="sm" variant="outline" onClick={() => history.refetch()} disabled={history.isFetching}>Retry</Button>
        </div>
      ) : qualified ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary" className="gap-1 border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-500/40 dark:bg-emerald-500/10 dark:text-emerald-200">
              <BadgeCheckIcon className="size-3.5" aria-hidden />
              Qualified
            </Badge>
            {formatMarkDate(first?.at) && <span className="text-muted-foreground">Marked qualified {formatMarkDate(first?.at)}</span>}
            {canWrite && <Button type="button" size="sm" variant="outline" disabled>Already qualified</Button>}
          </div>
          <History marks={marks} />
        </div>
      ) : (
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            {canWrite && (
              <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>
                <BadgeCheckIcon className="mr-1.5 size-4" aria-hidden />
                Mark as qualified
              </Button>
            )}
            <span className="text-muted-foreground">Not marked yet</span>
          </div>
          {canWrite && <p className="max-w-prose text-xs text-muted-foreground">{PERMANENT_NOTE}</p>}
        </div>
      )}

      <Dialog open={open} onOpenChange={(v) => { if (!mark.isPending) setOpen(v); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Mark as qualified</DialogTitle>
            <DialogDescription>{PERMANENT_NOTE}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor={`qualified-note-${leadId}`}>Note (optional)</Label>
            <Textarea
              id={`qualified-note-${leadId}`}
              rows={3}
              maxLength={NOTE_MAX}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Why is this lead qualified?"
              className="focus-visible:ring-2 focus-visible:ring-ring"
            />
            <p className="text-right text-xs tabular-nums text-muted-foreground" aria-live="polite">{note.length}/{NOTE_MAX}</p>
          </div>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="ghost" disabled={mark.isPending} onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="button" disabled={mark.isPending} onClick={() => mark.mutate()}>{mark.isPending ? "Marking..." : "Mark as qualified"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
