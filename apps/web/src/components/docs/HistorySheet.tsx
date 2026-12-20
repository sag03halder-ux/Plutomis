"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import { toast } from "sonner";
import { HistoryIcon, RotateCcwIcon } from "lucide-react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { docsApi, type DocVersionItem } from "@/lib/api/docs-api";
import { queryKeys } from "@/lib/query";
import { plainRefs } from "@/lib/docs/diff";
import { cn } from "@/lib/utils";

const KIND_LABEL: Record<DocVersionItem["kind"], string> = {
  auto: "Autosave",
  manual: "Saved version",
  before_restore: "Before a restore",
  before_suggestion: "Before a suggestion",
};

interface Props {
  docId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  canEdit: boolean;
  /** Save pending text first; resolves false when it could not be saved. */
  flush: () => Promise<boolean>;
  currentVersion: () => number;
  /** Called after a restore so the page can load the restored content. */
  onRestored: () => void;
}

export function HistorySheet({ docId, open, onOpenChange, canEdit, flush, currentVersion, onRestored }: Props) {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const [selected, setSelected] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<DocVersionItem | null>(null);
  const [summary, setSummary] = useState("");

  const list = useQuery({
    queryKey: queryKeys.docs.versions(workspaceId, docId),
    queryFn: () => docsApi.versions(docId).then((r) => r.versions),
    enabled: open,
    gcTime: 0,
  });
  const preview = useQuery({
    queryKey: [...queryKeys.docs.versions(workspaceId, docId), selected],
    queryFn: () => docsApi.getVersion(docId, selected!).then((r) => r.version),
    enabled: open && !!selected,
  });

  const save = useMutation({
    mutationFn: async () => {
      if (!(await flush())) throw new Error("Could not save your latest changes first");
      return docsApi.saveVersion(docId, summary.trim() || undefined);
    },
    onSuccess: () => {
      setSummary("");
      toast.success("Version saved");
      void qc.invalidateQueries({ queryKey: queryKeys.docs.versions(workspaceId, docId) });
    },
    onError: (e: Error) => toast.error(e.message || "Could not save the version"),
  });

  const restore = useMutation({
    mutationFn: async (v: DocVersionItem) => {
      if (!(await flush())) throw new Error("Could not save your latest changes first");
      return docsApi.restoreVersion(docId, v.id, currentVersion());
    },
    onSuccess: () => {
      setConfirm(null);
      setSelected(null);
      toast.success("Version restored. The text before the restore is saved in the history.");
      onRestored();
    },
    onError: (e: Error) => toast.error(e.message || "Could not restore this version"),
  });

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-lg">
          <SheetHeader className="space-y-1 border-b p-5 text-left">
            <SheetTitle>Version history</SheetTitle>
            <SheetDescription>Autosaves are kept at most every 10 minutes. Save a version to mark a point you may want to return to.</SheetDescription>
          </SheetHeader>

          {canEdit && (
            <form
              className="flex items-center gap-2 border-b p-4"
              onSubmit={(e) => {
                e.preventDefault();
                save.mutate();
              }}
            >
              <Input value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="Name this version (optional)" maxLength={255} aria-label="Version name" />
              <Button type="submit" disabled={save.isPending}>Save version</Button>
            </form>
          )}

          <ScrollArea className="min-h-0 flex-1">
            <div className="space-y-2 p-4">
              {list.isLoading ? (
                Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-16 w-full" />)
              ) : list.isError ? (
                <p className="text-sm text-destructive">Could not load the history. Close and open it to try again.</p>
              ) : (list.data ?? []).length === 0 ? (
                <Empty className="rounded-xl border border-dashed py-12">
                  <EmptyHeader>
                    <EmptyMedia variant="icon"><HistoryIcon /></EmptyMedia>
                    <EmptyTitle>No versions yet</EmptyTitle>
                    <EmptyDescription>The first one appears after you start editing.</EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : (
                list.data!.map((v) => (
                  <div key={v.id} className={cn("rounded-lg border bg-card", selected === v.id && "ring-2 ring-ring")}>
                    <button type="button" className="flex w-full flex-col items-start gap-1 p-3 text-left" onClick={() => setSelected(selected === v.id ? null : v.id)} aria-expanded={selected === v.id}>
                      <span className="flex w-full items-center gap-2">
                        <span className="text-sm font-medium">{v.summary || KIND_LABEL[v.kind]}</span>
                        {v.kind !== "auto" && !v.summary ? null : <Badge variant="secondary" className="ml-auto">{KIND_LABEL[v.kind]}</Badge>}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {formatDistanceToNow(new Date(v.created_at), { addSuffix: true })}
                        {v.created_by_name ? ` by ${v.created_by_name}` : v.created_by_type === "agent" ? " by Pluto" : ""}
                      </span>
                    </button>
                    {selected === v.id && (
                      <div className="space-y-3 border-t p-3">
                        {preview.isLoading ? (
                          <Skeleton className="h-24 w-full" />
                        ) : preview.isError ? (
                          <p className="text-sm text-destructive">Could not load this version.</p>
                        ) : (
                          <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3 font-sans text-sm leading-relaxed">
                            {plainRefs(preview.data?.content_md ?? "") || "This version is empty."}
                          </pre>
                        )}
                        {canEdit && (
                          <Button variant="outline" size="sm" onClick={() => setConfirm(v)}>
                            <RotateCcwIcon /> Restore this version
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </ScrollArea>
        </SheetContent>
      </Sheet>

      <AlertDialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Restore this version?</AlertDialogTitle>
            <AlertDialogDescription>The doc will go back to how it was. What is in it now is saved to the history first, so you can come back to it.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => confirm && restore.mutate(confirm)}>Restore</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
