"use client";

/** Create or edit one memory. Scope and kind are chosen on creation; an existing memory keeps its scope. */
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { Memory, MemoryKind, MemoryScope } from "@/lib/api/agent-api";
import { KIND_HINT, KIND_LABEL, whoCanSee } from "@/components/memory/memory-model";

export interface MemoryDraft {
  scope: MemoryScope;
  kind: MemoryKind;
  title: string;
  body: string;
  visibility: "private" | "team";
}

const EMPTY: MemoryDraft = { scope: "user", kind: "fact", title: "", body: "", visibility: "private" };

export function MemoryEditDialog({
  open, onOpenChange, memory, canAddShared, pending, error, onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  memory: Memory | null;
  canAddShared: boolean;
  pending: boolean;
  error: string | null;
  onSave: (draft: MemoryDraft) => void;
}) {
  const [draft, setDraft] = useState<MemoryDraft>(EMPTY);
  useEffect(() => {
    if (!open) return;
    setDraft(memory ? { scope: memory.scope, kind: memory.kind, title: memory.title, body: memory.body, visibility: memory.visibility } : EMPTY);
  }, [open, memory]);

  const editing = !!memory;
  const valid = draft.title.trim().length > 0 && draft.body.trim().length > 0;
  const set = <K extends keyof MemoryDraft>(k: K, v: MemoryDraft[K]) => setDraft((d) => ({ ...d, [k]: v }));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{editing ? "Edit memory" : "Add a memory"}</DialogTitle>
          <DialogDescription>Short notes Pluto can read back. Do not store passwords, keys or card numbers.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid && !pending) onSave(draft);
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="memory-title">Title</Label>
            <Input id="memory-title" value={draft.title} maxLength={120} autoFocus onChange={(e) => set("title", e.target.value)} placeholder="Discount rule" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="memory-body">What to remember</Label>
            <Textarea id="memory-body" value={draft.body} maxLength={2000} rows={4} onChange={(e) => set("body", e.target.value)} placeholder="We never discount annual plans by more than 10 percent." />
            <p className="text-right text-xs text-muted-foreground">{draft.body.length} of 2000</p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="memory-kind">Kind</Label>
              <Select value={draft.kind} onValueChange={(v) => set("kind", v as MemoryKind)}>
                <SelectTrigger id="memory-kind"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {(Object.keys(KIND_LABEL) as MemoryKind[]).map((k) => <SelectItem key={k} value={k}>{KIND_LABEL[k]}</SelectItem>)}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">{KIND_HINT[draft.kind]}</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="memory-scope">Who it is for</Label>
              <Select value={draft.scope} onValueChange={(v) => set("scope", v as MemoryScope)} disabled={editing}>
                <SelectTrigger id="memory-scope"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="user">Just me</SelectItem>
                  <SelectItem value="workspace" disabled={!canAddShared}>The whole team{canAddShared ? "" : " (admins only)"}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          {draft.scope === "user" && (
            <div className="space-y-1.5">
              <Label htmlFor="memory-visibility">Who can see it</Label>
              <Select value={draft.visibility} onValueChange={(v) => set("visibility", v as "private" | "team")}>
                <SelectTrigger id="memory-visibility"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="private">Only me</SelectItem>
                  <SelectItem value="team">The team can read it</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}
          <p className="text-xs text-muted-foreground">{whoCanSee(draft)}.</p>
          {error && <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={!valid || pending}>{pending ? "Saving..." : editing ? "Save changes" : "Add memory"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
