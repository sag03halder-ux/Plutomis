"use client";

/**
 * Meeting notes: the transcripts and summaries of recorded calls (from the browser extension or an upload), linked to the booked meeting and the
 * lead. /meeting-notes is the list, /meeting-notes/:id one note.
 */
import { useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { MicIcon, SettingsIcon, UploadIcon } from "lucide-react";
import { subDays, startOfMonth } from "date-fns";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { DataTable, EmptyState, FilterBar, PageContainer, PageHeader, type DataTableColumn, type FilterValues } from "@/components/ds";
import { NoteDetail } from "@/components/meeting-notes/NoteDetail";
import { NoteStatus, SuggestedOutcomeChip, formatMinutes } from "@/components/meeting-notes/notes-ui";
import { UploadNoteDialog } from "@/components/meeting-notes/UploadNoteDialog";
import { useMeetingNotesList, useMeetingNotesSettings, useRetryNote } from "@/hooks/useMeetingNotes";
import { useViewerTimeZone } from "@/hooks/useBooking";
import { useWorkspaceRole } from "@/hooks/useCrm";
import { formatInstant } from "@/lib/calendar-time";
import { noteErrorText, type ListParams, type NoteListItem, type NoteState } from "@/lib/api/meeting-notes-api";

const STATUS_OPTIONS = [
  { value: "ready", label: "Ready" },
  { value: "processing", label: "Processing" },
  { value: "failed", label: "Failed" },
];
const DATE_OPTIONS = [
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "month", label: "This month" },
];

function dateRange(v: string | undefined): { from?: string } {
  const now = new Date();
  if (v === "7d") return { from: subDays(now, 7).toISOString() };
  if (v === "30d") return { from: subDays(now, 30).toISOString() };
  if (v === "month") return { from: startOfMonth(now).toISOString() };
  return {};
}

export default function MeetingNotesPage() {
  const { id } = useParams();
  if (id) return <NoteDetail id={id} />;
  return <NotesList />;
}

function NotesList() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const [tz] = useViewerTimeZone();
  const { canWrite } = useWorkspaceRole();
  const [upload, setUpload] = useState(false);
  const retry = useRetryNote();
  const settings = useMeetingNotesSettings();

  const q = params.get("q") ?? "";
  const status = params.get("status") ?? undefined;
  const date = params.get("date") ?? undefined;
  const leadId = params.get("lead_id") ?? undefined;
  const set = (patch: Record<string, string | undefined>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) (v ? next.set(k, v) : next.delete(k));
    setParams(next, { replace: true });
  };

  const request: ListParams = useMemo(() => ({ q: q || undefined, state: status as NoteState | undefined, lead_id: leadId, ...dateRange(date), limit: 50 }), [q, status, date, leadId]);
  const list = useMeetingNotesList(request);
  // the lead filter offers the leads that have notes (from the unfiltered list, which is cached anyway)
  const all = useMeetingNotesList({ limit: 100 });
  const leadOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const n of all.data?.notes ?? []) if (n.lead) seen.set(n.lead.id, n.lead.name ?? "Lead");
    if (leadId && !seen.has(leadId)) seen.set(leadId, list.data?.notes[0]?.lead?.name ?? "This lead");
    return [...seen].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label));
  }, [all.data, leadId, list.data]);

  const filtering = !!(q || status || date || leadId);
  const rows = list.data?.notes ?? [];
  const usage = settings.data?.usage;

  const columns: DataTableColumn<NoteListItem>[] = [
    {
      id: "title",
      header: "Call",
      primary: true,
      cell: (n) => (
        <div className="min-w-0">
          <Link to={`/meeting-notes/${n.id}`} className="block truncate font-medium hover:underline">{n.title}</Link>
          {n.state === "ready" && n.excerpt ? <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">{n.excerpt}</p> : n.state === "failed" ? <p className="mt-0.5 line-clamp-1 text-xs text-destructive">{noteErrorText(n.error?.code, n.error?.message)}</p> : null}
        </div>
      ),
    },
    { id: "lead", header: "Lead", label: "Lead", cell: (n) => (n.lead ? <span className="truncate">{n.lead.name ?? "Lead"}</span> : <span className="text-muted-foreground">Not linked</span>) },
    {
      id: "when",
      header: "Date",
      label: "Date",
      cell: (n) => (
        <div className="whitespace-nowrap tabular-nums">
          <p>{n.started_at ? formatInstant(Date.parse(n.started_at), tz, { withZone: false }) : ""}</p>
          <p className="text-xs text-muted-foreground">{[formatMinutes(n.duration_ms), n.source === "upload" ? "Upload" : n.platform === "zoom" ? "Zoom" : n.platform === "meet" ? "Meet" : ""].filter(Boolean).join(" · ")}</p>
        </div>
      ),
    },
    {
      id: "status",
      header: "Status",
      label: "Status",
      cell: (n) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <NoteStatus note={n} />
          {n.state === "failed" && n.can_retry && canWrite && <Button size="sm" variant="outline" className="h-6 px-2 text-xs" disabled={retry.isPending} onClick={(e) => { e.stopPropagation(); retry.mutate(n.id); }}>Retry</Button>}
        </div>
      ),
    },
    { id: "outcome", header: "Suggests", label: "Suggests", hideOnCard: true, cell: (n) => (n.state === "ready" && n.suggested_outcome && n.suggested_outcome !== "unknown" ? <SuggestedOutcomeChip outcome={n.suggested_outcome} /> : <span className="text-muted-foreground">-</span>) },
  ];

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Meeting notes"
        description="Transcripts, summaries and action items from your recorded sales calls."
        actions={
          <>
            <Button asChild variant="outline" size="sm"><Link to="/settings?tab=meeting-notes"><SettingsIcon /> Set up the extension</Link></Button>
            {canWrite && <Button size="sm" onClick={() => setUpload(true)}><UploadIcon /> Upload a recording</Button>}
          </>
        }
      />

      {usage && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-lg border px-4 py-3" data-testid="usage-strip">
          <p className="text-sm tabular-nums"><span className="font-medium">{usage.used_minutes}</span> of {usage.cap_minutes} minutes used this month</p>
          <Progress value={usage.cap_minutes > 0 ? Math.min(100, (usage.used_minutes / usage.cap_minutes) * 100) : 100} className="h-1.5 w-40 max-w-full" aria-label="Minutes used this month" />
          {usage.used_minutes >= usage.cap_minutes && <p className="text-sm text-danger-fg" role="alert">Limit reached. New recordings are refused until next month or until an admin raises it.</p>}
        </div>
      )}

      <div className="space-y-3">
        <FilterBar
          search={q}
          onSearchChange={(v) => set({ q: v || undefined })}
          searchPlaceholder="Search calls, summaries and people"
          searchLabel="Search meeting notes"
          filters={[
            { key: "status", label: "Status", options: STATUS_OPTIONS },
            { key: "date", label: "Date", options: DATE_OPTIONS },
            ...(leadOptions.length ? [{ key: "lead_id", label: "Lead", options: leadOptions }] : []),
          ]}
          values={{ status, date, lead_id: leadId } as FilterValues}
          onChange={(v) => set({ status: v.status as string | undefined, date: v.date as string | undefined, lead_id: v.lead_id as string | undefined })}
        />
        <DataTable
          caption="Meeting notes"
          columns={columns}
          rows={rows}
          getRowId={(n) => n.id}
          loading={list.isPending}
          error={list.isError ? (list.error as Error).message : null}
          onRetry={() => void list.refetch()}
          onRowClick={(n) => navigate(`/meeting-notes/${n.id}`)}
          empty={
            filtering ? (
              <EmptyState variant="no-results" title="No notes match" description="Try a different search or clear the filters." action={{ label: "Clear filters", onClick: () => setParams(new URLSearchParams(), { replace: true }) }} />
            ) : (
              <EmptyState
                icon={MicIcon}
                title="No meeting notes yet"
                description="Book a meeting, open the call in Chrome or Edge and record it with the extension. The transcript and summary show up here and on the meeting. Or upload a recording you already have."
                action={{ label: "Set up the extension", href: "/settings?tab=meeting-notes" }}
                secondary={canWrite ? { label: "Upload a recording", onClick: () => setUpload(true) } : undefined}
              />
            )
          }
          footer={list.data?.next_cursor ? <p className="text-sm text-muted-foreground">Showing the latest {rows.length} calls. Narrow the search to see older ones.</p> : undefined}
        />
      </div>
      <UploadNoteDialog open={upload} onOpenChange={setUpload} />
    </PageContainer>
  );
}
