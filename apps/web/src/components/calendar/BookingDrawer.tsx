"use client";

import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangleIcon, CalendarClockIcon, CheckCircle2Icon, CopyIcon, ExternalLinkIcon, LinkIcon, Loader2Icon, MailCheckIcon, MailWarningIcon, UserRoundIcon, VideoIcon, VideoOffIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useBookingDetail, useHostPage, useInvalidateBooking } from "@/hooks/useBooking";
import { useWorkspaceRole } from "@/hooks/useCrm";
import { useWorkspaceMembers } from "@/hooks/useWorkspaceMembers";
import { bookingApi, bookingErrorMessage, type Booking, type BookingEvent } from "@/lib/api/booking-api";
import { leadsApi } from "@/lib/api/leads-api";
import { LOCATION_LABELS, SOURCE_LABELS, meetingLink, inviteState, needsOutcome, reasonText, statusMeta } from "@/lib/calendar-view";
import { formatInstant } from "@/lib/calendar-time";
import { cn } from "@/lib/utils";
import { CancelDialog, OutcomeDialog, RescheduleDialog } from "./ActionDialogs";
import { NotesPanel } from "@/components/meeting-notes/NotesPanel";
import { InviteChip, StatusChip, TimeInZones } from "./calendar-ui";
import { leadFacts, outreachLeadLink } from "./lead-link";

const EVENT_LABELS: Record<string, string> = {
  created: "Booked",
  confirmed: "Confirmed",
  rescheduled: "Moved to a new time",
  cancelled: "Cancelled",
  needs_attention: "Needs attention",
  outcome: "Outcome recorded",
  completed: "Marked as held",
  no_show: "Marked as no show",
  patched: "Details edited",
  external_synced: "Written to Google Calendar",
  external_failed: "Google Calendar update failed",
  reconciled: "Checked against Google Calendar",
};

const ACTOR_LABELS: Record<string, string> = { user: "A team member", agent: "Pluto", contact: "The attendee", system: "The system" };

function eventLine(e: BookingEvent, members: Map<string, string>): string {
  const label = EVENT_LABELS[e.type] ?? e.type.replace(/_/g, " ");
  const who = e.actor_type === "user" && e.actor_id ? members.get(e.actor_id) ?? ACTOR_LABELS.user : ACTOR_LABELS[e.actor_type] ?? "";
  return who ? `${label} by ${who}` : label;
}

interface Props {
  booking: Booking | null;
  viewerTz: string;
  hostZones: Map<string, string>;
  typeName: (id: string) => string;
  onClose: () => void;
}

export function BookingDrawer({ booking, viewerTz, hostZones, typeName, onClose }: Props) {
  return (
    <Sheet open={!!booking} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-lg" aria-describedby="booking-drawer-desc">
        {booking && <DrawerBody key={booking.id} initial={booking} viewerTz={viewerTz} hostZones={hostZones} typeName={typeName} onClose={onClose} />}
      </SheetContent>
    </Sheet>
  );
}

function DrawerBody({ initial, viewerTz, hostZones, typeName, onClose }: Omit<Props, "booking"> & { initial: Booking }) {
  const { workspaceId } = useWorkspace();
  const { user } = useAuth();
  const { role } = useWorkspaceRole();
  const { data: members } = useWorkspaceMembers();
  const detail = useBookingDetail(initial.id);
  const invalidate = useInvalidateBooking();
  const ownPage = useHostPage();
  const [dialog, setDialog] = useState<"reschedule" | "cancel" | "outcome" | null>(null);

  // the detail is newer than the list row once it has loaded (an action just changed it)
  const b: Booking = detail.data?.booking ?? initial;
  const memberNames = useMemo(() => new Map((members ?? []).map((m) => [m.user_id, m.name])), [members]);
  const hostName = memberNames.get(b.host_user_id) ?? "the host";
  const hostTz = hostZones.get(b.host_user_id) ?? null;
  const start = Date.parse(b.starts_at);
  const end = Date.parse(b.ends_at);

  const isAdmin = role === null || role === "owner" || role === "admin";
  const canAct = role !== "viewer" && (isAdmin || b.host_user_id === user?.id || b.created_by.id === user?.id);
  const open = b.status === "pending" || b.status === "confirmed" || b.status === "needs_attention";
  const link = meetingLink(b);
  const invite = inviteState(b);
  const canMove = b.status === "confirmed" || b.status === "needs_attention";
  // an outcome is for a meeting that has started (the API refuses held and no show before that)
  const canOutcome = ["confirmed", "needs_attention", "completed", "no_show"].includes(b.status) && start <= Date.now();
  const outcomeDue = needsOutcome(b, Date.now());

  const lead = useQuery({
    queryKey: ["booking", workspaceId, "lead-facts", b.lead_id],
    enabled: !!workspaceId && !!b.lead_id,
    retry: false,
    queryFn: async () => {
      const { data } = await leadsApi.get(b.lead_id as string, workspaceId!);
      return leadFacts(data as Record<string, any> | null);
    },
  });
  const leadName = lead.data?.name ?? b.attendee.name;
  const leadLink = outreachLeadLink(b, leadName);

  const copyLink = useMutation({
    mutationFn: async () => {
      if (b.lead_id) {
        const { link } = await bookingApi.createLink({ meeting_type_id: b.meeting_type_id, lead_id: b.lead_id, attendee_email: b.attendee.email_confirmed ? b.attendee.email : undefined });
        return { url: `${window.location.origin}${link.path}`, kind: "lead" as const };
      }
      const page = ownPage.data?.page;
      if (page?.is_enabled && b.host_user_id === user?.id) return { url: `${window.location.origin}${page.path}`, kind: "page" as const };
      throw new Error("This meeting has no lead. Turn on your booking page under Settings, then copy its link there.");
    },
    onSuccess: async ({ url, kind }) => {
      try {
        await navigator.clipboard.writeText(url);
        toast.success(kind === "lead" ? "Link copied. It works once, for this lead, for 7 days." : "Booking page link copied");
      } catch {
        toast.message("Copy this link", { description: url });
      }
    },
    onError: (e: Error) => toast.error(bookingErrorMessage(e)),
  });

  return (
    <>
      <SheetHeader className="shrink-0 space-y-2 border-b px-5 pb-4 pt-5 pr-12 text-left">
        <div className="flex flex-wrap items-center gap-2">
          <StatusChip status={b.status} />
          {outcomeDue && <span className="rounded-full bg-amber-500/10 px-2.5 py-0.5 text-xs font-medium text-amber-700 ring-1 ring-inset ring-amber-500/25 dark:text-amber-300">Outcome needed</span>}
        </div>
        {statusMeta(b.status).hint && <p className="text-xs text-muted-foreground">{statusMeta(b.status).hint}</p>}
        <SheetTitle className="text-xl">{b.attendee.name}</SheetTitle>
        <SheetDescription id="booking-drawer-desc">
          {typeName(b.meeting_type_id)} with {hostName}
        </SheetDescription>
      </SheetHeader>

      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 py-5">
        {(b.status === "needs_attention" || b.status_reason) && (
          <Alert className="border-amber-500/40 bg-amber-500/5">
            <AlertTriangleIcon className="size-4 text-amber-600" />
            <AlertTitle>{b.status === "needs_attention" ? "This meeting needs a look" : "Note"}</AlertTitle>
            <AlertDescription>
              {reasonText(b.status_reason) ?? "Something stopped this booking from finishing."}{" "}
              <Link to="/settings?tab=calendar" className="font-medium underline underline-offset-2">Open calendar settings</Link>
            </AlertDescription>
          </Alert>
        )}

        {canAct && (
          <div className="flex flex-wrap gap-2" role="group" aria-label="Meeting actions">
            {canMove && <Button size="sm" onClick={() => setDialog("reschedule")}><CalendarClockIcon /> Reschedule</Button>}
            {canOutcome && <Button size="sm" variant={outcomeDue ? "default" : "outline"} onClick={() => setDialog("outcome")}><CheckCircle2Icon /> {b.status === "completed" || b.status === "no_show" ? "Change outcome" : "Mark outcome"}</Button>}
            {open && <Button size="sm" variant="outline" className="text-destructive hover:text-destructive" onClick={() => setDialog("cancel")}>Cancel meeting</Button>}
          </div>
        )}
        {!canAct && role === "viewer" && <p className="text-sm text-muted-foreground">You can read this meeting. Only team members can change it.</p>}

        <Section title="When">
          <TimeInZones
            startMs={start}
            endMs={end}
            rows={[
              ...(hostTz ? [{ label: "Host", tz: hostTz }] : []),
              { label: "Attendee", tz: b.attendee.timezone },
              { label: "You", tz: viewerTz },
            ]}
          />
          {b.reschedule_count > 0 && <p className="mt-2 text-xs text-muted-foreground">Moved {b.reschedule_count} time{b.reschedule_count === 1 ? "" : "s"}.</p>}
          {b.status === "cancelled" && <p className="mt-2 text-xs text-muted-foreground">Cancelled {b.cancelled_by ? `by the ${b.cancelled_by}` : ""}{b.cancelled_at ? `, ${formatInstant(Date.parse(b.cancelled_at), viewerTz)}` : ""}.</p>}
        </Section>

        <Section title="Where">
          <p className="text-sm">{LOCATION_LABELS[b.location.kind] ?? b.location.kind}{b.location.value && b.location.kind !== "custom_link" && b.location.kind !== "external_link" ? `: ${b.location.value}` : ""}</p>
          {link.kind === "link" && (
            <div className="mt-2 flex flex-wrap gap-2">
              <Button asChild size="sm" variant="outline">
                <a href={link.url} target="_blank" rel="noopener noreferrer"><VideoIcon /> Join meeting</a>
              </Button>
              <Button size="sm" variant="ghost" onClick={() => void navigator.clipboard?.writeText(link.url).then(() => toast.success("Meeting link copied"))}><CopyIcon /> Copy meeting link</Button>
            </div>
          )}
          {link.kind === "creating" && <p className="mt-1 text-xs text-muted-foreground">The Meet link appears here in a moment, once the event is in Google Calendar.</p>}
          {(link.kind === "missing" || link.kind === "missing_no_calendar") && (
            <Alert className="mt-2 border-amber-500/40 bg-amber-500/5">
              <VideoOffIcon className="size-4 text-amber-600" />
              <AlertTitle>No meeting link yet</AlertTitle>
              <AlertDescription>
                {link.text}{" "}
                <Link to="/settings?tab=calendar" className="font-medium underline underline-offset-2">Open calendar settings</Link>
              </AlertDescription>
            </Alert>
          )}
          {b.external.provider ? (
            <p className="mt-2 text-xs text-muted-foreground">Calendar sync: {b.external.sync_state === "synced" ? "in Google Calendar" : b.external.sync_state.replace(/_/g, " ")}.</p>
          ) : (
            <p className="mt-2 text-xs text-muted-foreground">Saved in Plutomis only. No Google Calendar event was created.</p>
          )}
        </Section>

        <Section title="Attendee">
          <p className="text-sm font-medium">{b.attendee.name}</p>
          {b.attendee.email ? (
            <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-sm">
              {b.attendee.email_confirmed ? <MailCheckIcon className="size-4 text-emerald-600" aria-hidden /> : <MailWarningIcon className="size-4 text-amber-600" aria-hidden />}
              <span>{b.attendee.email}</span>
              <span className="text-xs text-muted-foreground">{b.attendee.email_confirmed ? "confirmed" : "not confirmed"}</span>
            </p>
          ) : (
            <p className="mt-0.5 text-sm text-muted-foreground">No email. No calendar invite was sent.</p>
          )}
          {invite && (
            <div className="mt-2 space-y-1">
              <InviteChip invite={invite} />
              <p className="text-xs text-muted-foreground">
                {invite.hint}
                {b.attendee.response && b.attendee.response_at ? ` Last changed ${formatInstant(Date.parse(b.attendee.response_at), viewerTz)}.` : ""}
              </p>
            </div>
          )}
        </Section>

        {(b.lead_id || b.person_id) && (
          <Section title="Lead">
            <div className="flex items-center gap-3 rounded-lg border p-3">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted"><UserRoundIcon className="size-4 text-muted-foreground" aria-hidden /></span>
              <div className="min-w-0 flex-1">
                {lead.isPending && b.lead_id ? <Skeleton className="h-4 w-32" /> : <p className="truncate text-sm font-medium">{leadName}</p>}
                {lead.data?.headline && <p className="truncate text-xs text-muted-foreground">{lead.data.headline}</p>}
              </div>
              {leadLink && (
                <Button asChild size="sm" variant="outline" onClick={onClose}>
                  <Link to={leadLink}><ExternalLinkIcon /> Open lead</Link>
                </Button>
              )}
            </div>
          </Section>
        )}

        <Section title="Source">
          <p className="text-sm">{SOURCE_LABELS[b.source] ?? b.source}</p>
        </Section>

        <Section title="Call notes">
          <NotesPanel bookingId={b.id} booking={b} canWrite={role !== "viewer"} />
        </Section>

        <NotesEditor booking={b} canEdit={canAct} onSaved={() => { void invalidate(); void detail.refetch(); }} />

        {Object.keys(b.answers).length > 0 && (
          <Section title="Answers">
            <dl className="space-y-2">
              {Object.entries(b.answers).map(([k, v]) => (
                <div key={k}>
                  <dt className="text-xs text-muted-foreground">{k.replace(/_/g, " ")}</dt>
                  <dd className="whitespace-pre-wrap text-sm">{v}</dd>
                </div>
              ))}
            </dl>
          </Section>
        )}

        {b.outcome.value !== "none" && (
          <Section title="Outcome">
            <p className="text-sm capitalize">{b.outcome.value.replace(/_/g, " ")}{b.outcome.at ? `, ${formatInstant(Date.parse(b.outcome.at), viewerTz)}` : ""}</p>
            {b.outcome.notes && <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">{b.outcome.notes}</p>}
          </Section>
        )}

        <Section title="Link">
          <Button size="sm" variant="outline" disabled={copyLink.isPending} onClick={() => copyLink.mutate()}>
            {copyLink.isPending ? <Loader2Icon className="animate-spin" /> : <LinkIcon />} Copy booking link
          </Button>
          <p className="mt-1.5 text-xs text-muted-foreground">{b.lead_id ? "Makes a one-time link for this lead to pick a new time." : "Copies your public booking page."}</p>
        </Section>

        <Section title="History">
          {detail.isPending ? (
            <div className="space-y-2"><Skeleton className="h-4 w-3/4" /><Skeleton className="h-4 w-2/3" /></div>
          ) : detail.isError ? (
            <p className="text-sm text-muted-foreground">The history could not be loaded. <button className="underline" onClick={() => void detail.refetch()}>Try again</button></p>
          ) : (
            <ol className="space-y-2" aria-label="Audit trail">
              {detail.data!.events.map((e) => (
                <li key={e.id} className="flex items-start gap-2 text-sm">
                  <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-muted-foreground/50" aria-hidden />
                  <span className="min-w-0 flex-1">{eventLine(e, memberNames)}</span>
                  <time className="shrink-0 text-xs text-muted-foreground" dateTime={e.at ?? undefined}>{e.at ? formatInstant(Date.parse(e.at), viewerTz) : ""}</time>
                </li>
              ))}
            </ol>
          )}
        </Section>
      </div>

      <RescheduleDialog booking={b} hostTz={hostTz} viewerTz={viewerTz} open={dialog === "reschedule"} onOpenChange={(o) => !o && setDialog(null)} />
      <CancelDialog booking={b} open={dialog === "cancel"} onOpenChange={(o) => !o && setDialog(null)} />
      <OutcomeDialog booking={b} open={dialog === "outcome"} onOpenChange={(o) => !o && setDialog(null)} />
    </>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  const id = `drawer-${title.toLowerCase()}`;
  return (
    <section aria-labelledby={id}>
      <h3 id={id} className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
      {children}
    </section>
  );
}

function NotesEditor({ booking, canEdit, onSaved }: { booking: Booking; canEdit: boolean; onSaved: () => void }) {
  const [value, setValue] = useState(booking.notes ?? "");
  useEffect(() => setValue(booking.notes ?? ""), [booking.notes, booking.id]);
  const save = useMutation({
    mutationFn: () => bookingApi.patchBooking(booking.id, { notes: value.trim() || null, version: booking.version }),
    onSuccess: () => {
      toast.success("Note saved");
      onSaved();
    },
    onError: (e: Error) => toast.error(bookingErrorMessage(e)),
  });
  const dirty = value !== (booking.notes ?? "");
  if (!canEdit && !booking.notes) return null;
  return (
    <Section title="Notes">
      {canEdit ? (
        <div className="space-y-2">
          <Textarea value={value} maxLength={4000} rows={3} aria-label="Meeting notes" placeholder="Anything to remember for this meeting" onChange={(e) => setValue(e.target.value)} />
          {dirty && (
            <div className="flex gap-2">
              <Button size="sm" disabled={save.isPending} onClick={() => save.mutate()}>{save.isPending && <Loader2Icon className="animate-spin" />} Save note</Button>
              <Button size="sm" variant="ghost" onClick={() => setValue(booking.notes ?? "")}>Discard</Button>
            </div>
          )}
        </div>
      ) : (
        <p className={cn("whitespace-pre-wrap text-sm")}>{booking.notes}</p>
      )}
    </Section>
  );
}
