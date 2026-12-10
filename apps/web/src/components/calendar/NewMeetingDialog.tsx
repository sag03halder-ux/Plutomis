"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertCircleIcon, CheckIcon, ChevronsUpDownIcon, LinkIcon, Loader2Icon, UserRoundIcon, XIcon } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useCreateBooking, useHostZones, useMeetingTypes } from "@/hooks/useBooking";
import { useWorkspaceRole } from "@/hooks/useCrm";
import { bookingApi, bookingErrorMessage, isSlotConflict, type Booking, type MeetingType, type Slot } from "@/lib/api/booking-api";
import { leadsApi } from "@/lib/api/leads-api";
import { formatInstant } from "@/lib/calendar-time";
import { EMAIL_PATTERN } from "@/lib/booking-form";
import { cn } from "@/lib/utils";
import { FOCUS_RING, TimeZoneSelect } from "./calendar-ui";
import { leadFacts } from "./lead-link";
import { SlotPicker } from "./SlotPicker";

export interface LeadPreset {
  id: string;
  name: string;
  email?: string | null;
  personId?: string | null;
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  viewerTz: string;
  /** opened from a lead: the lead is chosen and cannot be changed */
  lead?: LeadPreset | null;
  onBooked?: (b: Booking) => void;
}

const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k-${Date.now()}-${Math.random().toString(36).slice(2)}`);

export function NewMeetingDialog({ open, onOpenChange, viewerTz, lead: preset, onBooked }: Props) {
  const { workspaceId } = useWorkspace();
  const { user } = useAuth();
  const { role } = useWorkspaceRole();
  const types = useMeetingTypes();
  const hostZones = useHostZones();
  const isAdmin = role === null || role === "owner" || role === "admin";

  const bookable = useMemo(() => (types.data ?? []).filter((t) => t.is_active && !t.link_only && t.host_user_id && (isAdmin || t.host_user_id === user?.id)), [types.data, isAdmin, user?.id]);

  const [lead, setLead] = useState<LeadPreset | null>(preset ?? null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [emailFromLead, setEmailFromLead] = useState(false);
  const [invite, setInvite] = useState(true);
  const [typeId, setTypeId] = useState<string>("");
  const [tz, setTz] = useState(viewerTz);
  const [slot, setSlot] = useState<Slot | null>(null);
  const [notes, setNotes] = useState("");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [refresh, setRefresh] = useState(0);
  const [formError, setFormError] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const key = useRef(newKey());

  useEffect(() => {
    if (!open) return;
    key.current = newKey();
    setLead(preset ?? null);
    setName(preset?.name ?? "");
    setEmail(preset?.email ?? "");
    setEmailFromLead(!!preset?.email);
    setInvite(!preset?.email);
    setSlot(null);
    setNotes("");
    setAnswers({});
    setFormError(null);
    setTouched(false);
    setTz(viewerTz);
    // the dialog resets only when it opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (open && !typeId && bookable.length > 0) setTypeId((bookable.find((t) => t.is_bot_default) ?? bookable[0]).id);
  }, [open, typeId, bookable]);

  const type: MeetingType | undefined = bookable.find((t) => t.id === typeId);
  useEffect(() => setSlot(null), [typeId]);
  const hostTz = type?.host_user_id ? hostZones.get(type.host_user_id) ?? null : null;

  const pickLead = (l: LeadPreset | null) => {
    setLead(l);
    if (l) {
      if (!name.trim()) setName(l.name);
      if (!email.trim() && l.email) {
        setEmail(l.email);
        setEmailFromLead(true);
        setInvite(false);
      }
    }
  };

  const emailOk = email.trim() === "" || EMAIL_PATTERN.test(email.trim());
  const missingRequired = (type?.questions ?? []).filter((q) => q.required && !(answers[q.id] ?? "").trim());
  const canSubmit = !!type && !!slot && name.trim().length > 0 && emailOk && missingRequired.length === 0;

  const create = useCreateBooking((b) => {
    onOpenChange(false);
    onBooked?.(b);
  });
  const submit = () => {
    setTouched(true);
    setFormError(null);
    if (!canSubmit || !type || !slot) return;
    const cleanEmail = email.trim().toLowerCase();
    create.mutate(
      {
        key: key.current,
        body: {
          meeting_type_id: type.id,
          starts_at: slot.starts_at,
          attendee_name: name.trim(),
          attendee_email: cleanEmail || null,
          // an address the host typed counts as confirmed only when the switch says so; one read from the lead record is never assumed
          attendee_email_confirmed: !!cleanEmail && invite,
          attendee_timezone: tz,
          lead_id: lead?.id ?? null,
          person_id: lead?.personId ?? null,
          notes: notes.trim() || null,
          answers: Object.fromEntries(Object.entries(answers).filter(([, v]) => v.trim())),
          offered_slot_token: slot.slot_token,
        },
      },
      {
        onError: (e) => {
          if (isSlotConflict(e)) {
            setSlot(null);
            setRefresh((n) => n + 1);
            key.current = newKey();
          }
          setFormError(bookingErrorMessage(e));
        },
      },
    );
  };

  const [linking, setLinking] = useState(false);
  const copyLeadLink = async () => {
    if (!lead || !type) return;
    setLinking(true);
    try {
      const { link } = await bookingApi.createLink({ meeting_type_id: type.id, lead_id: lead.id, attendee_email: invite && email.trim() ? email.trim().toLowerCase() : undefined });
      const url = `${window.location.origin}${link.path}`;
      try {
        await navigator.clipboard.writeText(url);
        toast.success("Link copied. It works once, for this lead, for 7 days.");
      } catch {
        toast.message("Copy this link", { description: url });
      }
    } catch (e) {
      toast.error(bookingErrorMessage(e));
    } finally {
      setLinking(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[94vh] w-full max-w-2xl flex-col gap-0 overflow-hidden p-0 max-sm:h-[100dvh] max-sm:max-h-none max-sm:max-w-none max-sm:rounded-none" data-testid="new-meeting-dialog">
        <DialogHeader className="shrink-0 border-b px-5 py-4 pr-12 text-left">
          <DialogTitle>New meeting</DialogTitle>
          <DialogDescription>Pick the person, the kind of meeting and one of the open times. Nothing is sent until you confirm.</DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {types.isPending ? (
            <p className="text-sm text-muted-foreground">Loading meeting types...</p>
          ) : bookable.length === 0 ? (
            <Alert>
              <AlertCircleIcon className="size-4" />
              <AlertDescription>
                There is no meeting type you can book yet. Create one under the Settings tab of the calendar, with its hours, and it will show up here.
              </AlertDescription>
            </Alert>
          ) : (
            <>
              <div className="space-y-1.5">
                <Label>Lead</Label>
                <LeadCombobox value={lead} onChange={pickLead} locked={!!preset} workspaceId={workspaceId} />
                <p className="text-xs text-muted-foreground">Optional. A linked lead gets the meeting on its timeline.</p>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="nm-name">Attendee name</Label>
                  <Input id="nm-name" value={name} maxLength={255} onChange={(e) => setName(e.target.value)} aria-invalid={touched && !name.trim()} autoComplete="off" />
                  {touched && !name.trim() && <p className="text-xs text-destructive" role="alert">Enter a name.</p>}
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="nm-email">Attendee email</Label>
                  <Input
                    id="nm-email"
                    type="email"
                    value={email}
                    maxLength={320}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      setEmailFromLead(false);
                      setInvite(true);
                    }}
                    aria-invalid={!emailOk}
                    autoComplete="off"
                  />
                  {!emailOk && <p className="text-xs text-destructive" role="alert">That does not look like an email address.</p>}
                </div>
              </div>

              <div className="flex items-start justify-between gap-4 rounded-lg border p-3">
                <div className="space-y-0.5">
                  <Label htmlFor="nm-invite" className="text-sm font-medium">Send a calendar invite to this address</Label>
                  <p className="text-xs text-muted-foreground">
                    {!email.trim()
                      ? "Without an email no Google invite is sent. The meeting is still saved."
                      : emailFromLead
                        ? "This address comes from the lead record and has not been confirmed with them. Turn this on only after you checked it."
                        : invite
                          ? "Google emails the invite once the meeting is booked."
                          : "No invite is sent. You can send one later."}
                  </p>
                </div>
                <Switch id="nm-invite" checked={!!email.trim() && invite} disabled={!email.trim() || !emailOk} onCheckedChange={setInvite} />
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="nm-type">Meeting type</Label>
                  <Select value={typeId} onValueChange={setTypeId}>
                    <SelectTrigger id="nm-type"><SelectValue placeholder="Choose a type" /></SelectTrigger>
                    <SelectContent>
                      {bookable.map((t) => (
                        <SelectItem key={t.id} value={t.id}>{t.name} ({t.duration_min} min)</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="nm-tz">Attendee's time zone</Label>
                  <TimeZoneSelect id="nm-tz" value={tz} onChange={(z) => { setTz(z); setSlot(null); }} className="w-full" />
                </div>
              </div>

              <div className="space-y-2">
                <Label>Open times</Label>
                <SlotPicker meetingTypeId={typeId || null} tz={tz} hostTz={hostTz} value={slot} onChange={setSlot} refreshKey={refresh} />
                {touched && !slot && <p className="text-xs text-destructive" role="alert">Pick a time.</p>}
              </div>

              {(type?.questions ?? []).length > 0 && (
                <div className="space-y-3">
                  <p className="text-sm font-medium">Questions</p>
                  {type!.questions.map((q) => (
                    <div key={q.id} className="space-y-1.5">
                      <Label htmlFor={`nm-q-${q.id}`}>{q.label}{q.required ? "" : " (optional)"}</Label>
                      {q.type === "textarea" ? (
                        <Textarea id={`nm-q-${q.id}`} rows={2} maxLength={2000} value={answers[q.id] ?? ""} onChange={(e) => setAnswers((a) => ({ ...a, [q.id]: e.target.value }))} />
                      ) : q.type === "select" ? (
                        <Select value={answers[q.id] ?? ""} onValueChange={(v) => setAnswers((a) => ({ ...a, [q.id]: v }))}>
                          <SelectTrigger id={`nm-q-${q.id}`}><SelectValue placeholder="Choose" /></SelectTrigger>
                          <SelectContent>{(q.options ?? []).map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}</SelectContent>
                        </Select>
                      ) : (
                        <Input id={`nm-q-${q.id}`} maxLength={2000} value={answers[q.id] ?? ""} onChange={(e) => setAnswers((a) => ({ ...a, [q.id]: e.target.value }))} />
                      )}
                      {touched && q.required && !(answers[q.id] ?? "").trim() && <p className="text-xs text-destructive" role="alert">This question needs an answer.</p>}
                    </div>
                  ))}
                </div>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="nm-notes">Notes (optional)</Label>
                <Textarea id="nm-notes" rows={2} maxLength={4000} value={notes} onChange={(e) => setNotes(e.target.value)} />
              </div>

              {slot && (
                <p className="rounded-md bg-muted/60 px-3 py-2 text-sm" aria-live="polite">
                  {formatInstant(Date.parse(slot.starts_at), tz)} for {name.trim() || "the attendee"}
                  {hostTz && hostTz !== tz ? `, ${formatInstant(Date.parse(slot.starts_at), hostTz)} for the host` : ""}.
                </p>
              )}
              {formError && (
                <Alert variant="destructive" role="alert">
                  <AlertCircleIcon className="size-4" />
                  <AlertDescription>{formError}</AlertDescription>
                </Alert>
              )}
            </>
          )}
        </div>

        <DialogFooter className="shrink-0 flex-col gap-2 border-t px-5 py-3 sm:flex-row sm:items-center sm:justify-between sm:space-x-0">
          {lead && type ? (
            <Button type="button" variant="ghost" size="sm" onClick={() => void copyLeadLink()} disabled={linking} className="justify-start">
              {linking ? <Loader2Icon className="animate-spin" /> : <LinkIcon />} Copy a booking link for them instead
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2 sm:justify-end">
            <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button onClick={submit} disabled={create.isPending || bookable.length === 0}>
              {create.isPending && <Loader2Icon className="animate-spin" />} Book meeting
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function LeadCombobox({ value, onChange, locked, workspaceId }: { value: LeadPreset | null; onChange: (l: LeadPreset | null) => void; locked: boolean; workspaceId: string | null }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebounced(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);

  const q = useQuery({
    queryKey: ["booking", workspaceId, "lead-search", debounced],
    enabled: open && !!workspaceId,
    retry: false,
    staleTime: 30_000,
    queryFn: async () => {
      const { data, error } = await leadsApi.listPage({ workspaceId: workspaceId!, search: debounced || undefined, limit: 8, orderBy: "recent" });
      if (error) throw new Error(error.message);
      return (data?.leads ?? []).map((l) => {
        const f = leadFacts(l as unknown as Record<string, any>);
        return { id: String((l as any).id), name: f.name ?? "Unnamed lead", email: f.email, headline: f.headline };
      });
    },
  });

  if (locked && value) {
    return (
      <div className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm">
        <UserRoundIcon className="size-4 text-muted-foreground" aria-hidden />
        <span className="font-medium">{value.name}</span>
      </div>
    );
  }
  return (
    <div className="flex gap-2">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button type="button" variant="outline" role="combobox" aria-expanded={open} aria-label="Lead" className={cn("min-w-0 flex-1 justify-between font-normal", FOCUS_RING)}>
            <span className="truncate">{value ? value.name : "Search your leads"}</span>
            <ChevronsUpDownIcon className="size-4 shrink-0 opacity-50" aria-hidden />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-[min(24rem,calc(100vw-2rem))] p-0">
          <Command shouldFilter={false}>
            <CommandInput value={text} onValueChange={setText} placeholder="Name, headline or company" aria-label="Search leads" />
            <CommandList>
              {q.isFetching && <div className="px-3 py-2 text-xs text-muted-foreground">Searching...</div>}
              {q.isError && <div className="px-3 py-2 text-xs text-destructive">The search failed. Try again.</div>}
              {!q.isFetching && !q.isError && <CommandEmpty>No lead matches.</CommandEmpty>}
              <CommandGroup>
                {(q.data ?? []).map((l) => (
                  <CommandItem
                    key={l.id}
                    value={l.id}
                    onSelect={() => {
                      onChange({ id: l.id, name: l.name, email: l.email });
                      setOpen(false);
                    }}
                  >
                    <CheckIcon className={cn("size-4", value?.id === l.id ? "opacity-100" : "opacity-0")} aria-hidden />
                    <span className="min-w-0">
                      <span className="block truncate text-sm">{l.name}</span>
                      {l.headline && <span className="block truncate text-xs text-muted-foreground">{l.headline}</span>}
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {value && (
        <Button type="button" variant="ghost" size="icon" aria-label="Remove the lead" onClick={() => onChange(null)}>
          <XIcon />
        </Button>
      )}
    </div>
  );
}
