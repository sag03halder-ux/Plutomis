"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { History, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { templatesApi, type TemplateVersion } from "@/lib/api/templates-api";
import { timeAgo } from "@/components/crm/crm-format";

interface Props {
  templateId: string;
  currentVersion: number;
  canWrite: boolean;
  /** called with the restored template so the editor shows it */
  onRestored: () => void;
  dirty: boolean;
}

/** Every saved state of the template, newest first. Restoring writes an old text back as a new version, so nothing is lost. */
export function HistoryPanel({ templateId, currentVersion, canWrite, onRestored, dirty }: Props) {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const key = ["message-library", workspaceId, "versions", templateId];
  const versions = useQuery({
    queryKey: key,
    enabled: !!workspaceId,
    queryFn: async () => {
      const { data, error } = await templatesApi.versions(templateId);
      if (error || !data) throw new Error(error?.message ?? "Could not load the history");
      return data;
    },
  });
  const [target, setTarget] = useState<TemplateVersion | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const restore = useMutation({
    mutationFn: async (v: TemplateVersion) => {
      const { data, error } = await templatesApi.restore(templateId, v.version);
      if (error || !data) throw new Error(error?.message ?? "Could not restore");
      return data;
    },
    onSuccess: (d) => {
      toast.success(`Restored version ${d.restored_version} as version ${d.new_version}`);
      qc.invalidateQueries({ queryKey: ["message-library", workspaceId] });
      setTarget(null);
      onRestored();
    },
    onError: (e: Error) => toast.error("Could not restore", { description: e.message }),
  });

  return (
    <section aria-label="History" className="space-y-3">
      {versions.isLoading ? (
        <div className="space-y-2"><Skeleton className="h-12" /><Skeleton className="h-12" /></div>
      ) : versions.isError ? (
        <p className="flex items-center justify-between rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
          {(versions.error as Error).message}
          <Button variant="outline" size="sm" onClick={() => versions.refetch()}>Retry</Button>
        </p>
      ) : (versions.data ?? []).length === 0 ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground"><History className="size-4" /> No saved versions yet.</p>
      ) : (
        <ol className="divide-y rounded-lg border">
          {versions.data!.map((v) => {
            const isCurrent = v.version === currentVersion;
            const expanded = open === v.version;
            return (
              <li key={v.id} className="p-3">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="text-sm font-medium">Version {v.version}</span>
                  {isCurrent && <Badge variant="secondary" className="text-xs font-normal">Current</Badge>}
                  {v.restored_from !== null && <span className="text-xs text-muted-foreground">Restored from version {v.restored_from}</span>}
                  <span className="text-xs text-muted-foreground">{timeAgo(v.created_at)}{v.created_by_name ? ` by ${v.created_by_name}` : ""}</span>
                  <span className="ml-auto flex items-center gap-1">
                    <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : v.version)}>{expanded ? "Hide text" : "Show text"}</Button>
                    {!isCurrent && canWrite && <Button variant="outline" size="sm" className="h-7 gap-1 px-2 text-xs" onClick={() => setTarget(v)}><RotateCcw className="size-3" /> Restore</Button>}
                  </span>
                </div>
                {expanded && (
                  <div className="mt-2 space-y-1 rounded-md bg-muted/40 p-3 text-sm">
                    {v.subject && <p className="font-medium">{v.subject}</p>}
                    <p className="whitespace-pre-wrap">{v.message}</p>
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}
      <AlertDialog open={!!target} onOpenChange={(o) => !o && setTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Restore version {target?.version}?</AlertDialogTitle>
            <AlertDialogDescription>
              The text of version {target?.version} becomes the current text, saved as a new version. Campaigns that already copied this template keep the text they have.
              {dirty ? " Changes you have not saved in the editor will be replaced." : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={restore.isPending} onClick={(e) => { e.preventDefault(); if (target) restore.mutate(target); }}>Restore</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
