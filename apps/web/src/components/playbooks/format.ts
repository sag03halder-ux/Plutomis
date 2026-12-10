import { BookOpenIcon, BrainIcon, BriefcaseIcon, CalendarPlusIcon, MailIcon, ReceiptTextIcon, SquareCheckBigIcon, type LucideIcon } from "lucide-react";
import type { Autonomy, Rule, Step, StepKind, Trigger } from "@/lib/api/playbooks-api";

export const TRIGGER_GROUPS: { label: string; items: { id: Trigger; label: string; when: string }[] }[] = [
  {
    label: "Leads",
    items: [
      { id: "lead_replied", label: "A lead replied", when: "Someone you contacted answers on LinkedIn or by email." },
      { id: "lead_interested", label: "A lead is interested", when: "A reply is marked qualified, by the reply bot or by a person." },
    ],
  },
  {
    label: "Meetings",
    items: [
      { id: "meeting_booked", label: "A meeting is booked", when: "A meeting with a lead is confirmed in your calendar." },
      { id: "meeting_reminder_due", label: "A meeting is coming up", when: "Shortly before a confirmed meeting starts. The timing is how long before the start." },
      { id: "meeting_held_positive", label: "A meeting went well", when: "A meeting was held and the call notes, or you, say it went well." },
      { id: "meeting_held_negative", label: "A meeting went badly or not now", when: "A meeting was held and it did not move forward." },
      { id: "meeting_no_show", label: "Nobody showed up", when: "A meeting is marked as a no-show, or the call notes say nobody came." },
    ],
  },
  {
    label: "Deals",
    items: [
      { id: "quote_created", label: "A quote was created", when: "A quote document is made from a meeting or a playbook." },
      { id: "deal_stage_changed", label: "A deal changed stage", when: "A deal moves to another stage." },
      { id: "deal_stalled", label: "A deal went quiet", when: "Checked once a day: open deals with no activity for as long as you set." },
      { id: "deal_won", label: "A deal was won", when: "A deal moves to a won stage." },
      { id: "deal_lost", label: "A deal was lost", when: "A deal moves to a lost stage." },
    ],
  },
  { label: "Setup", items: [{ id: "brain_check_high", label: "A high priority Brain check finding", when: "The Brain check opens a new high priority finding." }] },
];
export const TRIGGER_INFO = Object.fromEntries(TRIGGER_GROUPS.flatMap((g) => g.items.map((i) => [i.id, i]))) as Record<Trigger, { id: Trigger; label: string; when: string }>;
export const DEAL_OR_MEETING_TRIGGERS: Trigger[] = ["meeting_booked", "meeting_reminder_due", "meeting_held_positive", "meeting_held_negative", "meeting_no_show", "quote_created", "deal_stage_changed", "deal_stalled", "deal_won", "deal_lost"];

export const STEP_INFO: Record<StepKind, { label: string; icon: LucideIcon; hint: string }> = {
  create_task: { label: "Create a task", icon: SquareCheckBigIcon, hint: "A task for the owner of the lead or deal." },
  followup_message_draft: { label: "Draft a message", icon: MailIcon, hint: "A draft you review. It is never sent for you." },
  crm_update: { label: "Update the CRM", icon: BriefcaseIcon, hint: "A note, a field, a stage move or a next step date." },
  next_meeting_proposal: { label: "Propose the next meeting", icon: CalendarPlusIcon, hint: "Free times or a booking link. Nothing is booked without your click." },
  create_quote_doc: { label: "Draft a quote", icon: ReceiptTextIcon, hint: "From your quote template, with prices you marked as quotable only." },
  sop_suggestion: { label: "Suggest a change to an SOP", icon: BookOpenIcon, hint: "A suggestion with a visible diff. The document does not change until someone accepts it." },
  memory_proposal: { label: "Propose a memory", icon: BrainIcon, hint: "Something worth remembering about this account." },
};

export const VARIABLES: { id: string; label: string }[] = [
  { id: "first_name", label: "First name" }, { id: "full_name", label: "Full name" }, { id: "company", label: "Company" }, { id: "deal_title", label: "Deal title" },
  { id: "meeting_type", label: "Meeting type" }, { id: "meeting_date", label: "Meeting date" }, { id: "meeting_time", label: "Meeting time" }, { id: "owner_first_name", label: "Your first name" },
  { id: "stage_name", label: "Deal stage" }, { id: "days_silent", label: "Days without activity" },
];

export const AUTONOMY_LABEL: Record<Autonomy, string> = { off: "Off", suggest: "Suggest", act_with_undo: "Act with undo" };
export const AUTONOMY_HELP: Record<Autonomy, string> = {
  off: "Nothing is proposed.",
  suggest: "Every step waits in your inbox until you approve it. This is the safe default.",
  act_with_undo: "Tasks and CRM notes or fields are done by themselves and can be undone. Messages, quotes, meetings, stage moves and SOP changes still wait for you.",
};

export const stepLabel = (s: Step): string => {
  if (s.kind !== "crm_update") return STEP_INFO[s.kind].label;
  return s.op === "note" ? "Add a CRM note" : s.op === "field" ? "Set a CRM field" : s.op === "stage" ? "Move the deal to a stage" : "Set the next step date";
};

export function relTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "Never";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "Never";
  const s = Math.round((now - t) / 1000);
  if (s < 60) return "Just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d} day${d === 1 ? "" : "s"} ago`;
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" }).format(new Date(t));
}

/** "240" minutes as { n: 4, unit: "hours" } so the form shows what a person thinks in. */
export function splitMinutes(min: number): { n: number; unit: "minutes" | "hours" | "days" } {
  if (min > 0 && min % 1440 === 0) return { n: min / 1440, unit: "days" };
  if (min > 0 && min % 60 === 0) return { n: min / 60, unit: "hours" };
  return { n: min, unit: "minutes" };
}
export const toMinutes = (n: number, unit: "minutes" | "hours" | "days") => Math.round(n * (unit === "days" ? 1440 : unit === "hours" ? 60 : 1));

export const ruleToBody = (r: Rule) => ({ title: r.title, trigger: r.trigger, conditions: r.conditions, actions: r.actions, autonomy: r.autonomy, cooldown_hours: r.cooldown_hours, max_per_lead_per_week: r.max_per_lead_per_week, delay_minutes: r.delay_minutes, enabled: r.enabled });

export const REASON_TEXT: Record<string, string> = {
  conditions_not_met: "Its conditions do not hold for this one",
};
