"use client";

/**
 * The Calendar page: month, week and day views of the workspace's meetings (plus the host's busy time from Google when the server
 * has it), a Meetings list (upcoming, needs outcome, needs attention, past), and the booking settings (availability, meeting types,
 * booking page). The state lives in the URL (`tab`, `view`, `date`, `booking`, `list`, `lead`) so a view can be linked and the back
 * button works. All times are shown in one chosen zone and labelled; each meeting shows the host's and the attendee's zones too.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { AlertCircleIcon, CalendarPlusIcon, ChevronLeftIcon, ChevronRightIcon, CopyIcon, FilterIcon, XIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { BookingDrawer } from "@/components/calendar/BookingDrawer";
import { CalendarStatusBanner } from "@/components/calendar/CalendarStatusBanner";
import { FOCUS_RING, TimeZoneSelect } from "@/components/calendar/calendar-ui";
import { GettingStarted } from "@/components/calendar/GettingStarted";
import { MeetingsList, MEETING_TABS, type MeetingsTab } from "@/components/calendar/MeetingsList";
import { MonthView } from "@/components/calendar/MonthView";
import { NewMeetingDialog } from "@/components/calendar/NewMeetingDialog";
import { BookingSettings } from "@/components/calendar/settings/BookingSettings";
import { TimeGrid } from "@/components/calendar/TimeGrid";
import { useAuth } from "@/contexts/AuthContext";
import { useCalendarConnections } from "@/hooks/useCalendarConnections";
import { shouldFetchGoogleBusy } from "@/lib/api/calendar-mode";
import { useBookingDetail, useBookingList, useBookingWindow, useExternalBusy, useHostPage, useHostZones, useMeetingTypes, useSchedules, useViewerTimeZone } from "@/hooks/useBooking";
import { useWorkspaceRole } from "@/hooks/useCrm";
import { useWorkspaceMembers } from "@/hooks/useWorkspaceMembers";
import { useShortcuts } from "@/lib/shortcuts";
import type { Booking } from "@/lib/api/booking-api";
import { DATE_RE, formatDayLong, formatMonthYear, formatRange, localDateOf } from "@/lib/calendar-time";
import { BOOKING_STATUSES, DEFAULT_FILTERS, VIEW_KINDS, filterBookings, filtersActive, firstWorkingMinute, pickViewSchedule, shiftAnchor, statusMeta, viewWindow, type CalendarFilters, type CalendarViewKind } from "@/lib/calendar-view";
import { cn } from "@/lib/utils";
import { GuideLink } from "@/components/guides";

type Tab = "calendar" | "meetings" | "settings";
const TABS: { value: Tab; label: string }[] = [
  { value: "calendar", label: "Calendar" },
  { value: "meetings", label: "Meetings" },
  { value: "settings", label: "Settings" },
];

const isMobile = () => typeof window !== "undefined" && window.matchMedia("(max-width: 639px)").matches;

function useNow(everyMs = 60_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}

export default function CalendarPage() {
  const [params, setParams] = useSearchParams();
  const { canWrite } = useWorkspaceRole();
  const [tz, setTz] = useViewerTimeZone();
  const now = useNow();
  const today = localDateOf(now, tz);

  const tab: Tab = TABS.some((t) => t.value === params.get("tab")) ? (params.get("tab") as Tab) : "calendar";
  const view: CalendarViewKind = VIEW_KINDS.includes(params.get("view") as CalendarViewKind) ? (params.get("view") as CalendarViewKind) : isMobile() ? "day" : "week";
  const dateParam = params.get("date");
  const anchor = dateParam && DATE_RE.test(dateParam) ? dateParam : today;
  const listTab: MeetingsTab = MEETING_TABS.some((t) => t.value === params.get("list")) ? (params.get("list") as MeetingsTab) : "upcoming";
  const bookingId = params.get("booking");
  const leadFilter = params.get("lead");

  const update = useCallback(
    (patch: Record<string, string | null>) =>
      setParams((cur) => {
        const next = new URLSearchParams(cur);
        for (const [k, v] of Object.entries(patch)) {
          if (v === null || v === "") next.delete(k);
          else next.set(k, v);
        }
        return next;
      }, { replace: true }),
    [setParams],
  );

  const [filters, setFilters] = useState<CalendarFilters>(DEFAULT_FILTERS);
  const [showFilters, setShowFilters] = useState(false);
  const [newOpen, setNewOpen] = useState(false);

  const win = useMemo(() => viewWindow(view, anchor, tz), [view, anchor, tz]);
  const bookings = useBookingWindow({ from: win.from, to: win.to, ...(leadFilter ? { lead_id: leadFilter } : {}) });
  // Google busy time is read only once the (shared) connection list says a Google calendar is connected: in local mode there is nothing to ask
  const connections = useCalendarConnections();
  const busyQ = useExternalBusy(win.from, win.to, tab === "calendar" && view !== "month" && shouldFetchGoogleBusy(connections), filters.host !== "all" ? filters.host : undefined);
  const types = useMeetingTypes();
  const hostZones = useHostZones();
  const { data: members } = useWorkspaceMembers();
  const ownPage = useHostPage();
  const { user } = useAuth();
  const schedules = useSchedules();
  // the hours the day and week views open at: the filtered host's, else yours
  const workStartMin = useMemo(
    () => firstWorkingMinute(pickViewSchedule(schedules.data ?? [], filters.host, user?.id), win.dates[0] ?? today, tz),
    [schedules.data, filters.host, user?.id, win.dates, today, tz],
  );

  const typeName = useCallback((id: string) => types.data?.find((t) => t.id === id)?.name ?? "Meeting", [types.data]);
  const visible = useMemo(() => filterBookings(bookings.data ?? [], filters), [bookings.data, filters]);

  // an opened booking: the one in the window, else fetched by id (a link from a notification may point outside the visible days)
  const inWindow = (bookings.data ?? []).find((b) => b.id === bookingId) ?? null;
  const detail = useBookingDetail(bookingId && !inWindow ? bookingId : null);
  const openBooking: Booking | null = inWindow ?? detail.data?.booking ?? null;
  useEffect(() => {
    if (bookingId && detail.isError) {
      toast.error("That meeting could not be found. It may have been deleted, or you may not have access to it.");
      update({ booking: null });
    }
  }, [bookingId, detail.isError, update]);
  // a deep link to a booking outside the visible days moves the view to its day, once
  const [jumped, setJumped] = useState<string | null>(null);
  useEffect(() => {
    if (!bookingId || inWindow || !detail.data || jumped === bookingId || tab !== "calendar") return;
    setJumped(bookingId);
    update({ date: localDateOf(Date.parse(detail.data.booking.starts_at), tz) });
  }, [bookingId, inWindow, detail.data, jumped, tab, tz, update]);

  // Nothing this week and no date in the link: start at the week of the next upcoming meeting (once), and say so with a clear way back
  const noDateInLink = !dateParam;
  const nextUp = useBookingList({ range: "upcoming", limit: 1, ...(leadFilter ? { lead_id: leadFilter } : {}) });
  const [autoMoved, setAutoMoved] = useState<string | null>(null);
  useEffect(() => {
    if (tab !== "calendar" || !noDateInLink || bookingId || autoMoved !== null || bookings.isPending || nextUp.isPending || !bookings.data) return;
    if (filterBookings(bookings.data, DEFAULT_FILTERS).length > 0) {
      setAutoMoved("");
      return;
    }
    const next = nextUp.data?.bookings[0];
    if (!next) {
      setAutoMoved("");
      return;
    }
    const day = localDateOf(Date.parse(next.starts_at), tz);
    setAutoMoved(day);
    if (day !== today) update({ date: day });
  }, [tab, noDateInLink, bookingId, autoMoved, bookings.isPending, bookings.data, nextUp.isPending, nextUp.data, tz, today, update]);
  const awayFromToday = anchor !== today && !win.dates.includes(today);

  const title = view === "month" ? formatMonthYear(anchor) : view === "week" ? formatRange(win.dates[0], win.dates[6]) : formatDayLong(anchor);
  const go = (dir: -1 | 1) => update({ date: shiftAnchor(view, anchor, dir) === today ? null : shiftAnchor(view, anchor, dir) });
  const openDay = (d: string) => update({ view: "day", date: d });

  useShortcuts([
    { keys: "t", handler: () => update({ date: null }), enabled: tab === "calendar" },
    { keys: "arrowleft", handler: () => go(-1), enabled: tab === "calendar" },
    { keys: "arrowright", handler: () => go(1), enabled: tab === "calendar" },
    { keys: "m", handler: () => update({ view: "month" }), enabled: tab === "calendar" },
    { keys: "w", handler: () => update({ view: "week" }), enabled: tab === "calendar" },
    { keys: "d", handler: () => update({ view: "day" }), enabled: tab === "calendar" },
    { keys: "n", handler: () => setNewOpen(true), enabled: canWrite && tab !== "settings" },
  ]);

  const copyPage = async () => {
    const page = ownPage.data?.page;
    if (!page?.is_enabled) {
      toast.message("Your booking page is off", { description: "Turn it on under Settings, Booking page, then copy its link." });
      update({ tab: "settings", section: "page" });
      return;
    }
    const url = `${window.location.origin}${page.path}`;
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Booking page link copied");
    } catch {
      toast.message("Copy this link", { description: url });
    }
  };

  const active = filtersActive(filters) || !!leadFilter;
  const hosts = members ?? [];

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Calendar</h1>
          <p className="text-sm text-muted-foreground">Your meetings, when you are free, and how people book you.</p>
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto sm:flex-nowrap">
          <GuideLink slug="meetings-and-booking" variant="icon" className="shrink-0" />
          <Button variant="outline" className="min-w-0 flex-1 sm:flex-none" onClick={() => void copyPage()}><CopyIcon /> Copy booking link</Button>
          {canWrite && <Button className="min-w-0 flex-1 basis-full min-[420px]:basis-0 sm:flex-none" onClick={() => setNewOpen(true)}><CalendarPlusIcon /> New meeting</Button>}
        </div>
      </div>

      <nav role="tablist" aria-label="Calendar sections" className="-mx-1 flex gap-1 overflow-x-auto border-b px-1">
        {TABS.map((t) => (
          <button
            key={t.value}
            role="tab"
            aria-selected={tab === t.value}
            onClick={() => update({ tab: t.value === "calendar" ? null : t.value })}
            className={cn("-mb-px shrink-0 border-b-2 px-3 py-2 text-sm font-medium transition-colors", FOCUS_RING, tab === t.value ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}
          >
            {t.label}
          </button>
        ))}
      </nav>

      {tab !== "settings" && <CalendarStatusBanner busyShown={view === "month" || tab !== "calendar" ? null : busyQ.data ? true : busyQ.isFetched ? false : null} />}
      {tab !== "settings" && <GettingStarted />}

      {tab === "calendar" && (
        <section className="space-y-4" aria-label="Calendar">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1" role="group" aria-label="Move through time">
              <Button variant="outline" size="icon" aria-label={`Previous ${view}`} onClick={() => go(-1)}><ChevronLeftIcon /></Button>
              <Button variant={awayFromToday ? "default" : "outline"} onClick={() => update({ date: null })} aria-label="Go to today (t)">Today</Button>
              <Button variant="outline" size="icon" aria-label={`Next ${view}`} onClick={() => go(1)}><ChevronRightIcon /></Button>
            </div>
            <h2 className="order-last w-full text-lg font-semibold tracking-tight sm:order-none sm:w-auto sm:min-w-48" aria-live="polite">{title}</h2>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <div role="radiogroup" aria-label="View" className="flex rounded-lg border bg-card p-0.5">
                {VIEW_KINDS.map((v) => (
                  <button key={v} role="radio" aria-checked={view === v} onClick={() => update({ view: v })} className={cn("rounded-md px-3 py-1 text-sm capitalize transition-colors", FOCUS_RING, view === v ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
                    {v}
                  </button>
                ))}
              </div>
              <TimeZoneSelect value={tz} onChange={setTz} className="w-64 max-sm:w-full" size="sm" align="end" label="Show times in" />
              <Button variant={active ? "secondary" : "outline"} size="sm" className="sm:hidden" aria-expanded={showFilters} onClick={() => setShowFilters((s) => !s)}>
                <FilterIcon /> Filters{active ? " (on)" : ""}
              </Button>
            </div>
          </div>

          <div className={cn("flex-wrap items-center gap-2", showFilters ? "flex" : "hidden sm:flex")} role="group" aria-label="Filters">
            <Select value={filters.host} onValueChange={(v) => setFilters({ ...filters, host: v })}>
              <SelectTrigger aria-label="Host" className="h-9 w-40"><SelectValue placeholder="Host" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All hosts</SelectItem>
                {hosts.map((m) => <SelectItem key={m.user_id} value={m.user_id}>{m.name}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={filters.meetingType} onValueChange={(v) => setFilters({ ...filters, meetingType: v })}>
              <SelectTrigger aria-label="Meeting type" className="h-9 w-44"><SelectValue placeholder="Meeting type" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All meeting types</SelectItem>
                {(types.data ?? []).map((t) => <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={filters.status} onValueChange={(v) => setFilters({ ...filters, status: v as CalendarFilters["status"] })}>
              <SelectTrigger aria-label="Status" className="h-9 w-40"><SelectValue placeholder="Status" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="active">Not cancelled</SelectItem>
                <SelectItem value="all">All statuses</SelectItem>
                {BOOKING_STATUSES.map((s) => <SelectItem key={s} value={s}>{statusMeta(s).label}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={filters.lead} onValueChange={(v) => setFilters({ ...filters, lead: v as CalendarFilters["lead"] })}>
              <SelectTrigger aria-label="Lead" className="h-9 w-40"><SelectValue placeholder="Lead" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="any">Any lead</SelectItem>
                <SelectItem value="linked">Linked to a lead</SelectItem>
                <SelectItem value="unlinked">Not linked</SelectItem>
              </SelectContent>
            </Select>
            <Input aria-label="Search attendees" placeholder="Search name or email" className="h-9 w-48" value={filters.search} onChange={(e) => setFilters({ ...filters, search: e.target.value })} />
            {active && (
              <Button variant="ghost" size="sm" onClick={() => { setFilters(DEFAULT_FILTERS); update({ lead: null }); }}><XIcon /> Clear filters</Button>
            )}
          </div>
          {autoMoved && awayFromToday && (
            <p className="text-sm text-muted-foreground" role="status" data-testid="auto-moved-note">
              Nothing is booked {view === "month" ? "this month" : view === "week" ? "this week" : "on this day"}, so the calendar opened at your next meeting. <button className="font-medium text-foreground underline" onClick={() => update({ date: null })}>Back to today</button>
            </p>
          )}
          {leadFilter && <p className="text-xs text-muted-foreground">Showing meetings of one lead. <button className="underline" onClick={() => update({ lead: null })}>Show everyone</button></p>}

          {bookings.isError ? (
            <Alert variant="destructive">
              <AlertCircleIcon className="size-4" />
              <AlertTitle>We could not load the calendar</AlertTitle>
              <AlertDescription className="flex flex-wrap items-center gap-3">
                {(bookings.error as Error).message}
                <Button size="sm" variant="outline" onClick={() => void bookings.refetch()}>Try again</Button>
              </AlertDescription>
            </Alert>
          ) : bookings.isPending ? (
            <Skeleton className="h-[34rem] w-full rounded-xl" aria-label="Loading the calendar" />
          ) : (
            <div className={cn("transition-opacity", bookings.isFetching && "opacity-70")} aria-busy={bookings.isFetching}>
              {view === "month" ? (
                <MonthView dates={win.dates} anchor={anchor} today={today} tz={tz} bookings={visible} nameOfType={typeName} onOpen={(b) => update({ booking: b.id })} onOpenDay={openDay} />
              ) : (
                <TimeGrid dates={win.dates} today={today} tz={tz} nowMs={now} bookings={visible} busy={busyQ.data ?? null} nameOfType={typeName} onOpen={(b) => update({ booking: b.id })} onOpenDay={view === "week" ? openDay : undefined} workStartMin={workStartMin} />
              )}
              {visible.length === 0 && (
                <p className="mt-3 text-sm text-muted-foreground" role="status">
                  {active ? "No meetings match these filters in this view." : `No meetings ${view === "month" ? "this month" : view === "week" ? "this week" : "this day"}. Interested replies, booking pages and the New meeting button turn into meetings here.`}
                </p>
              )}
              <Legend busy={view !== "month" && busyQ.data !== undefined && busyQ.data !== null} />
            </div>
          )}
        </section>
      )}

      {tab === "meetings" && (
        <MeetingsList
          tab={listTab}
          onTab={(t) => update({ list: t === "upcoming" ? null : t })}
          viewerTz={tz}
          hostZones={hostZones}
          typeName={typeName}
          hostFilter={filters.host}
          onOpen={(b) => update({ booking: b.id })}
        />
      )}

      {tab === "settings" && <BookingSettings />}

      <BookingDrawer booking={openBooking} viewerTz={tz} hostZones={hostZones} typeName={typeName} onClose={() => update({ booking: null })} />
      <NewMeetingDialog open={newOpen} onOpenChange={setNewOpen} viewerTz={tz} onBooked={(b) => { update({ date: localDateOf(Date.parse(b.starts_at), tz), booking: b.id }); }} />
    </div>
  );
}

function Legend({ busy }: { busy: boolean }) {
  return (
    <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-label="Legend">
      <li className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm border-l-4 border-primary bg-primary/10" aria-hidden /> Confirmed</li>
      <li className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-[repeating-linear-gradient(135deg,transparent,transparent_2px,hsl(var(--primary)/0.25)_2px,hsl(var(--primary)/0.25)_4px)]" aria-hidden /> Confirming</li>
      <li className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm border-l-4 border-amber-500 bg-amber-500/10" aria-hidden /> Needs attention</li>
      <li className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm border-l-4 border-slate-400 bg-muted" aria-hidden /> Cancelled</li>
      {busy && <li className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm border border-dashed border-muted-foreground/50 bg-muted" aria-hidden /> Busy in Google Calendar</li>}
    </ul>
  );
}
