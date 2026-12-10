"use client";

import { useRef, useState } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { AlertCircleIcon, ArrowRightIcon, CalendarIcon, Loader2Icon, WifiOffIcon } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { FOCUS_RING } from "@/components/calendar/calendar-ui";
import { PublicApiError, type PublicBooking, type PublicSlot } from "@/lib/api/booking-public-api";
import type { Question } from "@/lib/api/booking-api";
import { zoneShort, type SafeLink } from "@/lib/booking-public-media";
import { browserTimeZone, canonicalZone, formatClock, formatDayLong, localDateOf } from "@/lib/calendar-time";
import { isEmail } from "@/lib/booking-form";
import { prefersHour12, publicErrorMessage } from "@/lib/public-booking";
import { cn } from "@/lib/utils";
import { Confirmation } from "./Confirmation";
import { usePageLayout } from "./layout";
import { MeetingCard, type MeetingInfo } from "./MeetingCard";
import { STEP_IN, StepHeading, useOnline } from "./parts";
import { TimeChooser, type RangeResult } from "./TimeChooser";

export interface FlowMeetingType extends MeetingInfo {
  questions: Question[];
}

export interface SubmitPayload {
  slot: PublicSlot;
  name: string;
  email: string;
  tz: string;
  notes: string;
  answers: Record<string, string>;
  idempotencyKey: string;
  honeypot: string;
}

export type FlowPhase = "pick" | "details" | "done";

interface Props {
  hostName: string;
  meetingType: FlowMeetingType;
  scope: string;
  /** link flow: the host stored the lead's email on the link, so the field may stay empty */
  emailOptional?: boolean;
  prefillName?: string | null;
  loadRange: (range: { from: string; to: string }, tz: string) => Promise<RangeResult>;
  submit: (p: SubmitPayload) => Promise<PublicBooking>;
  /** the host's own zone when the API says it */
  hostTimeZone?: string | null;
  hostLinks?: SafeLink[];
  onBack?: () => void;
  externalUrl?: string | null;
  onPhase?: (phase: FlowPhase) => void;
  /** drawn above the confirmation (the host's cover and photo) */
  doneHero?: React.ReactNode;
  /** the host's settings preview: made-up times, nothing can be booked */
  preview?: boolean;
}

const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k-${Date.now()}-${Math.random().toString(36).slice(2)}`);

const FIELD = "h-12 rounded-xl bg-card text-base md:text-base";

/** Pick a time, fill in the form, confirm. A taken time sends the visitor back to fresh times with a plain message and keeps what they typed. */
export function PublicBookingFlow({ hostName, meetingType, scope, emailOptional, prefillName, loadRange, submit, hostTimeZone, hostLinks, onBack, externalUrl, onPhase, doneHero, preview }: Props) {
  // the settings preview has no query client and never reaches the code that needs one
  let qc: QueryClient | null = null;
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    qc = useQueryClient();
  } catch {
    qc = null;
  }
  const layout = usePageLayout();
  const phone = layout === "phone";
  const online = useOnline();
  const [tz, setTz] = useState(() => browserTimeZone());
  const [hour12, setHour12] = useState(() => prefersHour12());
  const [hostZone, setHostZone] = useState<string | null>(hostTimeZone ?? null);
  const [slot, setSlot] = useState<PublicSlot | null>(null);
  const [step, setStepState] = useState<FlowPhase>("pick");
  const [changed, setChanged] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [name, setName] = useState(prefillName ?? "");
  const [email, setEmail] = useState("");
  const [notes, setNotes] = useState("");
  const [honeypot, setHoneypot] = useState("");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [booking, setBooking] = useState<PublicBooking | null>(null);
  const key = useRef(newKey());

  const setStep = (s: FlowPhase) => {
    setStepState(s);
    setChanged(true);
    onPhase?.(s);
  };

  const validate = () => {
    const e: Record<string, string> = {};
    if (!name.trim()) e.name = "Enter your name.";
    if (!email.trim() ? !emailOptional : !isEmail(email)) e.email = email.trim() ? "That does not look like an email address." : "Enter your email so the invite can reach you.";
    for (const q of meetingType.questions) if (q.required && !(answers[q.id] ?? "").trim()) e[`q_${q.id}`] = "Please answer this question.";
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const confirm = async () => {
    if (!slot || submitting || preview) return;
    setFormError(null);
    if (!validate()) return;
    setSubmitting(true);
    try {
      const result = await submit({ slot, name: name.trim(), email: email.trim(), tz, notes: notes.trim(), answers: Object.fromEntries(Object.entries(answers).filter(([, v]) => v.trim())), idempotencyKey: key.current, honeypot });
      setBooking(result);
      setStep("done");
      window.scrollTo?.({ top: 0 });
    } catch (err) {
      if (err instanceof PublicApiError && err.slotGone) {
        // somebody else took the time: fresh times, nothing selected, a new key for the next try
        setNotice(publicErrorMessage(err));
        setSlot(null);
        setStep("pick");
        setRefresh((n) => n + 1);
        key.current = newKey();
        void qc?.invalidateQueries({ queryKey: ["public-slots"] });
      } else if (err instanceof PublicApiError && err.violations.length > 0) {
        const fe: Record<string, string> = {};
        for (const v of err.violations) {
          const f = v.field.replace("attendee_", "");
          if (f === "email" || f === "name") fe[f] = v.message.replace(/^[a-z_.0-9]+: /i, "");
        }
        setErrors(fe);
        setFormError(Object.keys(fe).length ? "Please check the highlighted fields." : publicErrorMessage(err));
      } else {
        setFormError(err instanceof PublicApiError ? publicErrorMessage(err) : "Something went wrong. Please try again.");
      }
    } finally {
      setSubmitting(false);
    }
  };

  const pad = phone ? "px-5 py-6" : "px-8 py-8";

  if (step === "done" && booking) {
    return (
      <div>
        {doneHero}
        <div className={cn(phone ? "px-5 pb-10 pt-5" : "px-8 pb-12 pt-6")}>
          <Confirmation booking={booking} hostName={hostName} tz={tz} hour12={hour12} hostTimeZone={hostZone} preview={preview} />
        </div>
      </div>
    );
  }

  const inDetails = step === "details" && !!slot;
  const starts = slot ? Date.parse(slot.starts_at) : 0;

  const bar = phone && (slot || inDetails) && (
    <div className="sticky bottom-0 z-20 -mx-5 mt-auto animate-in slide-in-from-bottom-2 fade-in-0 duration-200 motion-reduce:animate-none border-t bg-card/95 px-5 pt-3 backdrop-blur supports-[backdrop-filter]:bg-card/85" style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }} data-testid="sticky-bar">
      {slot && !inDetails && (
        <p className="mb-2 flex items-center gap-2 text-sm text-muted-foreground">
          <CalendarIcon className="size-4 shrink-0" aria-hidden />
          <span className="min-w-0 truncate"><span className="font-medium text-foreground">{formatDayLong(localDateOf(starts, tz)).replace(/ \d{4}$/, "")}</span>, {formatClock(starts, tz, hour12)} {zoneShort(starts, tz)}</span>
        </p>
      )}
      {inDetails ? (
        <Button key="confirm" type="submit" form="bk-details-form" size="lg" className="h-12 w-full gap-2 rounded-xl text-base" disabled={submitting || preview}>
          {submitting && <Loader2Icon className="animate-spin" />} Confirm booking
        </Button>
      ) : (
        <Button key="continue" type="button" size="lg" className="h-12 w-full gap-2 rounded-xl text-base" disabled={!slot} onClick={() => slot && setStep("details")}>
          Continue <ArrowRightIcon />
        </Button>
      )}
    </div>
  );

  const content = (
    <div className="min-w-0">
      {!online && (
        <Alert role="status" className="mb-4 rounded-xl">
          <WifiOffIcon className="size-4" />
          <AlertDescription>You are offline. You can keep going, but booking needs a connection.</AlertDescription>
        </Alert>
      )}
      {notice && (
        <Alert role="alert" className="mb-4 rounded-xl border-amber-500/40 bg-amber-500/5">
          <AlertCircleIcon className="size-4 text-amber-600" />
          <AlertDescription>{notice} Your details are saved.</AlertDescription>
        </Alert>
      )}
      {externalUrl ? (
        <p className="rounded-2xl border border-dashed p-6 text-sm text-muted-foreground">This meeting is booked on another page. Use the button to continue.</p>
      ) : inDetails ? (
        <form
          id="bk-details-form"
          noValidate
          className={cn("space-y-5", STEP_IN)}
          onSubmit={(e) => {
            e.preventDefault();
            void confirm();
          }}
          aria-labelledby="bk-details-h"
        >
          <div id="bk-details-h"><StepHeading focusOnMount className={phone ? "text-lg" : undefined}>Your details</StepHeading></div>
          <div className="flex items-center justify-between gap-3 rounded-2xl border bg-muted/40 px-4 py-3.5">
            <div className="flex min-w-0 items-center gap-3">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-card text-foreground shadow-sm ring-1 ring-border"><CalendarIcon className="size-5" aria-hidden /></span>
              <div className="min-w-0 text-sm">
                <p className="font-semibold">{formatDayLong(localDateOf(starts, tz)).replace(/ \d{4}$/, "")}</p>
                <p className="tabular-nums text-foreground/80">{formatClock(starts, tz, hour12)} to {formatClock(Date.parse(slot!.ends_at), tz, hour12)} {zoneShort(starts, tz)}</p>
                <p className="truncate text-xs text-muted-foreground">{tz.replace(/_/g, " ")}</p>
              </div>
            </div>
            <Button type="button" variant="ghost" size="sm" className="shrink-0 rounded-lg" onClick={() => setStep("pick")}>Change time</Button>
          </div>

          {hostZone && canonicalZone(hostZone) !== canonicalZone(tz) && (
            <p className="-mt-2 text-xs text-muted-foreground">For {hostName} this is {formatClock(starts, hostZone, hour12)} {zoneShort(starts, hostZone)} ({hostZone.replace(/_/g, " ")}).</p>
          )}

          <div className="space-y-2">
            <Label htmlFor="pb-name">Your name</Label>
            <Input id="pb-name" value={name} maxLength={255} autoComplete="name" aria-invalid={!!errors.name} aria-describedby={errors.name ? "pb-name-err" : undefined} onChange={(e) => setName(e.target.value)} className={FIELD} />
            {errors.name && <p id="pb-name-err" className="text-sm text-destructive" role="alert">{errors.name}</p>}
          </div>
          <div className="space-y-2">
            <Label htmlFor="pb-email">Your email{emailOptional ? " (optional)" : ""}</Label>
            <Input id="pb-email" type="email" inputMode="email" value={email} maxLength={320} autoComplete="email" aria-invalid={!!errors.email} aria-describedby={errors.email ? "pb-email-err" : "pb-email-help"} onChange={(e) => setEmail(e.target.value)} className={FIELD} />
            {errors.email ? <p id="pb-email-err" className="text-sm text-destructive" role="alert">{errors.email}</p> : <p id="pb-email-help" className="text-xs text-muted-foreground">The calendar invite is sent here. Nobody else is invited.</p>}
          </div>

          {meetingType.questions.map((q) => (
            <div key={q.id} className="space-y-2">
              <Label htmlFor={`pb-q-${q.id}`}>{q.label}{q.required ? "" : " (optional)"}</Label>
              {q.type === "textarea" ? (
                <Textarea id={`pb-q-${q.id}`} rows={3} maxLength={2000} value={answers[q.id] ?? ""} aria-invalid={!!errors[`q_${q.id}`]} onChange={(e) => setAnswers((a) => ({ ...a, [q.id]: e.target.value }))} className="rounded-xl bg-card text-base md:text-base" />
              ) : q.type === "select" ? (
                <Select value={answers[q.id] ?? ""} onValueChange={(v) => setAnswers((a) => ({ ...a, [q.id]: v }))}>
                  <SelectTrigger id={`pb-q-${q.id}`} className={FIELD} aria-invalid={!!errors[`q_${q.id}`]}><SelectValue placeholder="Choose" /></SelectTrigger>
                  <SelectContent>{(q.options ?? []).map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}</SelectContent>
                </Select>
              ) : (
                <Input id={`pb-q-${q.id}`} maxLength={2000} value={answers[q.id] ?? ""} aria-invalid={!!errors[`q_${q.id}`]} onChange={(e) => setAnswers((a) => ({ ...a, [q.id]: e.target.value }))} className={FIELD} />
              )}
              {errors[`q_${q.id}`] && <p className="text-sm text-destructive" role="alert">{errors[`q_${q.id}`]}</p>}
            </div>
          ))}

          <div className="space-y-2">
            <Label htmlFor="pb-notes">Anything to share before the meeting? (optional)</Label>
            <Textarea id="pb-notes" rows={3} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} className="rounded-xl bg-card text-base md:text-base" />
          </div>

          {/* a field real visitors never see or reach: a script that fills every input is turned away */}
          <div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
            <label>Website<input tabIndex={-1} autoComplete="off" name="website" value={honeypot} onChange={(e) => setHoneypot(e.target.value)} /></label>
          </div>

          {formError && (
            <Alert variant="destructive" role="alert" className="rounded-xl">
              <AlertCircleIcon className="size-4" />
              <AlertDescription>{formError}</AlertDescription>
            </Alert>
          )}
          <p className="text-xs leading-relaxed text-muted-foreground">By booking you agree that {hostName} will see these details. They are used only to arrange this meeting.</p>
          {!phone && (
            <div>
              <Button type="submit" size="lg" className={cn("h-12 w-full gap-2 rounded-xl text-base", FOCUS_RING)} disabled={submitting || preview}>
                {submitting && <Loader2Icon className="animate-spin" />} Confirm booking
              </Button>
              {preview && <p className="mt-2 text-center text-xs text-muted-foreground">This is a preview, so nothing can be booked here.</p>}
            </div>
          )}
          {phone && preview && <p className="text-center text-xs text-muted-foreground">This is a preview, so nothing can be booked here.</p>}
        </form>
      ) : (
        <TimeChooser
          scope={scope}
          tz={tz}
          hour12={hour12}
          loadRange={loadRange}
          selected={slot}
          refreshKey={refresh}
          sample={preview}
          durationMin={meetingType.duration_min}
          hostName={hostName}
          hostLinks={hostLinks}
          onHostZone={setHostZone}
          focusHeading={changed}
          onSelect={(s) => {
            setSlot(s);
            if (s) setNotice(null);
          }}
          onContinue={() => slot && setStep("details")}
        />
      )}
    </div>
  );

  return (
    <div className={cn("flex flex-1 flex-col", pad)}>
      {layout === "desktop" ? (
        <div className="grid grid-cols-[19rem_minmax(0,1fr)] items-start gap-10">
          <MeetingCard meeting={meetingType} hostName={hostName} tz={tz} onTz={(z) => { setTz(z); setSlot(null); }} hour12={hour12} onHour12={setHour12} onBack={onBack} externalUrl={externalUrl} hideZone={inDetails} />
          {content}
        </div>
      ) : (
        <>
          <MeetingCard meeting={meetingType} hostName={hostName} tz={tz} onTz={(z) => { setTz(z); setSlot(null); }} hour12={hour12} onHour12={setHour12} onBack={onBack} externalUrl={externalUrl} hideZone={inDetails} />
          {layout === "tablet" && <div className="h-6" />}
          {content}
        </>
      )}
      {!externalUrl && bar}
    </div>
  );
}
