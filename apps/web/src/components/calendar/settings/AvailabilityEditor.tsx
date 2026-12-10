"use client";

import { useEffect, useMemo, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertCircleIcon, CalendarOffIcon, CopyIcon, Loader2Icon, PlusIcon, Trash2Icon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useAuth } from "@/contexts/AuthContext";
import { useInvalidateBooking, useSchedules } from "@/hooks/useBooking";
import { useWorkspaceRole } from "@/hooks/useCrm";
import { useWorkspaceMembers } from "@/hooks/useWorkspaceMembers";
import { bookingApi, bookingErrorMessage, type Schedule, type ScheduleException } from "@/lib/api/booking-api";
import {
  WEEKDAY_NAMES, defaultWeek, describeException, fromWeekModel, noticeLabel, overrideProblem, splitExceptions, summarizeWeek, toException, toWeekModel, weekErrors, weeklyMinutes,
  type DayWindow, type OverrideDraft, type WeekModel,
} from "@/lib/availability";
import { browserTimeZone, formatDayShort, localDateOf, minuteToClock } from "@/lib/calendar-time";
import { fieldErrors } from "@/lib/booking-form";
import { cn } from "@/lib/utils";
import { FOCUS_RING, TimeZoneSelect } from "../calendar-ui";

const TIME_OPTIONS = Array.from({ length: 97 }, (_, i) => i * 15);
const NOTICE_OPTIONS = [0, 30, 60, 120, 240, 480, 1440, 2880, 10080];
const HORIZON_OPTIONS = [7, 14, 30, 60, 90, 180, 365];

function TimeSelect({ value, onChange, label }: { value: number; onChange: (m: number) => void; label: string }) {
  const options = TIME_OPTIONS.includes(value) ? TIME_OPTIONS : [...TIME_OPTIONS, value].sort((a, b) => a - b);
  return (
    <Select value={String(value)} onValueChange={(v) => onChange(Number(v))}>
      <SelectTrigger aria-label={label} className="h-9 w-[5.5rem] tabular-nums"><SelectValue /></SelectTrigger>
      <SelectContent className="max-h-64">
        {options.map((m) => <SelectItem key={m} value={String(m)} className="tabular-nums">{minuteToClock(m)}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

interface Draft {
  name: string;
  timezone: string;
  min_notice_min: number;
  max_days_ahead: number;
  buffer_before_min: number;
  buffer_after_min: number;
  max_per_day: number | null;
  week: WeekModel;
  exceptions: Omit<ScheduleException, "id">[];
}

const fromSchedule = (s: Schedule): Draft => ({
  name: s.name,
  timezone: s.timezone,
  min_notice_min: s.min_notice_min,
  max_days_ahead: s.max_days_ahead,
  buffer_before_min: s.buffer_before_min,
  buffer_after_min: s.buffer_after_min,
  max_per_day: s.max_per_day,
  week: toWeekModel(s.weekly),
  exceptions: s.exceptions.map(({ id: _id, ...rest }) => rest),
});

const blankDraft = (): Draft => ({ name: "Working hours", timezone: browserTimeZone(), min_notice_min: 240, max_days_ahead: 60, buffer_before_min: 0, buffer_after_min: 0, max_per_day: null, week: defaultWeek(), exceptions: [] });

const same = (a: Draft, b: Draft) => JSON.stringify(a) === JSON.stringify(b);

export function AvailabilityEditor() {
  const { user } = useAuth();
  const { role, canWrite } = useWorkspaceRole();
  const { data: members } = useWorkspaceMembers();
  const isAdmin = role === null || role === "owner" || role === "admin";
  const [hostId, setHostId] = useState<string | null>(null);
  const host = hostId ?? user?.id ?? null;
  const schedules = useSchedules();
  const invalidate = useInvalidateBooking();

  const schedule = useMemo(() => {
    const mine = (schedules.data ?? []).filter((s) => s.user_id === host);
    return mine.find((s) => s.is_default) ?? mine[0] ?? null;
  }, [schedules.data, host]);

  const [draft, setDraft] = useState<Draft>(blankDraft);
  const [creating, setCreating] = useState(false);
  const [serverErr, setServerErr] = useState<Record<string, string>>({});
  const saved = useMemo(() => (schedule ? fromSchedule(schedule) : null), [schedule]);
  useEffect(() => {
    if (saved) {
      setDraft(saved);
      setCreating(false);
    } else setDraft(blankDraft());
    setServerErr({});
  }, [saved]);

  const editable = canWrite && (isAdmin || host === user?.id);
  const errs = weekErrors(draft.week);
  const hasErr = Object.keys(errs).length > 0;
  const dirty = creating || (!!saved && !same(draft, saved));
  const today = localDateOf(Date.now(), draft.timezone);

  const save = useMutation({
    mutationFn: async () => {
      const body = {
        name: draft.name.trim() || "Working hours",
        timezone: draft.timezone,
        min_notice_min: draft.min_notice_min,
        max_days_ahead: draft.max_days_ahead,
        buffer_before_min: draft.buffer_before_min,
        buffer_after_min: draft.buffer_after_min,
        max_per_day: draft.max_per_day,
        weekly: fromWeekModel(draft.week),
        exceptions: draft.exceptions,
      };
      if (schedule) return bookingApi.updateSchedule(schedule.id, body);
      return bookingApi.createSchedule({ ...body, is_default: true, ...(host && host !== user?.id ? { user_id: host } : {}) });
    },
    onSuccess: () => {
      toast.success("Availability saved");
      setServerErr({});
      void invalidate();
    },
    onError: (e: Error) => {
      setServerErr(fieldErrors(e));
      toast.error(bookingErrorMessage(e));
    },
  });

  if (schedules.isPending) return <div className="space-y-3"><Skeleton className="h-24 w-full" /><Skeleton className="h-64 w-full" /></div>;
  if (schedules.isError) {
    return (
      <Alert variant="destructive">
        <AlertCircleIcon className="size-4" />
        <AlertTitle>We could not load your availability</AlertTitle>
        <AlertDescription className="flex flex-wrap items-center gap-3">{(schedules.error as Error).message}<Button size="sm" variant="outline" onClick={() => void schedules.refetch()}>Try again</Button></AlertDescription>
      </Alert>
    );
  }

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const setDay = (day: number, windows: DayWindow[]) => setDraft((d) => ({ ...d, week: { ...d.week, [day]: windows } }));
  const copyToWeekdays = (day: number) => setDraft((d) => ({ ...d, week: { ...d.week, ...Object.fromEntries([1, 2, 3, 4, 5].filter((x) => x !== day).map((x) => [x, d.week[day].map((w) => ({ ...w }))])) } }));
  const memberName = (id: string) => members?.find((m) => m.user_id === id)?.name ?? "Member";

  if (!schedule && !creating) {
    return (
      <div className="space-y-4">
        {isAdmin && (members?.length ?? 0) > 1 && <HostPicker value={host} onChange={setHostId} members={members ?? []} meId={user?.id ?? null} />}
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
            <CalendarOffIcon className="size-8 text-muted-foreground" aria-hidden />
            <p className="font-medium">{host === user?.id ? "You have no availability yet" : `${memberName(host ?? "")} has no availability yet`}</p>
            <p className="max-w-md text-sm text-muted-foreground">Meeting types offer times only inside your weekly hours. Start with Monday to Friday, 09:00 to 17:00 and change what you need.</p>
            {editable && <Button onClick={() => setCreating(true)}><PlusIcon /> Set weekly hours</Button>}
          </CardContent>
        </Card>
      </div>
    );
  }

  const { upcoming, pastCount } = splitExceptions(draft.exceptions.map((e, index) => ({ ...e, index })), today);

  return (
    <div className="space-y-6 pb-20">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">Weekly hours</h2>
          <p className="text-sm text-muted-foreground">{summarizeWeek(draft.week)} ({Math.round(weeklyMinutes(draft.week) / 6) / 10} hours a week)</p>
        </div>
        {isAdmin && (members?.length ?? 0) > 1 && <HostPicker value={host} onChange={setHostId} members={members ?? []} meId={user?.id ?? null} />}
      </div>

      {!editable && <p className="text-sm text-muted-foreground" role="note">You can read this schedule. Only its owner and workspace admins can change it.</p>}

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Time zone</CardTitle>
          <CardDescription>Your hours are in this zone, so they follow its daylight saving changes by themselves.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-1.5">
          <TimeZoneSelect id="avail-tz" value={draft.timezone} onChange={(z) => set("timezone", z)} className="w-full sm:w-96" label="Schedule time zone" />
          {serverErr.timezone && <p className="text-xs text-destructive" role="alert">{serverErr.timezone}</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Open hours</CardTitle>
          <CardDescription>Add more than one window to leave a break, for example 09:00 to 12:00 and 13:00 to 17:00.</CardDescription>
        </CardHeader>
        <CardContent className="divide-y">
          {[1, 2, 3, 4, 5, 6, 7].map((day) => {
            const windows = draft.week[day] ?? [];
            const open = windows.length > 0;
            return (
              <div key={day} className="flex flex-wrap items-start gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0">
                <div className="flex w-36 shrink-0 items-center gap-3 pt-1.5">
                  <Switch
                    checked={open}
                    disabled={!editable}
                    aria-label={`${WEEKDAY_NAMES[day - 1]} is open`}
                    onCheckedChange={(on) => setDay(day, on ? [{ start: 540, end: 1020 }] : [])}
                  />
                  <span className={cn("text-sm font-medium", !open && "text-muted-foreground")}>{WEEKDAY_NAMES[day - 1]}</span>
                </div>
                <div className="min-w-0 flex-1 space-y-2">
                  {open ? (
                    windows.map((w, i) => (
                      <div key={i} className="flex flex-wrap items-center gap-2">
                        <TimeSelect label={`${WEEKDAY_NAMES[day - 1]} window ${i + 1} start`} value={w.start} onChange={(m) => setDay(day, windows.map((x, j) => (j === i ? { ...x, start: m } : x)))} />
                        <span className="text-sm text-muted-foreground">to</span>
                        <TimeSelect label={`${WEEKDAY_NAMES[day - 1]} window ${i + 1} end`} value={w.end} onChange={(m) => setDay(day, windows.map((x, j) => (j === i ? { ...x, end: m } : x)))} />
                        {editable && (
                          <Button type="button" variant="ghost" size="icon" className="size-8" aria-label={`Remove ${WEEKDAY_NAMES[day - 1]} window ${i + 1}`} onClick={() => setDay(day, windows.filter((_, j) => j !== i))}>
                            <Trash2Icon />
                          </Button>
                        )}
                      </div>
                    ))
                  ) : (
                    <p className="pt-1.5 text-sm text-muted-foreground">Not available</p>
                  )}
                  {errs[day] && <p className="text-xs text-destructive" role="alert">{errs[day]}</p>}
                  {open && editable && (
                    <div className="flex flex-wrap gap-1">
                      <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => { const last = windows[windows.length - 1]; setDay(day, [...windows, { start: Math.min(last.end + 60, 1380), end: Math.min(last.end + 180, 1440) }]); }}>
                        <PlusIcon /> Add a window
                      </Button>
                      {day <= 5 && (
                        <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => copyToWeekdays(day)}>
                          <CopyIcon /> Copy to Monday to Friday
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
          {serverErr.weekly && <p className="pt-3 text-xs text-destructive" role="alert">{serverErr.weekly}</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Booking limits</CardTitle>
          <CardDescription>Applied to every meeting type that does not set its own value.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <NumberSelect id="avail-notice" label="Minimum notice" value={draft.min_notice_min} options={NOTICE_OPTIONS} format={noticeLabel} onChange={(v) => set("min_notice_min", v)} disabled={!editable} error={serverErr.min_notice_min} />
          <NumberSelect id="avail-horizon" label="Book up to" value={draft.max_days_ahead} options={HORIZON_OPTIONS} format={(v) => `${v} days ahead`} onChange={(v) => set("max_days_ahead", v)} disabled={!editable} error={serverErr.max_days_ahead} />
          <div className="space-y-1.5">
            <Label htmlFor="avail-before">Buffer before (min)</Label>
            <Input id="avail-before" type="number" min={0} max={240} step={5} value={draft.buffer_before_min} disabled={!editable} onChange={(e) => set("buffer_before_min", clampInt(e.target.value, 0, 240))} />
            {serverErr.buffer_before_min && <p className="text-xs text-destructive" role="alert">{serverErr.buffer_before_min}</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="avail-after">Buffer after (min)</Label>
            <Input id="avail-after" type="number" min={0} max={240} step={5} value={draft.buffer_after_min} disabled={!editable} onChange={(e) => set("buffer_after_min", clampInt(e.target.value, 0, 240))} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="avail-cap">Most meetings a day</Label>
            <Input id="avail-cap" type="number" min={1} max={50} placeholder="No limit" value={draft.max_per_day ?? ""} disabled={!editable} onChange={(e) => set("max_per_day", e.target.value === "" ? null : clampInt(e.target.value, 1, 50))} />
            {serverErr.max_per_day && <p className="text-xs text-destructive" role="alert">{serverErr.max_per_day}</p>}
          </div>
        </CardContent>
      </Card>

      <OverridesCard
        timezone={draft.timezone}
        today={today}
        editable={editable}
        upcoming={upcoming}
        pastCount={pastCount}
        onAdd={(o) => set("exceptions", [...draft.exceptions, o])}
        onRemove={(index) => set("exceptions", draft.exceptions.filter((_, i) => i !== index))}
      />

      {(dirty || save.isPending) && editable && (
        <div className="sticky bottom-4 z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3 shadow-lg" role="region" aria-label="Unsaved changes">
          <p className="text-sm">{hasErr ? "Fix the highlighted hours to save." : creating ? "Save to start offering times." : "You have unsaved changes."}</p>
          <div className="flex gap-2">
            <Button variant="outline" disabled={save.isPending} onClick={() => { if (saved) setDraft(saved); else setCreating(false); setServerErr({}); }}>Discard</Button>
            <Button disabled={hasErr || save.isPending} onClick={() => save.mutate()}>{save.isPending && <Loader2Icon className="animate-spin" />} Save availability</Button>
          </div>
        </div>
      )}
    </div>
  );
}

const clampInt = (v: string, min: number, max: number) => Math.min(Math.max(Math.trunc(Number(v) || 0), min), max);

function NumberSelect({ id, label, value, options, format, onChange, disabled, error }: { id: string; label: string; value: number; options: number[]; format: (v: number) => string; onChange: (v: number) => void; disabled?: boolean; error?: string }) {
  const all = options.includes(value) ? options : [...options, value].sort((a, b) => a - b);
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Select value={String(value)} onValueChange={(v) => onChange(Number(v))} disabled={disabled}>
        <SelectTrigger id={id}><SelectValue /></SelectTrigger>
        <SelectContent>{all.map((o) => <SelectItem key={o} value={String(o)}>{format(o)}</SelectItem>)}</SelectContent>
      </Select>
      {error && <p className="text-xs text-destructive" role="alert">{error}</p>}
    </div>
  );
}

function HostPicker({ value, onChange, members, meId }: { value: string | null; onChange: (id: string) => void; members: { user_id: string; name: string }[]; meId: string | null }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor="avail-host" className="text-xs text-muted-foreground">Whose hours</Label>
      <Select value={value ?? meId ?? ""} onValueChange={onChange}>
        <SelectTrigger id="avail-host" className="w-56"><SelectValue /></SelectTrigger>
        <SelectContent>{members.map((m) => <SelectItem key={m.user_id} value={m.user_id}>{m.user_id === meId ? `${m.name} (you)` : m.name}</SelectItem>)}</SelectContent>
      </Select>
    </div>
  );
}

function OverridesCard({ timezone, today, editable, upcoming, pastCount, onAdd, onRemove }: {
  timezone: string;
  today: string;
  editable: boolean;
  upcoming: (Omit<ScheduleException, "id"> & { index: number })[];
  pastCount: number;
  onAdd: (e: Omit<ScheduleException, "id">) => void;
  onRemove: (index: number) => void;
}) {
  const [draft, setDraft] = useState<OverrideDraft>({ kind: "block", date: "", allDay: true, start: 540, end: 1020, label: "" });
  const [touched, setTouched] = useState(false);
  const problem = overrideProblem(draft, today);
  const add = () => {
    setTouched(true);
    if (problem) return;
    onAdd(toException(draft));
    setDraft({ ...draft, date: "", label: "" });
    setTouched(false);
  };
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">Days off and extra hours</CardTitle>
        <CardDescription>Block a day or part of a day, or open extra hours on one date. Dates are in {timezone.replace(/_/g, " ")}.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {upcoming.length === 0 ? (
          <p className="text-sm text-muted-foreground">No days off or extra hours are set.</p>
        ) : (
          <ul className="divide-y rounded-lg border">
            {upcoming.map((e) => (
              <li key={`${e.date}-${e.index}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                <span className="w-28 shrink-0 text-sm font-medium">{formatDayShort(e.date)}</span>
                <Badge variant={e.kind === "block" ? "secondary" : "outline"} className="font-normal">{describeException(e)}</Badge>
                {e.label && <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{e.label}</span>}
                {e.source === "holiday" && <Badge variant="outline" className="font-normal">Holiday</Badge>}
                {editable && <Button type="button" variant="ghost" size="icon" className="ml-auto size-8" aria-label={`Remove the entry for ${formatDayShort(e.date)}`} onClick={() => onRemove(e.index)}><Trash2Icon /></Button>}
              </li>
            ))}
          </ul>
        )}
        {pastCount > 0 && <p className="text-xs text-muted-foreground">{pastCount} earlier {pastCount === 1 ? "entry is" : "entries are"} kept out of sight.</p>}

        {editable && (
          <fieldset className="space-y-3 rounded-lg border border-dashed p-3">
            <legend className="px-1 text-xs font-medium text-muted-foreground">Add an entry</legend>
            <div className="flex flex-wrap items-end gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="ov-date">Date</Label>
                <Input id="ov-date" type="date" min={today} value={draft.date} onChange={(e) => setDraft({ ...draft, date: e.target.value })} className="w-40" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ov-kind">What</Label>
                <Select value={draft.kind} onValueChange={(v) => setDraft({ ...draft, kind: v as "block" | "open", allDay: v === "block" ? draft.allDay : false })}>
                  <SelectTrigger id="ov-kind" className="w-44"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="block">Not available</SelectItem>
                    <SelectItem value="open">Extra hours</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {draft.kind === "block" && (
                <div className="flex items-center gap-2 pb-2">
                  <Switch id="ov-all" checked={draft.allDay} onCheckedChange={(v) => setDraft({ ...draft, allDay: v })} />
                  <Label htmlFor="ov-all" className="text-sm">All day</Label>
                </div>
              )}
              {!draft.allDay && (
                <div className="flex items-center gap-2 pb-0.5">
                  <TimeSelect label="Entry start" value={draft.start} onChange={(m) => setDraft({ ...draft, start: m })} />
                  <span className="text-sm text-muted-foreground">to</span>
                  <TimeSelect label="Entry end" value={draft.end} onChange={(m) => setDraft({ ...draft, end: m })} />
                </div>
              )}
              <div className="min-w-40 flex-1 space-y-1.5">
                <Label htmlFor="ov-label">Label (optional)</Label>
                <Input id="ov-label" maxLength={120} value={draft.label} placeholder="Holiday, conference..." onChange={(e) => setDraft({ ...draft, label: e.target.value })} />
              </div>
              <Button type="button" variant="outline" onClick={add} className={FOCUS_RING}><PlusIcon /> Add</Button>
            </div>
            {touched && problem && <p className="text-xs text-destructive" role="alert">{problem}</p>}
            <p className="text-xs text-muted-foreground">Entries are saved together with the rest, with the Save button.</p>
          </fieldset>
        )}
      </CardContent>
    </Card>
  );
}
