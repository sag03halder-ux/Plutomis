/**
 * History (Bot page, Advanced): every save is kept as a version that cannot be edited. Restoring an older version makes it live again at once
 * and is itself kept as a new version, so nothing is ever lost. There is no separate publish step.
 */
import { useState } from "react";
import { HistoryIcon, RotateCcwIcon } from "lucide-react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { useBotVersions, type useBotActions } from "@/hooks/useBot";
import { useWorkspaceMembers } from "@/hooks/useWorkspaceMembers";
import type { ConfigView } from "@/lib/api/bot-api";
import { Section } from "./BotBits";

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "");

export function VersionsPanel(props: {
  campaignId: string | null;
  /** the bot as saved (kept for callers; the list reads the history itself) */
  config: ConfigView | undefined;
  actions: ReturnType<typeof useBotActions>;
  canEdit: boolean;
  /** local edits that are not saved yet: a restore replaces them */
  unsavedChanges: number;
}) {
  const versions = useBotVersions(props.campaignId);
  const members = useWorkspaceMembers();
  const [confirm, setConfirm] = useState<number | null>(null);
  const nameOf = (id: string | null) => (id ? members.data?.find((m) => m.user_id === id)?.name ?? "A teammate" : "System");

  return (
    <div className="space-y-6">
      <Section title="History" description="Every save is kept here as it was. Restore one to make it live again.">
        {versions.isPending ? (
          <div className="space-y-2"><Skeleton className="h-14 w-full" /><Skeleton className="h-14 w-full" /></div>
        ) : versions.isError ? (
          <p role="alert" className="text-sm text-destructive">We could not load the version history. <button className="underline" onClick={() => versions.refetch()}>Try again</button></p>
        ) : versions.data.versions.length === 0 ? (
          <Empty className="border border-dashed py-8">
            <EmptyHeader>
              <EmptyMedia variant="icon"><HistoryIcon /></EmptyMedia>
              <EmptyTitle>Nothing saved yet</EmptyTitle>
              <EmptyDescription>Each time you save, the settings are kept here.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ul className="divide-y rounded-lg border">
            {versions.data.versions.map((v) => (
              <li key={v.version} className="flex flex-wrap items-center gap-3 px-3 py-3">
                <div className="min-w-0 flex-1 basis-56">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    Version {v.version}
                    {v.is_current && <Badge variant="secondary">Live</Badge>}
                    {v.restored_from_version !== null && <Badge variant="outline">Restored from {v.restored_from_version}</Badge>}
                  </p>
                  <p className="text-sm text-muted-foreground">{v.note || "No note"}</p>
                  <p className="text-xs text-muted-foreground">{nameOf(v.published_by)}, {when(v.published_at)}</p>
                  {v.disclosure_mode_by && <p className="text-xs text-muted-foreground">AI disclosure last changed by {nameOf(v.disclosure_mode_by)}, {when(v.disclosure_mode_at)}</p>}
                </div>
                {props.canEdit && !v.is_current && (
                  <Button type="button" variant="outline" size="sm" onClick={() => setConfirm(v.version)}>
                    <RotateCcwIcon /> Restore
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <AlertDialog open={confirm !== null} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Restore version {confirm}?</AlertDialogTitle>
            <AlertDialogDescription>
              The settings of version {confirm} become live now. Your current settings stay in the history. Knowledge sources are not part of a version and stay as they are.
              {props.unsavedChanges > 0 ? " Your unsaved edits on screen will be lost." : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const v = confirm!;
                props.actions.restore.mutate(v);
                setConfirm(null);
              }}
            >
              Restore
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
