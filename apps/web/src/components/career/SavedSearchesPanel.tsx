import { useState } from "react";
import { BellIcon, PlayIcon, SearchIcon, Trash2Icon } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog, EmptyState, StatusBadge } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { SavedSearch } from "@/lib/api/career-api";
import { alertStatusText, relativeDay } from "./career-format";
import { useDeleteSearch, usePatchSearch, useSearches } from "./career-hooks";
import { CardsSkeleton, CareerError, CareerNotice } from "./CareerStates";

/** The person's saved searches: run one again, turn its daily alert on or off, delete it. */
export function SavedSearchesPanel({ onRun, canWrite }: { onRun: (s: SavedSearch) => void; canWrite: boolean }) {
  const q = useSearches();
  const patch = usePatchSearch();
  const del = useDeleteSearch();
  const [deleting, setDeleting] = useState<SavedSearch | null>(null);
  if (q.isError) return <CareerError error={q.error} what="your saved searches" onRetry={() => q.refetch()} />;
  if (q.isLoading) return <CardsSkeleton label="Loading your saved searches" count={2} />;
  const items = q.data?.items ?? [];
  if (!items.length) {
    return <EmptyState icon={SearchIcon} title="No saved searches yet" description="Run a search, then press Save this search. A saved search can check LinkedIn once a day for new jobs." className="rounded-xl py-12" />;
  }
  return (
    <div className="space-y-3">
      <CareerNotice error={patch.error ?? del.error} onDismiss={() => { patch.reset(); del.reset(); }} />
      <ul className="space-y-3">
        {items.map((s) => {
          const st = alertStatusText(s.alert_last_status, s.alert_last_new);
          return (
            <li key={s.id} className="flex flex-col gap-3 rounded-xl border bg-card p-4 md:flex-row md:items-center" data-testid="saved-search">
              <div className="min-w-0 flex-1 space-y-1">
                <p className="truncate font-medium">{s.name}</p>
                <p className="line-clamp-2 break-words text-sm text-muted-foreground">{s.summary}</p>
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  {s.alert_enabled && <StatusBadge tone="success" dot={false} className="gap-1"><BellIcon className="size-3" aria-hidden /> Alert on</StatusBadge>}
                  {st && <StatusBadge tone={st.tone} className="h-auto min-h-5 whitespace-normal py-0.5">{st.text}</StatusBadge>}
                  {s.alert_last_run_at && <span>Checked {relativeDay(s.alert_last_run_at)}</span>}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-2">
                  <Switch
                    id={`alert-${s.id}`}
                    checked={s.alert_enabled}
                    disabled={!canWrite || patch.isPending}
                    onCheckedChange={(c) => patch.mutate({ id: s.id, alert_enabled: c }, { onSuccess: () => toast.success(c ? "Daily alert on" : "Daily alert off") })}
                  />
                  <Label htmlFor={`alert-${s.id}`} className="text-sm font-normal">Daily alert</Label>
                </div>
                <Button size="sm" variant="outline" onClick={() => onRun(s)} className="gap-1 max-sm:h-11"><PlayIcon className="size-3.5" aria-hidden /> Run now</Button>
                {canWrite && (
                  <Button size="icon" variant="ghost" onClick={() => setDeleting(s)} aria-label={`Delete the saved search ${s.name}`} className="size-8 max-sm:size-11"><Trash2Icon className="size-4" aria-hidden /></Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title="Delete this saved search?"
        description={deleting ? `${deleting.name}. Its daily alert stops too. Jobs already in your tracker stay.` : undefined}
        confirmLabel="Delete"
        destructive
        onConfirm={async () => { if (deleting) await del.mutateAsync(deleting.id); setDeleting(null); }}
      />
    </div>
  );
}
