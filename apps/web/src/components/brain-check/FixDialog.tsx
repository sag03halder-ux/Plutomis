"use client";

/**
 * The confirm card of a fix: what would change (before and after), what the person must still decide, and the button. Nothing is written until Apply.
 * After it ran, the dialog says what was done and offers Undo through the agent action ledger (the same undo the agent's cards use).
 */
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowRightIcon, CheckCircle2Icon, Loader2Icon, Undo2Icon } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { applyFix, previewFix, type Finding, type FixResult } from "@/lib/api/brain-check-api";
import { undoAction } from "@/lib/api/agent-api";
import { useInvalidateBrain } from "@/hooks/useBrainCheck";

export function FixDialog({ finding, onClose }: { finding: Finding | null; onClose: () => void }) {
  const { workspaceId } = useWorkspace();
  const invalidate = useInvalidateBrain();
  const open = !!finding;
  const preview = useQuery({ queryKey: ["brain-check", workspaceId, "fix-preview", finding?.id], queryFn: () => previewFix(finding!.id), enabled: open, staleTime: 0, gcTime: 0, retry: false });
  const [body, setBody] = useState("");
  const [title, setTitle] = useState("");
  const [quote, setQuote] = useState(false);
  const [done, setDone] = useState<FixResult | null>(null);
  const [undone, setUndone] = useState(false);

  useEffect(() => {
    setBody(""); setTitle(""); setQuote(false); setDone(null); setUndone(false);
  }, [finding?.id]);

  const apply = useMutation({
    mutationFn: () => {
      const p = preview.data?.preview;
      const edits: { title?: string; body?: string; quote_allowed?: boolean } = {};
      if (p?.needs_text || body.trim()) edits.body = body.trim();
      if (title.trim()) edits.title = title.trim();
      if (p?.can_quote && quote) edits.quote_allowed = true;
      return applyFix(finding!.id, Object.keys(edits).length ? edits : undefined);
    },
    onSuccess: (r) => {
      setDone(r.result);
      invalidate();
    },
    onError: (e: Error) => toast.error(e.message || "Could not apply the fix"),
  });
  const undo = useMutation({
    mutationFn: () => undoAction(workspaceId!, done!.action_id),
    onSuccess: () => {
      setUndone(true);
      invalidate();
      toast.success("Undone");
    },
    onError: (e: Error) => toast.error(e.message || "Could not undo"),
  });

  const p = preview.data?.preview;
  const needsText = !!p?.needs_text && !body.trim();
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !apply.isPending && onClose()}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
        {done ? (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2"><CheckCircle2Icon className="size-5 text-success-fg" /> {undone ? "Undone" : "Done"}</DialogTitle>
              <DialogDescription>{undone ? "The change was taken back." : done.summary}</DialogDescription>
            </DialogHeader>
            {!undone && done.notes.length > 0 && (
              <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">{done.notes.map((n) => <li key={n}>{n}</li>)}</ul>
            )}
            <DialogFooter className="gap-2 sm:justify-between">
              {done.undoable && !undone ? (
                <Button variant="outline" onClick={() => undo.mutate()} disabled={undo.isPending}>{undo.isPending ? <Loader2Icon className="animate-spin" /> : <Undo2Icon />} Undo</Button>
              ) : <span />}
              <div className="flex gap-2">
                {!undone && <Button asChild variant="outline"><Link to={done.open_url}>Open <ArrowRightIcon /></Link></Button>}
                <Button onClick={onClose}>Close</Button>
              </div>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{p?.title ?? finding?.fix?.label ?? "Fix"}</DialogTitle>
              <DialogDescription>Nothing changes until you press Apply. {finding?.title}</DialogDescription>
            </DialogHeader>
            {preview.isLoading && <div className="space-y-2"><Skeleton className="h-14 w-full" /><Skeleton className="h-10 w-2/3" /></div>}
            {preview.isError && <Alert variant="destructive"><AlertDescription>{(preview.error as Error).message}</AlertDescription></Alert>}
            {p && (
              <div className="space-y-4">
                <dl className="divide-y rounded-lg border text-sm">
                  {p.details.map((d) => (
                    <div key={d.label} className="grid gap-1 p-3 sm:grid-cols-[9rem_1fr]">
                      <dt className="text-xs font-medium text-muted-foreground">{d.label}</dt>
                      <dd className="min-w-0 space-y-0.5 break-words">
                        {d.from !== null && <p className="text-muted-foreground line-through decoration-muted-foreground/50">{d.from || "(empty)"}</p>}
                        <p>{d.to}</p>
                      </dd>
                    </div>
                  ))}
                </dl>
                {p.needs_text && (
                  <div className="space-y-1.5">
                    <Label htmlFor="fix-body">Answer</Label>
                    <Textarea id="fix-body" value={body} onChange={(e) => setBody(e.target.value)} rows={4} maxLength={1500} placeholder="Write the answer in your words. Only facts you are sure of." />
                  </div>
                )}
                {p.kind === "knowledge_item_create" && !p.needs_text && (
                  <div className="space-y-1.5">
                    <Label htmlFor="fix-body2">Edit the answer before adding it (optional)</Label>
                    <Input id="fix-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Change the title" aria-label="Title" className="mb-1.5" maxLength={500} />
                    <Textarea id="fix-body2" value={body} onChange={(e) => setBody(e.target.value)} rows={3} maxLength={1500} placeholder="Leave empty to use the draft as shown" />
                  </div>
                )}
                {p.can_quote && (
                  <label className="flex items-start gap-2 rounded-lg border p-3 text-sm">
                    <Checkbox checked={quote} onCheckedChange={(v) => setQuote(v === true)} className="mt-0.5" />
                    <span>Let the bot quote this price. <span className="text-muted-foreground">The SOP states it, and you confirm it is right. It stays switched off until you turn the item on.</span></span>
                  </label>
                )}
                {p.notes.length > 0 && <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">{p.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
                {!p.undoable && <Alert><AlertDescription>This cannot be undone from here.</AlertDescription></Alert>}
              </div>
            )}
            <DialogFooter>
              <Button variant="outline" onClick={onClose} disabled={apply.isPending}>Cancel</Button>
              <Button onClick={() => apply.mutate()} disabled={!p || needsText || apply.isPending}>{apply.isPending && <Loader2Icon className="animate-spin" />} Apply</Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
