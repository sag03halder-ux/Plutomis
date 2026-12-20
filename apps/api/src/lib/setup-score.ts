/**
 * The setup score of the proactive Pluto (migration 71): a deterministic checklist of what a workspace needs before outreach can run well, with weights,
 * a plain explanation and the next best step for each item. The state of every item is computed from facts read from existing tables (services/proactive/
 * setup.service.ts); this file is the pure part: the items, their weights, how facts become a state, and the order of the next steps.
 *
 * Honesty rules: an item is "done" only when the fact that proves it is true. A step that is half there is "partial" and counts for half its weight, with the
 * missing half named. Skipping a step for now hides it from the next steps for a week and never raises the score.
 */

export const SETUP_ITEM_KEYS = [
    "linkedin_account", "business_profile", "sop", "brain_check", "reply_bot", "booking", "calendar", "campaign", "content_automation", "email_inbox", "team",
] as const;
export type SetupItemKey = (typeof SETUP_ITEM_KEYS)[number];

export type SetupFacts = {
    accounts_total: number;
    accounts_healthy: number;
    profile_fields_filled: number; // of what_we_do, what_we_sell, how_we_sell
    profile_segments_with_titles: number;
    sops_with_role_and_job: number;
    sops_total: number;
    brain_check_runs: number;
    bot_configured: boolean;
    bot_published: boolean;
    schedules: number;
    active_meeting_types: number;
    calendar_connected: boolean;
    calendar_local_chosen: boolean;
    campaigns_total: number;
    campaigns_ready: number; // draft or running with a follow-up message and at least one working day
    content_keywords: number;
    email_inbox_connected: boolean;
    team_members: number;
    pending_invitations: number;
};

export type ItemState = "done" | "partial" | "todo";
export type CopilotAction =
    | { kind: "screen"; label: string; href: string }
    | { kind: "ask"; label: string; prompt: string; href: string }
    | { kind: "interview"; label: string; href: string };

export type ItemSpec = {
    key: SetupItemKey;
    label: string;
    weight: number;
    /** why it matters, one plain sentence */
    why: string;
    /** the keys that should be done before this one is suggested */
    after?: SetupItemKey[];
    action: CopilotAction;
    /** what Pluto cannot do for the person, so the button opens the screen instead */
    human_only?: boolean;
    evaluate: (f: SetupFacts) => { state: ItemState; detail: string };
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const SETUP_ITEMS: ItemSpec[] = [
    {
        key: "linkedin_account", label: "Connect a healthy LinkedIn account", weight: 15, human_only: true,
        why: "Every campaign sends from a connected account. Connecting an account is always your decision.",
        action: { kind: "screen", label: "Open Accounts", href: "/accounts" },
        evaluate: (f) => f.accounts_healthy > 0
            ? { state: "done", detail: `${plural(f.accounts_healthy, "account is", "accounts are")} connected and healthy.` }
            : f.accounts_total > 0 ? { state: "partial", detail: "An account is connected but needs reconnecting before it can send." } : { state: "todo", detail: "No LinkedIn account is connected." },
    },
    {
        key: "business_profile", label: "Complete your Business Profile", weight: 12,
        why: "The profile is what every AI job reads: who you sell to, what you sell and what you never say.",
        action: { kind: "interview", label: "Do it with Pluto", href: "/copilot?interview=1" },
        evaluate: (f) => f.profile_fields_filled >= 2 && f.profile_segments_with_titles > 0
            ? { state: "done", detail: "Company text and at least one audience segment with job titles are filled in." }
            : f.profile_fields_filled > 0 || f.profile_segments_with_titles > 0
                ? { state: "partial", detail: f.profile_segments_with_titles > 0 ? "The company text is thin." : "No audience segment with job titles yet." }
                : { state: "todo", detail: "The profile is empty." },
    },
    {
        key: "sop", label: "Add an SOP with a role and a job", weight: 8,
        why: "A written SOP tells the AI how you sell. It needs a role (SOP, playbook ...) and a job so the right AI reads it.",
        action: { kind: "screen", label: "Open Docs", href: "/docs" },
        evaluate: (f) => f.sops_with_role_and_job > 0
            ? { state: "done", detail: `${plural(f.sops_with_role_and_job, "doc has", "docs have")} a role and an AI job.` }
            : f.sops_total > 0 ? { state: "partial", detail: "A doc exists but has no AI job yet." } : { state: "todo", detail: "No SOP yet." },
    },
    {
        key: "brain_check", label: "Run a Brain check", weight: 5, after: ["business_profile"],
        why: "It compares your SOP and profile with the real setup and lists what disagrees.",
        action: { kind: "ask", label: "Do it with Pluto", prompt: "Run a Brain check and tell me what to fix first", href: "/settings?tab=business-profile&view=brain-check" },
        evaluate: (f) => f.brain_check_runs > 0 ? { state: "done", detail: "A Brain check has run." } : { state: "todo", detail: "The Brain check has not run yet." },
    },
    {
        key: "reply_bot", label: "Set up and publish the reply bot", weight: 10,
        why: "The bot answers replies within your rules. It stays in draft until you publish it.",
        action: { kind: "ask", label: "Do it with Pluto", prompt: "Set up my reply bot draft from my business profile", href: "/bot" },
        evaluate: (f) => f.bot_published ? { state: "done", detail: "The reply bot is configured and published." } : f.bot_configured ? { state: "partial", detail: "Configured but not published. Publishing is your decision." } : { state: "todo", detail: "The reply bot has no configuration." },
    },
    {
        key: "booking", label: "Set availability and a meeting type", weight: 10,
        why: "Booked meetings need hours you are free and a meeting type with a length.",
        action: { kind: "ask", label: "Do it with Pluto", prompt: "Propose a meeting type for my main audience", href: "/calendar?tab=settings" },
        evaluate: (f) => f.schedules > 0 && f.active_meeting_types > 0
            ? { state: "done", detail: "Availability and an active meeting type exist." }
            : f.schedules > 0 || f.active_meeting_types > 0 ? { state: "partial", detail: f.schedules > 0 ? "Availability is set but no meeting type is active." : "A meeting type exists but there is no availability." } : { state: "todo", detail: "No availability and no meeting type." },
    },
    {
        key: "calendar", label: "Connect a calendar or choose local mode on purpose", weight: 5, human_only: true,
        why: "With a connected calendar, busy times block slots. Local mode records meetings in Plutomis only.",
        action: { kind: "screen", label: "Open Calendar settings", href: "/calendar?tab=settings" },
        evaluate: (f) => f.calendar_connected ? { state: "done", detail: "A calendar is connected." } : f.calendar_local_chosen ? { state: "done", detail: "Local mode, chosen on purpose." } : { state: "todo", detail: "No calendar is connected and local mode was not chosen." },
    },
    {
        key: "campaign", label: "Have a campaign with a follow-up and working hours", weight: 15, after: ["linkedin_account"],
        why: "A campaign without a follow-up step or working hours cannot do its job. Pluto only makes drafts: you press Start.",
        action: { kind: "ask", label: "Do it with Pluto", prompt: "Set up outreach for my main audience as a campaign draft", href: "/campaigns" },
        evaluate: (f) => f.campaigns_ready > 0 ? { state: "done", detail: `${plural(f.campaigns_ready, "campaign has", "campaigns have")} a follow-up message and working hours.` }
            : f.campaigns_total > 0 ? { state: "partial", detail: "A campaign exists but lacks a follow-up message or a working day." } : { state: "todo", detail: "No campaign yet." },
    },
    {
        key: "content_automation", label: "Set up content automation", weight: 8,
        why: "Keywords, voice and a schedule let the content agent find posts to comment on and write drafts.",
        action: { kind: "screen", label: "Open Content setup", href: "/content-automation" },
        evaluate: (f) => f.content_keywords > 0 ? { state: "done", detail: `${plural(f.content_keywords, "keyword is", "keywords are")} set.` } : { state: "todo", detail: "No keywords yet." },
    },
    {
        key: "email_inbox", label: "Connect an email inbox", weight: 6, human_only: true,
        why: "Email replies and follow-ups land next to your LinkedIn conversations.",
        action: { kind: "screen", label: "Open Inbox", href: "/inbox" },
        evaluate: (f) => f.email_inbox_connected ? { state: "done", detail: "An email inbox is connected." } : { state: "todo", detail: "No email inbox is connected." },
    },
    {
        key: "team", label: "Invite your team", weight: 6, human_only: true,
        why: "Teammates can answer replies and own meetings. Inviting people is always your decision.",
        action: { kind: "screen", label: "Open Members", href: "/members-settings" },
        evaluate: (f) => f.team_members >= 2 ? { state: "done", detail: `${plural(f.team_members, "person is", "people are")} on the team.` } : f.pending_invitations > 0 ? { state: "partial", detail: `${plural(f.pending_invitations, "invitation is", "invitations are")} waiting to be accepted.` } : { state: "todo", detail: "You are the only member." },
    },
];

export const TOTAL_WEIGHT = SETUP_ITEMS.reduce((s, i) => s + i.weight, 0);
/** Workspaces under this score see the setup card on Today until a person closes it. */
export const SETUP_CARD_THRESHOLD = 80;
export const SKIP_DAYS = 7;

export type SetupItemView = {
    key: SetupItemKey;
    label: string;
    weight: number;
    why: string;
    state: ItemState;
    detail: string;
    points: number;
    skipped_until: string | null;
    action: CopilotAction;
    human_only: boolean;
};
export type SetupScore = {
    score: number;
    total_weight: number;
    items: SetupItemView[];
    /** the key of the best next step, or null when nothing is left (or everything left is skipped) */
    next: SetupItemKey | null;
    done: number;
    computed_at: string;
};

export function computeSetupScore(facts: SetupFacts, skipped: Partial<Record<SetupItemKey, string>> = {}, now = new Date()): SetupScore {
    const items: SetupItemView[] = SETUP_ITEMS.map((spec) => {
        const r = spec.evaluate(facts);
        const until = skipped[spec.key];
        const active = until && new Date(until).getTime() > now.getTime() ? until : null;
        return {
            key: spec.key, label: spec.label, weight: spec.weight, why: spec.why, state: r.state, detail: r.detail, points: r.state === "done" ? spec.weight : r.state === "partial" ? spec.weight / 2 : 0,
            skipped_until: r.state === "done" ? null : active, action: spec.action, human_only: !!spec.human_only,
        };
    });
    const score = Math.round((items.reduce((s, i) => s + i.points, 0) / TOTAL_WEIGHT) * 100);
    const doneKeys = new Set(items.filter((i) => i.state === "done").map((i) => i.key));
    const candidates = items.filter((i) => i.state !== "done" && !i.skipped_until);
    const ready = candidates.filter((i) => (SETUP_ITEMS.find((s) => s.key === i.key)!.after ?? []).every((k) => doneKeys.has(k)));
    // a partly done item comes before an untouched one of the same weight; then the bigger weight
    const order = (ready.length ? ready : candidates).sort((a, b) => b.weight - a.weight || (a.state === "partial" ? -1 : 1) - (b.state === "partial" ? -1 : 1) || (a.key < b.key ? -1 : 1));
    return { score, total_weight: TOTAL_WEIGHT, items, next: order[0]?.key ?? null, done: doneKeys.size, computed_at: now.toISOString() };
}

export function readSkipped(raw: unknown, now = new Date()): Partial<Record<SetupItemKey, string>> {
    let v: any = raw;
    if (typeof raw === "string") {
        try { v = JSON.parse(raw); } catch { v = null; }
    }
    const out: Partial<Record<SetupItemKey, string>> = {};
    if (v && typeof v === "object") for (const k of SETUP_ITEM_KEYS) if (typeof v[k] === "string" && new Date(v[k]).getTime() > now.getTime()) out[k] = v[k];
    return out;
}
