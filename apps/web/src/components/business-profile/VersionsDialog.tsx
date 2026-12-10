"use client";

import { useState } from "react";
import { formatDistanceToNow } from "date-fns";
import { HistoryIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { ConfirmDialog } from "@/components/ds";
import { ApiError } from "@/lib/api/http";
import { restoreProfileVersion, type ProfileView } from "@/lib/api/business-profile-api";
import { useProfileVersions, useSetProfileView } from "@/hooks/useBusinessProfile";

/** Every save of the workspace profile is kept as a version (who, when, a note). An admin can restore one: the restore is itself a new version. */
export function VersionsDialog({ open, onOpenChange, revision, canRestore, onRestored }: { open: boolean; onOpenChange: (o: boolean) => void; revision: number; canRestore: boolean; onRestored: (v: ProfileView) => void }) {
  const q = useProfileVersions(open);
  const setView = useSetProfileView();
  const [target, setTarget] = useState<number | null>(null);
  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><HistoryIcon className="size-4" /> Version history</DialogTitle>
            <DialogDescription>Every save is kept. Voices of individual people are not part of a version.</DialogDescription>
          </DialogHeader>
          {q.isPending ? (
            <div className="space-y-2"><Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" /></div>
          ) : q.isError ? (
            <p role="alert" className="text-sm text-destructive">Could not load the history. <button className="underline" onClick={() => q.refetch()}>Try again</button></p>
          ) : q.data.length === 0 ? (
            <p className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">No saved versions yet. The first save creates one.</p>
          ) : (
            <ul className="max-h-[50vh] divide-y overflow-auto rounded-lg border">
              {q.data.map((v) => (
                <li key={v.version} className="flex items-center justify-between gap-3 px-3 py-2.5 text-sm">
                  <div className="min-w-0">
                    <p className="font-medium">Version {v.version}{v.version === revision && <span className="ml-2 rounded bg-primary/10 px-1.5 py-0.5 text-xs font-medium text-primary">Current</span>}</p>
                    <p className="truncate text-xs text-muted-foreground">{v.note || "Saved"} · {v.created_at ? formatDistanceToNow(new Date(v.created_at), { addSuffix: true }) : ""}</p>
                  </div>
                  {canRestore && v.version !== revision && (
                    <Button type="button" size="sm" variant="outline" onClick={() => setTarget(v.version)}>Restore</Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={target !== null}
        onOpenChange={(o) => !o && setTarget(null)}
        title={`Restore version ${target}?`}
        description="The profile goes back to how it was then, and this becomes a new version. Content automation and the bots follow it."
        confirmLabel="Restore"
        onConfirm={async () => {
          try {
            const out = await restoreProfileVersion(target!, revision);
            setView(out.view);
            onRestored(out.view);
            toast.success(`Restored version ${target}`);
            setTarget(null);
            onOpenChange(false);
          } catch (err) {
            toast.error(err instanceof ApiError && err.status === 409 ? "The profile changed while this was open. Close it and try again." : err instanceof Error ? err.message : "Could not restore");
            throw err;
          }
        }}
      />
    </>
  );
}
