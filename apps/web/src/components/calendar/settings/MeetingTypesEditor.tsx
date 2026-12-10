"use client";

import { useEffect, useMemo, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertCircleIcon, BotIcon, ClockIcon, ExternalLinkIcon, Loader2Icon, MapPinIcon, PlusIcon, Trash2Icon, VideoIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useInvalidateBooking, useMeetingTypes, useSchedules } from "@/hooks/useBooking";
import { useWorkspaceRole } from "@/hooks/useCrm";
import { useWorkspaceMembers } from "@/hooks/useWorkspaceMembers";
import { useBusinessProfile } from "@/hooks/useBusinessProfile";
import { Checkbox } from "@/components/ui/checkbox";
import { Link } from "react-router-dom";
import { PROFILE_HREF } from "@/components/setup-kit";
import { bookingApi, bookingErrorMessage, type LocationKind, type MeetingType, type MeetingTypeInput, type Question } from "@/lib/api/booking-api";
import { noticeLabel } from "@/lib/availability";
import { fieldErrors, questionIdFromLabel, slugFromName } from "@/lib/booking-form";
import { hoursMinutesLabel } from "@/lib/calendar-time";
import { LOCATION_LABELS } from "@/lib/calendar-view";

const DURATIONS = [15, 20, 30, 45, 60, 90, 120];
const STEPS = [5, 10, 15, 20, 30, 45, 60];
const LOCATIONS: LocationKind[] = ["meet", "custom_link", "phone", "in_person"];
const LOCATION_HELP: Record<string, { label: string; placeholder: string; help: string }> = {
  custom_link: { label: "Meeting link", placeholder: "https://zoom.us/j/...", help: "A fixed video link you own. It goes into the invite." },
  phone: { label: "Phone number", placeholder: "+49 30 1234567", help: "The number the attendee should expect a call from, or call." },
  in_person: { label: "Address", placeholder: "Street, city", help: "Where you meet." },
};

interface Form {
  name: string;
  slug: string;
  slugTouched: boolean;
  description: string;
  duration_min: number;
  slot_step_min: number;
  buffer_before_min: string; // "" = use the schedule's
  buffer_after_min: string;
  min_notice_min: string;
  location_kind: LocationKind;
  location_value: string;
  external: boolean;
  link_only_url: string;
  questions: Question[];
  is_active: boolean;
  is_bot_default: boolean;
  segment_ids: string[];
  host_user_id: string;
  schedule_id: string; // "" = the host's default schedule
}

const blank = (host: string): Form => ({
  name: "", slug: "", slugTouched: false, description: "", duration_min: 30, slot_step_min: 30, buffer_before_min: "", buffer_after_min: "", min_notice_min: "", location_kind: "meet", location_value: "",
  external: false, link_only_url: "", questions: [], is_active: true, is_bot_default: false, segment_ids: [], host_user_id: host, schedule_id: "",
});

const fromType = (t: MeetingType): Form => ({
  name: t.name, slug: t.slug, slugTouched: true, description: t.description ?? "", duration_min: t.duration_min, slot_step_min: t.slot_step_min,
  buffer_before_min: t.buffer_before_min === null ? "" : String(t.buffer_before_min), buffer_after_min: t.buffer_after_min === null ? "" : String(t.buffer_after_min),
  min_notice_min: t.min_notice_min === null ? "" : String(t.min_notice_min), location_kind: t.location_kind === "external_link" ? "custom_link" : t.location_kind,
  location_value: t.location_value ?? "", external: !!t.link_only_url, link_only_url: t.link_only_url ?? "", questions: t.questions, is_active: t.is_active, is_bot_default: t.is_bot_default, segment_ids: t.segment_ids ?? [],
  host_user_id: t.host_user_id ?? "", schedule_id: t.schedule_id ?? "",
});

const optionalInt = (v: string): number | null => (v.trim() === "" ? null : Math.max(0, Math.trunc(Number(v) || 0)));

function toBody(f: Form): MeetingTypeInput {
  return {
    name: f.name.trim(),
    slug: f.slug.trim(),
    description: f.description.trim() || null,
    duration_min: f.duration_min,
    slot_step_min: f.slot_step_min,
    buffer_before_min: optionalInt(f.buffer_before_min),
    buffer_after_min: optionalInt(f.buffer_after_min),
    min_notice_min: optionalInt(f.min_notice_min),
    location_kind: f.location_kind,
    location_value: f.location_kind === "meet" ? null : f.location_value.trim() || null,
    link_only_url: f.external ? f.link_only_url.trim() || null : null,
    questions: f.questions.map((q) => ({ ...q, label: q.label.trim(), options: q.type === "select" ? (q.options ?? []).filter((o) => o.trim()) : undefined })),
    is_active: f.is_active,
    is_bot_default: f.is_bot_default,
    segment_ids: f.segment_ids,
    host_user_id: f.host_user_id || null,
    schedule_id: f.schedule_id || null,
  };
}

export function MeetingTypesEditor() {
  const { user } = useAuth();
  const { role, canWrite } = useWorkspaceRole();
  const isAdmin = role === null || role === "owner" || role === "admin";
  const types = useMeetingTypes();
  const profile = useBusinessProfile(); // a hook: it stays above every early return below
  const { data: members } = useWorkspaceMembers();
  const [editing, setEditing] = useState<{ type: MeetingType | null } | null>(null);
  const [removing, setRemoving] = useState<MeetingType | null>(null);
  const invalidate = useInvalidateBooking();
  const hostName = (id: string | null) => (id ? members?.find((m) => m.user_id === id)?.name ?? "Member" : "No host");
  const canEdit = (t: MeetingType) => canWrite && (isAdmin || t.host_user_id === user?.id);

  const toggle = useMutation({
    mutationFn: (v: { t: MeetingType; active: boolean }) => bookingApi.updateMeetingType(v.t.id, { is_active: v.active, version: v.t.version }),
    onSuccess: () => void invalidate(),
    onError: (e: Error) => {
      toast.error(bookingErrorMessage(e));
      void invalidate();
    },
  });
  const remove = useMutation({
    mutationFn: (t: MeetingType) => bookingApi.deleteMeetingType(t.id),
    onSuccess: () => {
      toast.success("Meeting type deleted. Existing meetings stay.");
      setRemoving(null);
      void invalidate();
    },
    onError: (e: Error) => toast.error(bookingErrorMessage(e)),
  });

  if (types.isPending) return <div className="grid gap-3 sm:grid-cols-2">{Array.from({ length: 2 }, (_, i) => <Skeleton key={i} className="h-36" />)}</div>;
  if (types.isError) {
    return (
      <Alert variant="destructive">
        <AlertCircleIcon className="size-4" />
        <AlertTitle>We could not load your meeting types</AlertTitle>
        <AlertDescription className="flex flex-wrap items-center gap-3">{(types.error as Error).message}<Button size="sm" variant="outline" onClick={() => void types.refetch()}>Try again</Button></AlertDescription>
      </Alert>
    );
  }
  const list = types.data;
  const segmentNames = (ids: string[]) => ids.map((id) => profile.data?.segments.find((s) => s.id === id)?.name).filter((n): n is string => !!n);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">Meeting types</h2>
          <p className="text-sm text-muted-foreground">What people can book: how long, where, and what you ask them.</p>
        </div>
        {canWrite && <Button onClick={() => setEditing({ type: null })}><PlusIcon /> New meeting type</Button>}
      </div>

      {list.length === 0 ? (
        <Empty className="border border-dashed">
          <EmptyHeader>
            <EmptyMedia variant="icon"><ClockIcon /></EmptyMedia>
            <EmptyTitle>No meeting types yet</EmptyTitle>
            <EmptyDescription>Create one, for example a 30 minute intro call on Google Meet. It is offered inside your weekly hours.</EmptyDescription>
          </EmptyHeader>
          {canWrite && <Button onClick={() => setEditing({ type: null })}><PlusIcon /> New meeting type</Button>}
        </Empty>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2">
          {list.map((t) => (
            <li key={t.id}>
              <Card className={t.is_active ? "" : "bg-muted/30"}>
                <CardContent className="space-y-3 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate font-medium">{t.name}</p>
                      <p className="text-xs text-muted-foreground">with {hostName(t.host_user_id)}</p>
                    </div>
                    <Switch checked={t.is_active} disabled={!canEdit(t) || toggle.isPending} aria-label={`${t.name} is ${t.is_active ? "active" : "switched off"}`} onCheckedChange={(v) => toggle.mutate({ t, active: v })} />
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <Badge variant="secondary" className="gap-1 font-normal"><ClockIcon className="size-3" /> {hoursMinutesLabel(t.duration_min)}</Badge>
                    <Badge variant="secondary" className="gap-1 font-normal">{t.link_only ? <ExternalLinkIcon className="size-3" /> : t.location_kind === "meet" ? <VideoIcon className="size-3" /> : <MapPinIcon className="size-3" />} {t.link_only ? "External page" : LOCATION_LABELS[t.location_kind]}</Badge>
                    {t.is_bot_default && <Badge variant="outline" className="gap-1 font-normal"><BotIcon className="size-3" /> Bot default</Badge>}
                    {segmentNames(t.segment_ids ?? []).map((n) => <Badge key={n} variant="outline" className="font-normal" title="Offered to leads in this audience segment">For {n}</Badge>)}
                    {!t.is_active && <Badge variant="outline" className="font-normal">Switched off</Badge>}
                    {t.questions.length > 0 && <Badge variant="outline" className="font-normal">{t.questions.length} question{t.questions.length === 1 ? "" : "s"}</Badge>}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {t.buffer_before_min !== null || t.buffer_after_min !== null ? `Buffers ${t.buffer_before_min ?? "schedule"} / ${t.buffer_after_min ?? "schedule"} min. ` : ""}
                    {t.min_notice_min !== null ? `Notice: ${noticeLabel(t.min_notice_min)}. ` : "Notice from your schedule. "}
                    Start times every {t.slot_step_min} min.
                  </p>
                  {canEdit(t) && (
                    <div className="flex gap-2">
                      <Button size="sm" variant="outline" onClick={() => setEditing({ type: t })}>Edit</Button>
                      <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={() => setRemoving(t)}><Trash2Icon /> Delete</Button>
                    </div>
                  )}
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}

      {editing && <MeetingTypeSheet type={editing.type} onClose={() => setEditing(null)} />}

      <AlertDialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete "{removing?.name}"?</AlertDialogTitle>
            <AlertDialogDescription>People can no longer book it, and it disappears from booking pages. Meetings already booked stay on the calendar.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction onClick={(e) => { e.preventDefault(); if (removing) remove.mutate(removing); }} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              {remove.isPending && <Loader2Icon className="animate-spin" />} Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function MeetingTypeSheet({ type, onClose }: { type: MeetingType | null; onClose: () => void }) {
  const { user } = useAuth();
  const { role } = useWorkspaceRole();
  const isAdmin = role === null || role === "owner" || role === "admin";
  const { data: members } = useWorkspaceMembers();
  const schedules = useSchedules();
  const invalidate = useInvalidateBooking();
  const [f, setF] = useState<Form>(() => (type ? fromType(type) : blank(user?.id ?? "")));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (!f.host_user_id && user?.id) setF((x) => ({ ...x, host_user_id: user.id }));
  }, [f.host_user_id, user?.id]);

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }));
  const hostSchedules = useMemo(() => (schedules.data ?? []).filter((s) => s.user_id === f.host_user_id), [schedules.data, f.host_user_id]);
  const local: Record<string, string> = {};
  if (!f.name.trim()) local.name = "Enter a name.";
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(f.slug)) local.slug = "Use lowercase letters, digits and single dashes.";
  if (f.external && !/^https:\/\//.test(f.link_only_url.trim())) local.link_only_url = "Enter an https link.";
  if (!f.external && f.location_kind !== "meet" && !f.location_value.trim()) local.location_value = `Enter the ${LOCATION_HELP[f.location_kind]?.label.toLowerCase() ?? "details"}.`;
  const labelsMissing = f.questions.some((q) => !q.label.trim());
  if (labelsMissing) local.questions = "Every question needs its text.";
  const shown = { ...errors, ...(touched ? local : {}) };

  const save = useMutation({
    mutationFn: () => {
      const body = toBody(f);
      return type ? bookingApi.updateMeetingType(type.id, { ...body, version: type.version }) : bookingApi.createMeetingType(body);
    },
    onSuccess: () => {
      toast.success(type ? "Meeting type saved" : "Meeting type created");
      void invalidate();
      onClose();
    },
    onError: (e: Error) => {
      setErrors(fieldErrors(e));
      toast.error(bookingErrorMessage(e));
      void invalidate();
    },
  });
  const submit = () => {
    setTouched(true);
    setErrors({});
    if (Object.keys(local).length > 0) return;
    save.mutate();
  };
  const addQuestion = () => set("questions", [...f.questions, { id: questionIdFromLabel("question", new Set(f.questions.map((q) => q.id))), label: "", type: "text", required: false }]);
  const updateQuestion = (i: number, patch: Partial<Question>) => set("questions", f.questions.map((q, j) => (j === i ? { ...q, ...patch } : q)));

  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-xl" aria-describedby="mt-desc">
        <SheetHeader className="shrink-0 border-b px-5 pb-4 pt-5 pr-12 text-left">
          <SheetTitle>{type ? "Edit meeting type" : "New meeting type"}</SheetTitle>
          <SheetDescription id="mt-desc">What a person sees and what they are asked when they book.</SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-5">
          <Field id="mt-name" label="Name" error={shown.name}>
            <Input id="mt-name" value={f.name} maxLength={120} placeholder="Intro call" aria-invalid={!!shown.name} onChange={(e) => setF((x) => ({ ...x, name: e.target.value, slug: x.slugTouched ? x.slug : slugFromName(e.target.value) }))} />
          </Field>
          <Field id="mt-slug" label="Short name in links" error={shown.slug} help="Used in booking page addresses. Lowercase letters, digits and dashes.">
            <Input id="mt-slug" value={f.slug} maxLength={80} aria-invalid={!!shown.slug} onChange={(e) => setF((x) => ({ ...x, slug: e.target.value.toLowerCase(), slugTouched: true }))} />
          </Field>
          <Field id="mt-desc-input" label="Description (optional)" error={shown.description}>
            <Textarea id="mt-desc-input" rows={2} maxLength={2000} value={f.description} onChange={(e) => set("description", e.target.value)} placeholder="What the meeting covers" />
          </Field>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="mt-duration" label="Length" error={shown.duration_min}>
              <Select value={String(f.duration_min)} onValueChange={(v) => set("duration_min", Number(v))}>
                <SelectTrigger id="mt-duration"><SelectValue /></SelectTrigger>
                <SelectContent>{(DURATIONS.includes(f.duration_min) ? DURATIONS : [...DURATIONS, f.duration_min].sort((a, b) => a - b)).map((d) => <SelectItem key={d} value={String(d)}>{hoursMinutesLabel(d)}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
            <Field id="mt-step" label="Start times every" error={shown.slot_step_min}>
              <Select value={String(f.slot_step_min)} onValueChange={(v) => set("slot_step_min", Number(v))}>
                <SelectTrigger id="mt-step"><SelectValue /></SelectTrigger>
                <SelectContent>{STEPS.map((d) => <SelectItem key={d} value={String(d)}>{d} minutes</SelectItem>)}</SelectContent>
              </Select>
            </Field>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <Field id="mt-bb" label="Buffer before (min)" error={shown.buffer_before_min}>
              <Input id="mt-bb" type="number" min={0} max={240} placeholder="Schedule's" value={f.buffer_before_min} onChange={(e) => set("buffer_before_min", e.target.value)} />
            </Field>
            <Field id="mt-ba" label="Buffer after (min)" error={shown.buffer_after_min}>
              <Input id="mt-ba" type="number" min={0} max={240} placeholder="Schedule's" value={f.buffer_after_min} onChange={(e) => set("buffer_after_min", e.target.value)} />
            </Field>
            <Field id="mt-notice" label="Notice (min)" error={shown.min_notice_min}>
              <Input id="mt-notice" type="number" min={0} max={43200} placeholder="Schedule's" value={f.min_notice_min} onChange={(e) => set("min_notice_min", e.target.value)} />
            </Field>
          </div>
          <p className="-mt-3 text-xs text-muted-foreground">Leave a box empty to use the value from your availability schedule.</p>

          <div className="flex items-start justify-between gap-4 rounded-lg border p-3">
            <div className="space-y-0.5">
              <Label htmlFor="mt-ext" className="text-sm font-medium">Booked on an external page</Label>
              <p className="text-xs text-muted-foreground">Use a Calendly or similar link. Plutomis offers no times for this type and sends people there.</p>
            </div>
            <Switch id="mt-ext" checked={f.external} onCheckedChange={(v) => set("external", v)} />
          </div>

          {f.external ? (
            <Field id="mt-url" label="External booking link" error={shown.link_only_url}>
              <Input id="mt-url" type="url" value={f.link_only_url} placeholder="https://calendly.com/you/intro" aria-invalid={!!shown.link_only_url} onChange={(e) => set("link_only_url", e.target.value)} />
            </Field>
          ) : (
            <>
              <Field id="mt-loc" label="Where it happens" error={shown.location_kind}>
                <Select value={f.location_kind} onValueChange={(v) => set("location_kind", v as LocationKind)}>
                  <SelectTrigger id="mt-loc"><SelectValue /></SelectTrigger>
                  <SelectContent>{LOCATIONS.map((l) => <SelectItem key={l} value={l}>{LOCATION_LABELS[l]}</SelectItem>)}</SelectContent>
                </Select>
              </Field>
              {f.location_kind === "meet" ? (
                <p className="-mt-2 text-xs text-muted-foreground">A Google Meet link is created for each meeting when your Google Calendar is connected. Without it, the meeting is saved without a link.</p>
              ) : (
                <Field id="mt-locv" label={LOCATION_HELP[f.location_kind].label} error={shown.location_value} help={LOCATION_HELP[f.location_kind].help}>
                  <Input id="mt-locv" value={f.location_value} maxLength={500} placeholder={LOCATION_HELP[f.location_kind].placeholder} aria-invalid={!!shown.location_value} onChange={(e) => set("location_value", e.target.value)} />
                </Field>
              )}
            </>
          )}

          <fieldset className="space-y-3">
            <legend className="text-sm font-medium">Questions for the attendee</legend>
            {f.questions.length === 0 && <p className="text-xs text-muted-foreground">None. The form asks for a name and an email only.</p>}
            {f.questions.map((q, i) => (
              <div key={q.id} className="space-y-2 rounded-lg border p-3">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <Label htmlFor={`q-${i}`} className="text-xs">Question {i + 1}</Label>
                    <Input id={`q-${i}`} value={q.label} maxLength={200} placeholder="What would you like to cover?" onChange={(e) => updateQuestion(i, { label: e.target.value })} />
                  </div>
                  <Button type="button" variant="ghost" size="icon" className="mt-5 size-8" aria-label={`Remove question ${i + 1}`} onClick={() => set("questions", f.questions.filter((_, j) => j !== i))}><Trash2Icon /></Button>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <Select value={q.type} onValueChange={(v) => updateQuestion(i, { type: v as Question["type"], options: v === "select" ? q.options ?? ["Option 1", "Option 2"] : undefined })}>
                    <SelectTrigger aria-label={`Question ${i + 1} type`} className="h-8 w-40"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="text">Short answer</SelectItem>
                      <SelectItem value="textarea">Long answer</SelectItem>
                      <SelectItem value="select">Choose one</SelectItem>
                    </SelectContent>
                  </Select>
                  <div className="flex items-center gap-2">
                    <Switch id={`qr-${i}`} checked={q.required} onCheckedChange={(v) => updateQuestion(i, { required: v })} />
                    <Label htmlFor={`qr-${i}`} className="text-sm">Required</Label>
                  </div>
                </div>
                {q.type === "select" && (
                  <div className="space-y-1.5">
                    <Label htmlFor={`qo-${i}`} className="text-xs">Choices, one per line</Label>
                    <Textarea id={`qo-${i}`} rows={3} value={(q.options ?? []).join("\n")} onChange={(e) => updateQuestion(i, { options: e.target.value.split("\n").slice(0, 20) })} />
                  </div>
                )}
              </div>
            ))}
            {shown.questions && <p className="text-xs text-destructive" role="alert">{shown.questions}</p>}
            {f.questions.length < 10 && <Button type="button" variant="outline" size="sm" onClick={addQuestion}><PlusIcon /> Add a question</Button>}
          </fieldset>

          {isAdmin && (members?.length ?? 0) > 1 && (
            <Field id="mt-host" label="Host" error={shown.host_user_id}>
              <Select value={f.host_user_id} onValueChange={(v) => setF((x) => ({ ...x, host_user_id: v, schedule_id: "" }))}>
                <SelectTrigger id="mt-host"><SelectValue /></SelectTrigger>
                <SelectContent>{(members ?? []).map((m) => <SelectItem key={m.user_id} value={m.user_id}>{m.user_id === user?.id ? `${m.name} (you)` : m.name}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
          )}
          {hostSchedules.length > 1 && (
            <Field id="mt-sched" label="Availability schedule" error={shown.schedule_id}>
              <Select value={f.schedule_id || "default"} onValueChange={(v) => set("schedule_id", v === "default" ? "" : v)}>
                <SelectTrigger id="mt-sched"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="default">The host's default schedule</SelectItem>
                  {hostSchedules.map((s) => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </Field>
          )}

          <SegmentPicker value={f.segment_ids} onChange={(ids) => set("segment_ids", ids)} />

          <div className="space-y-3">
            <div className="flex items-start justify-between gap-4 rounded-lg border p-3">
              <div className="space-y-0.5">
                <Label htmlFor="mt-active" className="text-sm font-medium">Active</Label>
                <p className="text-xs text-muted-foreground">Switched off types cannot be booked and are hidden on booking pages.</p>
              </div>
              <Switch id="mt-active" checked={f.is_active} onCheckedChange={(v) => set("is_active", v)} />
            </div>
            <div className="flex items-start justify-between gap-4 rounded-lg border p-3">
              <div className="space-y-0.5">
                <Label htmlFor="mt-bot" className="text-sm font-medium">Default for the bot</Label>
                <p className="text-xs text-muted-foreground">The type the bot offers when the lead has not asked for something specific.</p>
              </div>
              <Switch id="mt-bot" checked={f.is_bot_default} onCheckedChange={(v) => set("is_bot_default", v)} />
            </div>
          </div>
        </div>
        <SheetFooter className="shrink-0 gap-2 border-t px-5 py-3 sm:space-x-0">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={submit} disabled={save.isPending}>{save.isPending && <Loader2Icon className="animate-spin" />} {type ? "Save changes" : "Create meeting type"}</Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

/**
 * Which audience segments (Business profile) this meeting type is for. The bot offers the type of the segment a lead matches, and falls back to the type
 * marked "Default for the bot" when the lead matches none or the segment has no type of its own. Empty means any lead.
 */
function SegmentPicker({ value, onChange }: { value: string[]; onChange: (ids: string[]) => void }) {
  const profile = useBusinessProfile();
  const segments = profile.data?.segments ?? [];
  return (
    <div className="space-y-2 rounded-lg border p-3" data-testid="segment-picker">
      <div className="space-y-0.5">
        <p className="text-sm font-medium">Audience segments</p>
        <p className="text-xs text-muted-foreground">
          The bot offers this type to a lead that matches one of these segments. Leave empty for any lead; the type marked "Default for the bot" is the fallback.
        </p>
      </div>
      {profile.isPending ? (
        <Skeleton className="h-8 w-full" />
      ) : profile.isError ? (
        <p className="text-xs text-destructive" role="alert">Could not load your segments. <button type="button" className="underline" onClick={() => profile.refetch()}>Try again</button></p>
      ) : segments.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          No audience segments yet. Add them in the <Link to={PROFILE_HREF} className="text-primary hover:underline">Business profile</Link> to match meeting types to the kind of lead.
        </p>
      ) : (
        <div role="group" aria-label="Audience segments" className="flex flex-wrap gap-2">
          {segments.map((s) => {
            const on = value.includes(s.id);
            return (
              <label key={s.id} className="flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5">
                <Checkbox checked={on} onCheckedChange={(c) => onChange(c ? [...value, s.id] : value.filter((x) => x !== s.id))} />
                {s.name}
                {s.is_primary && <span className="text-xs text-muted-foreground">primary</span>}
              </label>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Field({ id, label, error, help, children }: { id: string; label: string; error?: string; help?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {help && !error && <p className="text-xs text-muted-foreground">{help}</p>}
      {error && <p className="text-xs text-destructive" role="alert">{error}</p>}
    </div>
  );
}

