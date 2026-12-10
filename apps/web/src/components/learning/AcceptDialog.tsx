"use client";

/**
 * The confirm card of an improvement proposal: the exact change again, the one thing you may still edit (the title and answer of a new FAQ or objection), and
 * Accept. After it ran, the dialog says what was done and offers Undo through the agent action ledger (the same undo the agent's cards use).
 */
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import { CheckCircle2Icon, Loader2Icon, Undo2Icon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { acceptProposal, type AcceptResult, type Proposal } from "@/lib/api/learning-api";
import { undoAction } from "@/lib/api/agent-api";
import { useInvalidateLearning } from "@/hooks/useLearning";
import { DiffView } from "./DiffView";
import { ValueChange, isValueChange } from "./ProposalCard";

export function AcceptDialog({ proposal, onClose }: { proposal: Proposal | null; onClose: () => void }) {
  const { workspaceId } = useWorkspace();
  const invalidate = useInvalidateLearning();
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [done, setDone] = useState<AcceptResult | null>(null);
  const [undone, setUndone] = useState(false);
  const editable = proposal?.kind === "new_faq" || proposal?.kind === "new_objection_answer";

  useEffect(() => {
    setDone(null);
    setUndone(false);
    setTitle(proposal?.diff.title ?? "");
    setBody(proposal?.diff.body ?? "");
  }, [proposal?.id]);

  const accept = useMutation({
    mutationFn: () => acceptProposal(proposal!.id, editable ? { title: title.trim(), body: body.trim() } : undefined),
    onSuccess: (r) => { setDone(r); invalidate(); },
    onError: (e: Error) => { toast.error(e.message || "Could not apply this"); invalidate(); },
  });
  const undo = useMutation({
    mutationFn: () => undoAction(workspaceId!, done!.action_id),
    onSuccess: () => { setUndone(true); invalidate(); toast.success("Undone"); },
    onError: (e: Error) => toast.error(e.message || "Could not undo"),
  });

  return (
    <Dialog open={!!proposal} onOpenChange={(o) => { if (!o && !accept.isPending) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        {proposal && !done && (
          <>
            <DialogHeader>
              <DialogTitle>{proposal.title}</DialogTitle>
              <DialogDescription>{proposal.kind_label}{proposal.target.label ? ` for ${proposal.target.label}` : ""}. Nothing changes until you press Accept.</DialogDescription>
            </DialogHeader>
            {editable ? (
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <Label htmlFor="learn-title">{proposal.kind === "new_faq" ? "Question" : "Objection"}</Label>
                  <Input id="learn-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="learn-body">{proposal.kind === "new_faq" ? "Answer" : "How to respond"}</Label>
                  <Textarea id="learn-body" value={body} onChange={(e) => setBody(e.target.value)} rows={5} maxLength={1500} />
                  <p className="text-xs text-muted-foreground">It is added switched off. The bot does not use it until you turn it on in the Bot page.</p>
                </div>
              </div>
            ) : isValueChange(proposal) ? (
              <ValueChange p={proposal} />
            ) : (
              <DiffView lines={proposal.lines} label="The change" />
            )}
            <DialogFooter>
              <Button variant="outline" onClick={onClose} disabled={accept.isPending}>Cancel</Button>
              <Button onClick={() => accept.mutate()} disabled={accept.isPending || (editable && (!title.trim() || !body.trim()))}>
                {accept.isPending && <Loader2Icon className="animate-spin" />} Accept
              </Button>
            </DialogFooter>
          </>
        )}
        {proposal && done && (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2"><CheckCircle2Icon className="size-5 text-success-fg" aria-hidden /> {undone ? "Undone" : "Done"}</DialogTitle>
              <DialogDescription>{undone ? "The change was taken back." : done.summary}</DialogDescription>
            </DialogHeader>
            {!undone && done.notes.length > 0 && <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">{done.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
            <DialogFooter className="gap-2 sm:justify-between">
              {done.undoable && !undone ? <Button variant="outline" onClick={() => undo.mutate()} disabled={undo.isPending}>{undo.isPending ? <Loader2Icon className="animate-spin" /> : <Undo2Icon />} Undo</Button> : <span />}
              <div className="flex gap-2">
                {!undone && done.open_url && <Button asChild variant="outline"><Link to={done.open_url}>Open it</Link></Button>}
                <Button onClick={onClose}>Close</Button>
              </div>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
