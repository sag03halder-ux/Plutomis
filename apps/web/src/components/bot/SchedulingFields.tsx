/**
 * The Scheduling section of the Behaviour tab (B3): which meeting type the bot proposes, how many times it offers, when it reminds, and the
 * rule that is always on: it asks for the lead's email first and no calendar invite goes out until the lead confirmed that address.
 */
import { LockIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { Link } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useInvalidateBooking, useMeetingTypes } from "@/hooks/useBooking";
import { bookingApi } from "@/lib/api/booking-api";
import type { Effective, SchedulingSettings } from "@/lib/api/bot-api";
import { describeReminders } from "@/lib/bot-queue";
import { FieldBlock, Section } from "./BotBits";
import { Muted, NumberInput, ScopedField, type ScopeContext } from "./ScopedField";

const DEFAULTS = { slots_to_offer: 3, reminder_hours: [24, 1] };

function DefaultMeetingType({ canEdit }: { canEdit: boolean }) {
  const q = useMeetingTypes();
  const invalidate = useInvalidateBooking();
  const pick = useMutation({
    mutationFn: (id: string) => {
      const t = q.data?.find((x) => x.id === id);
      return bookingApi.updateMeetingType(id, { is_bot_default: true, version: t?.version });
    },
    onSuccess: () => {
      toast.success("Default meeting type changed");
      void invalidate();
    },
    onError: () => toast.error("We could not change the default meeting type"),
  });
  const types = (q.data ?? []).filter((t) => t.is_active);
  const current = types.find((t) => t.is_bot_default);
  const proposable = types.filter((t) => !t.link_only);
  return (
    <FieldBlock
      label="Meeting type the bot proposes"
      htmlFor="bot-meeting-type"
      help="The bot offers open times of this meeting type and books it after approval. A meeting type that only holds a link is shared as a link instead. Set up meeting types, hours and your calendar under Settings, Calendar."
    >
      {q.isPending ? (
        <p className="text-sm text-muted-foreground">Loading meeting types</p>
      ) : q.isError ? (
        <p role="alert" className="text-sm text-destructive">Meeting types could not be loaded. <button className="underline" onClick={() => void q.refetch()}>Try again</button></p>
      ) : types.length === 0 ? (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-dashed bg-muted/30 px-3 py-2.5 text-sm">
          <Muted>No meeting types yet, so the bot hands a request to meet to a person.</Muted>
          <Button asChild size="sm" variant="outline"><Link to="/settings?tab=calendar">Create a meeting type</Link></Button>
        </div>
      ) : (
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <Select value={current?.id ?? ""} disabled={!canEdit || pick.isPending} onValueChange={(v) => pick.mutate(v)}>
              <SelectTrigger id="bot-meeting-type" className="w-full sm:w-80"><SelectValue placeholder="Choose a default" /></SelectTrigger>
              <SelectContent>
                {types.map((t) => (
                  <SelectItem key={t.id} value={t.id}>{t.name}, {t.duration_min} min{t.link_only ? ", link only" : ""}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {current?.link_only && <Badge variant="outline" className="font-normal">shares a link</Badge>}
          </div>
          {!current && <p className="text-sm text-amber-700 dark:text-amber-300">No default yet, so the bot hands a request to meet to a person.</p>}
          {current && proposable.length === 0 && <p className="text-xs text-muted-foreground">Only link meeting types exist, so the bot can share the link but not book a time.</p>}
          <p className="text-xs text-muted-foreground">This is a workspace setting shared by every campaign.</p>
        </div>
      )}
    </FieldBlock>
  );
}

function OffersAndReminders({ ctx, effective }: { ctx: ScopeContext; effective?: Effective }) {
  const { draft, update, canEdit } = ctx;
  const f = effective?.fields.scheduling;
  const value: SchedulingSettings = draft.scheduling ?? {};
  const slots = value.slots_to_offer ?? DEFAULTS.slots_to_offer;
  const hours = value.reminder_hours ?? DEFAULTS.reminder_hours;
  const set = (patch: SchedulingSettings) => update({ scheduling: { ...value, ...patch } });
  const setHours = (next: number[]) => set({ reminder_hours: next });
  return (
    <ScopedField
      ctx={ctx}
      field="scheduling"
      contentField
      label="Times to offer and reminders"
      help="The bot offers two or three times in the lead's time zone. Reminders are drafts in your review queue, inside your working hours, and are skipped when the meeting is booked too late for them."
      result={f}
      display={f ? <span>Offers {f.value.slots_to_offer} times. Reminders: {describeReminders(f.value.reminder_hours)}.</span> : null}
      seed={() => ({ scheduling: { slots_to_offer: f?.value.slots_to_offer ?? DEFAULTS.slots_to_offer, reminder_hours: f?.value.reminder_hours ?? DEFAULTS.reminder_hours } })}
      editor={
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <label htmlFor="bot-slots" className="font-medium">Offer</label>
            <Select disabled={!canEdit} value={String(slots)} onValueChange={(v) => set({ slots_to_offer: Number(v) })}>
              <SelectTrigger id="bot-slots" className="w-24"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="2">2 times</SelectItem>
                <SelectItem value="3">3 times</SelectItem>
              </SelectContent>
            </Select>
            <span className="text-muted-foreground">in each proposal</span>
          </div>
          <div className="space-y-2">
            <p className="text-sm font-medium">Remind the lead before the meeting</p>
            {hours.length === 0 && <p className="text-sm text-muted-foreground">No reminders. Google's own invite reminders still apply.</p>}
            {hours.map((h, i) => (
              <div key={i} className="flex flex-wrap items-center gap-2 text-sm">
                <NumberInput id={`bot-reminder-${i}`} min={1} max={168} disabled={!canEdit} value={h} onChange={(v) => setHours(hours.map((x, j) => (j === i ? (v ?? 1) : x)))} />
                <label htmlFor={`bot-reminder-${i}`} className="text-muted-foreground">{h === 1 ? "hour" : "hours"} before{h % 24 === 0 ? ", at the same time of day" : ""}</label>
                {canEdit && <Button type="button" variant="ghost" size="icon" aria-label={`Remove reminder ${i + 1}`} onClick={() => setHours(hours.filter((_, j) => j !== i))}><Trash2Icon /></Button>}
              </div>
            ))}
            {canEdit && hours.length < 3 && (
              <Button type="button" size="sm" variant="outline" onClick={() => setHours([...hours, hours.includes(24) ? 2 : 24])}><PlusIcon /> Add a reminder</Button>
            )}
            {ctx.errors.scheduling && <p role="alert" className="text-sm text-destructive">{ctx.errors.scheduling}</p>}
          </div>
        </div>
      }
    />
  );
}

export function SchedulingFields({ ctx, effective }: { ctx: ScopeContext; effective?: Effective }) {
  const campaign = ctx.scope === "campaign";
  return (
    <Section title="Scheduling" description="How the bot books meetings. It never sends a calendar invite before the lead has given an email address and confirmed it.">
      <FieldBlock
        label="Ask for the email first"
        help="When a lead agrees to meet, the bot asks for the best email for the calendar invite, repeats it back once, and only then offers times and books. The address is saved on the lead after the lead confirms it. This cannot be turned off."
        chip={<Badge variant="outline" className="gap-1 font-normal"><LockIcon className="size-3" aria-hidden /> Always on</Badge>}
      >
        <div className="flex items-center gap-3">
          <Switch checked disabled aria-label="Ask for the email first, always on" />
          <span className="text-sm text-muted-foreground">Always on. Needs your approval in this release: you approve every message and every booking.</span>
        </div>
      </FieldBlock>
      <DefaultMeetingType canEdit={ctx.canEdit && !campaign} />
      <OffersAndReminders ctx={ctx} effective={effective} />
    </Section>
  );
}
