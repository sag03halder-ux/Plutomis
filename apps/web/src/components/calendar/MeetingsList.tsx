"use client";

import { useState } from "react";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { AlertCircleIcon, CalendarCheckIcon, CalendarClockIcon, CheckCircle2Icon, Loader2Icon, VideoIcon, VideoOffIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/contexts/AuthContext";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useWorkspaceRole } from "@/hooks/useCrm";
import { useWorkspaceMembers } from "@/hooks/useWorkspaceMembers";
import { bookingApi, type Booking, type BookingListParams } from "@/lib/api/booking-api";
import { formatInstant, formatTimeRange, localDateOf, formatDayLong } from "@/lib/calendar-time";
import { inviteState, meetingLink, needsOutcome, reasonText } from "@/lib/calendar-view";
import { queryKeys } from "@/lib/query";
import { cn } from "@/lib/utils";
import { CancelDialog, OutcomeDialog, RescheduleDialog } from "./ActionDialogs";
import { FOCUS_RING, InviteChip, StatusChip } from "./calendar-ui";

export type MeetingsTab = "upcoming" | "past" | "needs_outcome" | "needs_attention";

export const MEETING_TABS: { value: MeetingsTab; label: string }[] = [
  { value: "upcoming", label: "Upcoming" },
  { value: "needs_outcome", label: "Needs outcome" },
  { value: "needs_attention", label: "Needs attention" },
  { value: "past", label: "Past" },
];

const PARAMS: Record<MeetingsTab, BookingListParams> = {
  upcoming: { range: "upcoming" },
  past: { range: "past" },
  needs_outcome: { range: "needs_outcome" },
  needs_attention: { range: "all", status: "needs_attention" },
};

const EMPTY: Record<MeetingsTab, { title: string; text: string }> = {
  upcoming: { title: "No upcoming meetings", text: "Booked meetings appear here. Interested replies, booking pages and the New meeting button all end up in this list." },
  past: { title: "No past meetings yet", text: "Meetings that already took place are listed here." },
  needs_outcome: { title: "Nothing needs an outcome", text: "When a meeting is over and you have not said how it went, it shows up here so the funnel stays honest." },
  needs_attention: { title: "Nothing needs attention", text: "A meeting lands here when it could not finish booking, for example when the calendar connection needs to be renewed." },
};

interface Props {
  tab: MeetingsTab;
  onTab: (t: MeetingsTab) => void;
  viewerTz: string;
  hostZones: Map<string, string>;
  typeName: (id: string) => string;
  hostFilter: string;
  onOpen: (b: Booking) => void;
}

export function MeetingsList({ tab, onTab, viewerTz, hostZones, typeName, hostFilter, onOpen }: Props) {
  const { workspaceId } = useWorkspace();
  const { user } = useAuth();
  const { role } = useWorkspaceRole();
  const { data: members } = useWorkspaceMembers();
  const names = new Map((members ?? []).map((m) => [m.user_id, m.name]));
  const params = { ...PARAMS[tab], ...(hostFilter !== "all" ? { host_user_id: hostFilter } : {}) };
  const q = useInfiniteQuery({
    queryKey: queryKeys.booking.list(workspaceId, params),
    enabled: !!workspaceId,
    retry: false,
    placeholderData: keepPreviousData,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => bookingApi.listBookings({ ...params, limit: 25, cursor: pageParam }, signal),
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const rows = q.data?.pages.flatMap((p) => p.bookings) ?? [];
  const [dialog, setDialog] = useState<{ kind: "reschedule" | "cancel" | "outcome"; booking: Booking } | null>(null);
  const isAdmin = role === null || role === "owner" || role === "admin";
  const canAct = (b: Booking) => role !== "viewer" && (isAdmin || b.host_user_id === user?.id || b.created_by.id === user?.id);

  // group by the local day so a long list has landmarks
  const groups: { date: string; items: Booking[] }[] = [];
  for (const b of rows) {
    const d = localDateOf(Date.parse(b.starts_at), viewerTz);
    const last = groups[groups.length - 1];
    if (last && last.date === d) last.items.push(b);
    else groups.push({ date: d, items: [b] });
  }

  return (
    <div className="space-y-4">
      <div role="tablist" aria-label="Meeting lists" className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1">
        {MEETING_TABS.map((t) => {
          const active = t.value === tab;
          return (
            <button
              key={t.value}
              role="tab"
              aria-selected={active}
              onClick={() => onTab(t.value)}
              className={cn("shrink-0 rounded-full border px-3 py-1 text-sm transition-colors", FOCUS_RING, active ? "border-primary bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:bg-muted hover:text-foreground")}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      {q.isPending ? (
        <div className="space-y-2" aria-busy="true" aria-label="Loading meetings">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-16 w-full" />)}</div>
      ) : q.isError ? (
        <Alert variant="destructive">
          <AlertCircleIcon className="size-4" />
          <AlertTitle>We could not load your meetings</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-3">
            {(q.error as Error).message}
            <Button size="sm" variant="outline" onClick={() => void q.refetch()}>Try again</Button>
          </AlertDescription>
        </Alert>
      ) : rows.length === 0 ? (
        <Empty className="border border-dashed">
          <EmptyHeader>
            <EmptyMedia variant="icon">{tab === "needs_outcome" ? <CheckCircle2Icon /> : <CalendarCheckIcon />}</EmptyMedia>
            <EmptyTitle>{EMPTY[tab].title}</EmptyTitle>
            <EmptyDescription>{EMPTY[tab].text}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="space-y-5">
          {groups.map((g) => (
            <section key={g.date} aria-label={formatDayLong(g.date)} className="space-y-2">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{formatDayLong(g.date)}</h2>
              <ul className="divide-y overflow-hidden rounded-xl border bg-card">
                {g.items.map((b) => {
                  const start = Date.parse(b.starts_at);
                  const hostTz = hostZones.get(b.host_user_id);
                  const due = needsOutcome(b, Date.now());
                  const open = b.status === "pending" || b.status === "confirmed" || b.status === "needs_attention";
                  const link = meetingLink(b);
                  const invite = open ? inviteState(b) : null;
                  return (
                    <li key={b.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                      <button type="button" onClick={() => onOpen(b)} className={cn("flex min-w-0 flex-1 basis-60 flex-col items-start rounded-md text-left", FOCUS_RING)} aria-label={`${b.attendee.name}, ${formatInstant(start, viewerTz)}. Open details`}>
                        <span className="flex w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="min-w-0 truncate text-sm font-medium">{b.attendee.name}</span>
                          <StatusChip status={b.status} />
                          {invite && invite.kind !== "no_invite" && <InviteChip invite={invite} />}
                          {due && <span className="shrink-0 rounded-full bg-amber-500/10 px-2 py-0.5 text-xs font-medium text-amber-700 ring-1 ring-inset ring-amber-500/25 dark:text-amber-300">Outcome needed</span>}
                        </span>
                        <span className="mt-0.5 text-sm tabular-nums text-muted-foreground">{formatTimeRange(start, Date.parse(b.ends_at), viewerTz)}</span>
                        <span className="text-xs text-muted-foreground">
                          {typeName(b.meeting_type_id)} with {names.get(b.host_user_id) ?? "the host"}
                          {hostTz && hostTz !== viewerTz ? `, host's time ${formatInstant(start, hostTz)}` : ""}
                        </span>
                        {(link.kind === "missing" || link.kind === "missing_no_calendar") && <span className="mt-0.5 inline-flex items-center gap-1 text-xs text-amber-700 dark:text-amber-300"><VideoOffIcon className="size-3" aria-hidden /> No meeting link. Open the meeting to see why.</span>}
                        {b.status === "needs_attention" && b.status_reason && <span className="mt-0.5 text-xs text-amber-700 dark:text-amber-300">{reasonText(b.status_reason)}</span>}
                      </button>
                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        {link.kind === "link" && open && (
                          <Button asChild size="sm" variant="ghost"><a href={link.url} target="_blank" rel="noopener noreferrer" aria-label={`Join the meeting with ${b.attendee.name}`}><VideoIcon /> Join</a></Button>
                        )}
                        {canAct(b) && due && <Button size="sm" onClick={() => setDialog({ kind: "outcome", booking: b })}>Mark outcome</Button>}
                        {canAct(b) && (b.status === "confirmed" || b.status === "needs_attention") && start > Date.now() && (
                          <Button size="sm" variant="outline" onClick={() => setDialog({ kind: "reschedule", booking: b })}><CalendarClockIcon /> Reschedule</Button>
                        )}
                        {canAct(b) && open && start > Date.now() && (
                          <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={() => setDialog({ kind: "cancel", booking: b })}>Cancel</Button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
          {q.hasNextPage && (
            <div className="flex justify-center">
              <Button variant="outline" size="sm" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
                {q.isFetchingNextPage && <Loader2Icon className="animate-spin" />} Load more
              </Button>
            </div>
          )}
        </div>
      )}

      {dialog && (
        <>
          <RescheduleDialog booking={dialog.booking} hostTz={hostZones.get(dialog.booking.host_user_id) ?? null} viewerTz={viewerTz} open={dialog.kind === "reschedule"} onOpenChange={(o) => !o && setDialog(null)} />
          <CancelDialog booking={dialog.booking} open={dialog.kind === "cancel"} onOpenChange={(o) => !o && setDialog(null)} />
          <OutcomeDialog booking={dialog.booking} open={dialog.kind === "outcome"} onOpenChange={(o) => !o && setDialog(null)} />
        </>
      )}
    </div>
  );
}
