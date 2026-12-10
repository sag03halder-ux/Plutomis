"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Plus, Tag as TagIcon, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { TAG_COLORS, TagChip } from "@/components/crm/TagChip";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { crmApi, type Tag } from "@/lib/api/crm-api";
import { useTags } from "@/hooks/useCrm";

export function TagsSettings() {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const tags = useTags();
  const [name, setName] = useState("");
  const [color, setColor] = useState("slate");
  const [deleting, setDeleting] = useState<Tag | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ["crm", workspaceId] });

  const create = useMutation({
    mutationFn: () => crmApi.createTag({ name: name.trim(), color }),
    onSuccess: () => { refresh(); setName(""); },
    onError: (e: Error) => toast.error("Could not create the tag", { description: e.message }),
  });
  const recolor = useMutation({
    mutationFn: (v: { id: string; color: string }) => crmApi.updateTag(v.id, { color: v.color }),
    onSuccess: refresh,
    onError: (e: Error) => toast.error("Could not change the colour", { description: e.message }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => crmApi.deleteTag(id),
    onSuccess: () => { refresh(); setDeleting(null); toast.success("Tag deleted"); },
    onError: (e: Error) => toast.error("Could not delete the tag", { description: e.message }),
  });

  return (
    <div className="space-y-5">
      <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (name.trim()) create.mutate(); }}>
        <Input value={name} maxLength={64} onChange={(e) => setName(e.target.value)} placeholder="New tag name" aria-label="New tag name" className="h-9 max-w-xs" />
        <Select value={color} onValueChange={setColor}>
          <SelectTrigger className="h-9 w-32" aria-label="Tag colour"><SelectValue /></SelectTrigger>
          <SelectContent>{Object.entries(TAG_COLORS).map(([k, c]) => <SelectItem key={k} value={k}>{c.label}</SelectItem>)}</SelectContent>
        </Select>
        <Button type="submit" disabled={!name.trim() || create.isPending}><Plus /> Add tag</Button>
      </form>

      {tags.isLoading ? (
        <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-11 w-full rounded-lg" />)}</div>
      ) : tags.isError ? (
        <div className="flex items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
          <span className="flex items-center gap-2"><AlertCircle className="size-4" /> {(tags.error as Error).message}</span>
          <Button variant="outline" size="sm" onClick={() => tags.refetch()}>Retry</Button>
        </div>
      ) : (tags.data?.length ?? 0) === 0 ? (
        <Empty className="rounded-xl border border-dashed py-14">
          <EmptyHeader>
            <EmptyMedia variant="icon"><TagIcon /></EmptyMedia>
            <EmptyTitle>No tags yet</EmptyTitle>
            <EmptyDescription>Tags label people, companies and deals so you can filter and bulk edit them.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ul className="divide-y rounded-xl border bg-card">
          {tags.data!.map((t) => (
            <li key={t.id} className="flex items-center gap-3 px-4 py-2.5">
              <TagChip tag={t} />
              <span className="text-xs text-muted-foreground tabular-nums">{t.usage ?? 0} used</span>
              <div className="ml-auto flex items-center gap-1">
                <Select value={t.color && TAG_COLORS[t.color] ? t.color : "slate"} onValueChange={(c) => recolor.mutate({ id: t.id, color: c })}>
                  <SelectTrigger className="h-8 w-28 text-xs" aria-label={`Colour of ${t.name}`}><SelectValue /></SelectTrigger>
                  <SelectContent>{Object.entries(TAG_COLORS).map(([k, c]) => <SelectItem key={k} value={k}>{c.label}</SelectItem>)}</SelectContent>
                </Select>
                <Button variant="ghost" size="icon" className="size-8" aria-label={`Delete ${t.name}`} onClick={() => setDeleting(t)}><Trash2 /></Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <AlertDialog open={!!deleting} onOpenChange={(o) => { if (!o) setDeleting(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete the tag "{deleting?.name}"?</AlertDialogTitle>
            <AlertDialogDescription>It is removed from {deleting?.usage ?? 0} record{deleting?.usage === 1 ? "" : "s"}. This cannot be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep tag</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive hover:bg-destructive/90" onClick={() => deleting && remove.mutate(deleting.id)}>Delete tag</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
