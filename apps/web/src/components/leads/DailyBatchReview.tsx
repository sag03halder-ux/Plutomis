import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ds/EmptyState";
import { Checkbox } from "@/components/ui/checkbox";
import { StatusBadge } from "@/components/ds/StatusBadge";
import { leadsApi } from "@/lib/api/leads-api";
import { INTENT_LABEL, latestBatch } from "@/lib/dailyLeads";
import { intentTone } from "@/components/leads/lead-tones";
import LeadAvatar from "@/components/leads/LeadAvatar";
import { cn } from "@/lib/utils";

interface DailyBatchReviewProps {
  leadSheetId: string;
  workspaceId: string | null | undefined;
  /** Bumps when something changed elsewhere (a run finished), so the list reloads. */
  refreshKey: number;
  onChanged: () => void;
}

/** The newest day's leads, with a way to remove the ones the user does not want before the sheet goes into a campaign. */
export default function DailyBatchReview({ leadSheetId, workspaceId, refreshKey, onChanged }: DailyBatchReviewProps) {
  const [leads, setLeads] = useState<any[] | null>(null);
  const [date, setDate] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [removing, setRemoving] = useState(false);
  // set when the list could not be loaded: that is not "no leads are waiting", and it must not be shown as such
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!workspaceId) return;
    const { data, error } = await leadsApi.listPage({ workspaceId, leadSheetId, status: "pending", orderBy: "recent", limit: 60 });
    if (error || !data) {
      setLoadError(error?.message || "The list did not answer");
      return;
    }
    setLoadError(null);
    const batch = latestBatch((data?.leads ?? []) as any[]);
    setLeads(batch.leads);
    setDate(batch.date);
    setSelected(new Set());
  }, [workspaceId, leadSheetId]);

  useEffect(() => { void load(); }, [load, refreshKey]);

  const toggle = (id: string) => setSelected((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });

  const remove = async () => {
    if (!selected.size) return;
    setRemoving(true);
    const { error } = await leadsApi.bulkAction({ lead_sheet_id: leadSheetId, action: "ignore", lead_ids: [...selected] });
    setRemoving(false);
    if (error) {
      toast.error("Could not remove", { description: error.message });
      return;
    }
    toast.success(`Removed ${selected.size}. They are ignored and will not be contacted`);
    await load();
    onChanged();
  };

  if (loadError && leads === null) {
    return <EmptyState variant="error" title="Could not load the leads waiting for review" description={loadError} action={{ label: "Try again", onClick: () => void load() }} />;
  }
  if (leads === null) return null;
  if (leads.length === 0) {
    return (
      <p className="rounded-xl border border-dashed p-5 text-center text-sm text-muted-foreground">No leads are waiting for review. New ones appear after the next run.</p>
    );
  }

  return (
    <section aria-labelledby="daily-review-title" className="space-y-3">
      {loadError && (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>Could not refresh this list, so it may be out of date: {loadError}</span>
            <Button type="button" variant="outline" size="sm" onClick={() => void load()}>Try again</Button>
          </AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 id="daily-review-title" className="text-sm font-semibold">Waiting for your review{date ? `, added ${date}` : ""} ({leads.length})</h4>
        <Button variant="outline" size="sm" onClick={remove} disabled={!selected.size || removing} className="max-sm:h-11">
          {removing ? <><Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />Removing...</> : `Remove selected${selected.size ? ` (${selected.size})` : ""}`}
        </Button>
      </div>
      <ul className="divide-y overflow-hidden rounded-xl border bg-card">
        {leads.map((l) => (
          <li key={l.id}>
            <label className={cn("flex min-h-14 cursor-pointer items-start gap-3 px-3 py-3 text-sm transition-colors hover:bg-accent/50 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-inset has-[:focus-visible]:ring-ring max-sm:min-h-16", selected.has(l.id) && "bg-primary/5")}>
              <Checkbox className="mt-3" checked={selected.has(l.id)} onCheckedChange={() => toggle(l.id)} aria-label={`Select ${l.name}`} />
              <LeadAvatar name={l.name || "Unknown"} src={l.profile_picture_url} className="size-9" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="font-medium">{l.name}</span>
                  {l.current_company && <span className="text-muted-foreground">{l.current_company}</span>}
                  {l.intent_level && <StatusBadge tone={intentTone(l.intent_level)}>{INTENT_LABEL[l.intent_level] ?? l.intent_level}</StatusBadge>}
                </div>
                {l.headline && <div className="truncate text-muted-foreground">{l.headline}</div>}
                {l.signal_summary && <div className="text-xs text-muted-foreground">{l.signal_summary}</div>}
              </div>
            </label>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">Reviewing is optional. Removed people are ignored; everyone else goes into a running campaign that uses this sheet automatically. If nothing uses them, new people stop arriving once too many are waiting.</p>
    </section>
  );
}
