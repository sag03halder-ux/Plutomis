/**
 * The six lifecycle playbooks a user can enable (Settings, Playbooks, Library). Enabling one copies it into the workspace as a DRAFT playbook the user
 * edits and switches on: nothing is active until then. Every rule starts as "Suggest": its steps wait in the inbox for a click, and the messages are
 * drafts that go through the existing capped, suppression aware paths. Texts use only the {{variables}} of lib/playbooks.ts.
 * A test checks every template against the rule schema.
 */
import type { RuleInput } from "./playbooks.js";

type R = Pick<RuleInput, "title" | "trigger" | "actions"> & Partial<Pick<RuleInput, "conditions" | "cooldown_hours" | "delay_minutes" | "max_per_lead_per_week">>;
export type TemplateDef = { key: string; name: string; summary: string; when: string; rules: R[] };

export const PLAYBOOK_TEMPLATES: TemplateDef[] = [
    {
        key: "meeting_booked",
        name: "Meeting booked",
        summary: "A confirmation draft, a task to read the brief before the call, and a prep task.",
        when: "Every time a meeting with a lead is confirmed.",
        rules: [
            {
                title: "Confirmation draft", trigger: "meeting_booked", delay_minutes: 0,
                actions: [{ kind: "followup_message_draft", subject: "Confirming our call", style: "voice", body: "Hi {{first_name}}, thanks for booking time. I have us down for {{meeting_date}} at {{meeting_time}}. If anything changes, tell me and we will find another time." }],
            },
            {
                title: "Read the brief before the call", trigger: "meeting_reminder_due", delay_minutes: 120,
                actions: [{ kind: "create_task", title: "Read the brief for {{full_name}}", description: "Check their profile, the history so far and your talking points before the {{meeting_type}} at {{meeting_time}}.", due_in_days: 0 }],
            },
            {
                title: "Prepare for the call", trigger: "meeting_booked", delay_minutes: 0,
                actions: [{ kind: "create_task", title: "Prepare for the call with {{full_name}}", description: "Write down the three things you want to learn on the call.", due_in_days: 1 }],
            },
        ],
    },
    {
        key: "no_show",
        name: "No-show",
        summary: "A rebooking draft a few hours after a missed meeting, then a nurture task.",
        when: "When a meeting is marked as a no-show.",
        rules: [
            {
                title: "Rebooking draft after 4 hours", trigger: "meeting_no_show", delay_minutes: 240,
                actions: [
                    { kind: "followup_message_draft", subject: "Shall we find another time?", style: "voice", body: "Hi {{first_name}}, we missed each other today, no problem. Would you like to pick another time? I can send a few options." },
                    { kind: "next_meeting_proposal", purpose: "A new time after the missed call" },
                ],
            },
            {
                title: "Nurture task after 2 days", trigger: "meeting_no_show", delay_minutes: 2880,
                actions: [{ kind: "create_task", title: "Check in with {{full_name}} after the missed call", description: "If there was no answer to the rebooking message, decide whether to try once more or park this lead.", due_in_days: 1 }],
            },
        ],
    },
    {
        key: "meeting_went_well",
        name: "Meeting went well",
        summary: "A recap draft, a quote draft, the next meeting proposal and the deal stage move.",
        when: "When a meeting was held and the call notes or you say it went well.",
        rules: [
            {
                title: "Recap draft", trigger: "meeting_held_positive", delay_minutes: 30,
                actions: [{ kind: "followup_message_draft", subject: "Thanks for today", style: "voice", body: "Hi {{first_name}}, thank you for your time today. I will write down what we agreed and send it over. Tell me if I missed anything." }],
            },
            { title: "Quote draft", trigger: "meeting_held_positive", delay_minutes: 30, actions: [{ kind: "create_quote_doc", item_titles: [], scope_note: "Scope as discussed on the call with {{full_name}}." }] },
            { title: "Next meeting", trigger: "meeting_held_positive", delay_minutes: 30, actions: [{ kind: "next_meeting_proposal", purpose: "Next step after a good first call" }] },
            { title: "Move the deal forward", trigger: "meeting_held_positive", delay_minutes: 30, actions: [{ kind: "crm_update", op: "stage", stage_name: "Proposal" }] },
        ],
    },
    {
        key: "meeting_went_badly",
        name: "Meeting went badly or not now",
        summary: "An objection note, a nurture task and a date to check back.",
        when: "When a meeting was held and it did not move forward.",
        rules: [
            { title: "Objection note", trigger: "meeting_held_negative", delay_minutes: 0, actions: [{ kind: "crm_update", op: "note", note: "The meeting with {{full_name}} did not move forward. Write down the main objection and what would change their mind." }] },
            { title: "Nurture task", trigger: "meeting_held_negative", delay_minutes: 0, actions: [{ kind: "create_task", title: "Plan a nurture touch for {{full_name}}", description: "Decide what useful thing you can send in a few weeks.", due_in_days: 7 }] },
            { title: "Check back date", trigger: "meeting_held_negative", delay_minutes: 0, actions: [{ kind: "crm_update", op: "next_step_date", in_days: 45 }] },
        ],
    },
    {
        key: "closing",
        name: "Closing",
        summary: "The contract checklist tasks, an onboarding handoff task and a welcome message draft.",
        when: "When a deal is won.",
        rules: [
            {
                title: "Contract checklist", trigger: "deal_won", delay_minutes: 0,
                actions: [
                    { kind: "create_task", title: "Send the contract for {{deal_title}}", due_in_days: 1 },
                    { kind: "create_task", title: "Confirm the signed contract for {{deal_title}}", due_in_days: 5 },
                    { kind: "create_task", title: "Send the invoice for {{deal_title}}", due_in_days: 5 },
                ],
            },
            {
                title: "Onboarding handoff", trigger: "deal_won", delay_minutes: 0,
                actions: [
                    { kind: "create_task", title: "Hand {{full_name}} over to onboarding", description: "Share what was promised, who the contacts are and the agreed start date.", due_in_days: 2 },
                    { kind: "followup_message_draft", subject: "Welcome aboard", style: "voice", body: "Hi {{first_name}}, welcome aboard. Here is what happens next: we will be in touch to plan the start. Tell me if anything should change." },
                ],
            },
        ],
    },
    {
        key: "stalled_deal",
        name: "Stalled deal",
        summary: "A re-engagement draft and a risk note when a deal goes quiet.",
        when: "Once a day, for open deals with no activity for 14 days.",
        rules: [
            {
                title: "Re-engagement draft", trigger: "deal_stalled", conditions: { hours_since_last_touch_min: 24 * 14 }, delay_minutes: 0, cooldown_hours: 24 * 21,
                actions: [{ kind: "followup_message_draft", subject: "Still interested?", style: "voice", body: "Hi {{first_name}}, I wanted to check in on {{deal_title}}. Is it still a priority, or has something changed? Either answer helps." }],
            },
            {
                title: "Risk note", trigger: "deal_stalled", conditions: { hours_since_last_touch_min: 24 * 14 }, delay_minutes: 0, cooldown_hours: 24 * 21,
                actions: [{ kind: "crm_update", op: "note", note: "{{deal_title}} has had no activity for {{days_silent}} days. Risk: the deal may be going cold. Decide whether to push, park or close it." }],
            },
        ],
    },
];

export const templateByKey = (key: string): TemplateDef | undefined => PLAYBOOK_TEMPLATES.find((t) => t.key === key);
