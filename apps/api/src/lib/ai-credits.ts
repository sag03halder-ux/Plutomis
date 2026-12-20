/**
 * AI credits: the pure rules. No I/O, no clock of its own (every function takes `now`). Design and rationale: v2/docs/ai-credits.md.
 *
 * One credit is 5 paise (INR 0.05) of internal cost. A person is charged a FLAT number of credits per action type, never per token.
 */

export type CreditsMode = "off" | "shadow" | "enforce";
export type ScopeType = "org" | "user";
export type Scope = { type: ScopeType; id: string };
export type Pool = "plan" | "addon";

export const CREDIT_CATEGORIES = ["xupy", "build", "replies", "followups", "content", "meetings", "leads", "knowledge"] as const;
export type CreditCategory = (typeof CREDIT_CATEGORIES)[number];

/** What the customer sees for each category (plain words, no vendor or model names). */
export const CATEGORY_LABELS: Record<CreditCategory, string> = {
    xupy: "Pluto assistant",
    build: "Setup and campaign building",
    replies: "Replies",
    followups: "Follow-ups",
    content: "Content",
    meetings: "Meetings",
    leads: "Lead insights",
    knowledge: "Knowledge and SOPs",
};

export function parseMode(raw: unknown): CreditsMode {
    const v = String(raw ?? "").trim().toLowerCase();
    return v === "shadow" || v === "enforce" ? v : "off";
}

/** The mode that applies to one account: its own override when it has one, else the server-wide AI_CREDITS_MODE. */
export function effectiveMode(globalMode: CreditsMode, override: string | null | undefined): CreditsMode {
    const o = String(override ?? "").trim().toLowerCase();
    return o === "off" || o === "shadow" || o === "enforce" ? o : globalMode;
}

// ---- billing snapshot -> period ------------------------------------------------------------------------------------------------------

/** `lifetime`: no live provider subscription, but lifetime seats from redeemed AppSumo codes (migration 193). */
export type BillingKind = "paid" | "trial" | "ended" | "unbilled" | "lifetime";

/** The plan row that prices one redeemed AppSumo code (credits_per_seat = credits a month per code). */
export const LIFETIME_PLAN_KEY = "appsumo_lifetime";

/** What the billing owner's profile says (the columns Stripe and Razorpay already write). */
export interface BillingSnapshot {
    status: string;
    expires: Date | null;
    seats: number;
    currency: string;
    /** a customer-specific plan (user_profiles.razorpay_seat_plan_id) */
    special: boolean;
    /** the owner has any subscription history at all (a subscription id on file, or a status other than inactive) */
    everSubscribed: boolean;
    /** seats from redeemed AppSumo codes (part of `seats`); 0 or absent for everyone else */
    lifetimeSeats?: number;
    /** the first redemption: a lifetime-only account's credit month starts on this day of the month */
    lifetimeSince?: Date | null;
}

export function billingKind(b: BillingSnapshot | null): BillingKind {
    if (!b) return "unbilled";
    const status = (b.status || "inactive").toLowerCase();
    if (status === "trialing") return "trial";
    if (status === "active" || status === "past_due") return "paid";
    // no live provider subscription, but lifetime seats (AppSumo codes): their own allowance, whatever the stored status says
    if ((b.lifetimeSeats ?? 0) > 0) return "lifetime";
    // canceled, expired, unpaid... had a subscription once: no allowance. Never subscribed: nothing to bill, see AI_CREDITS_UNBILLED.
    return b.everSubscribed || b.seats > 0 ? "ended" : "unbilled";
}

export function addMonthsUtc(d: Date, months: number): Date {
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth() + months;
    const targetYear = y + Math.floor(m / 12);
    const targetMonth = ((m % 12) + 12) % 12;
    const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
    return new Date(Date.UTC(targetYear, targetMonth, Math.min(d.getUTCDate(), lastDay), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds()));
}

export interface Period {
    key: string;
    start: Date;
    end: Date;
}

const dayKey = (d: Date) => d.toISOString().slice(0, 10);

/**
 * The credit period of a billing snapshot. A paid period is the month ending at `subscription_expires` (the date the provider says the current
 * month ends). When that date is already past (a late webhook), the period rolls forward by whole months, so the allowance does not stop; when the
 * provider's own date arrives it is the same date and the same key. A trial is one period that ends with the trial. Others have no period.
 */
export function periodFor(b: BillingSnapshot | null, now: Date, trialDays = 5): Period | null {
    const kind = billingKind(b);
    if (kind === "trial" && b) {
        const ends = b.expires && b.expires.getTime() > now.getTime() ? b.expires : new Date(now.getTime() + trialDays * 86400_000);
        return { key: `trial:${dayKey(ends)}`, start: new Date(ends.getTime() - trialDays * 86400_000), end: ends };
    }
    if (kind === "paid" && b) {
        let end = b.expires ? new Date(b.expires.getTime()) : null;
        if (!end) {
            // no date on file: the calendar month
            end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
        }
        let guard = 0;
        while (end.getTime() <= now.getTime() && guard++ < 48) end = addMonthsUtc(end, 1);
        return { key: `p:${dayKey(end)}`, start: addMonthsUtc(end, -1), end };
    }
    if (kind === "lifetime" && b) {
        // calendar months anchored to the day of the first redemption (subscription_expires is empty for these accounts)
        const anchor = b.lifetimeSince && !Number.isNaN(b.lifetimeSince.getTime()) ? b.lifetimeSince : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
        let k = 0;
        if (anchor.getTime() > now.getTime()) k = -1;
        else while (addMonthsUtc(anchor, k + 1).getTime() <= now.getTime() && k < 1200) k++;
        const start = addMonthsUtc(anchor, k);
        const end = addMonthsUtc(anchor, k + 1);
        return { key: `l:${dayKey(end)}`, start, end };
    }
    if (kind === "unbilled") {
        // a calendar month, so usage reports and the shadow counter reset monthly
        const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
        const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
        return { key: `u:${dayKey(start)}`, start, end };
    }
    return null;
}

// ---- plans ---------------------------------------------------------------------------------------------------------------------------------

export interface PlanRow {
    plan_key: string;
    label: string;
    region: string;
    currency: string;
    credits_per_seat: number;
    trial_credits: number;
    rollover_policy: string;
    rollover_cap: number;
    overdraft_credits: number;
    net_revenue_paise_per_seat: number;
    active?: number;
}

/** Which plan row applies. An admin's override wins; a trial is always the trial plan; then the currency and the customer-specific price decide. */
export function resolvePlanKey(input: { kind: BillingKind; currency: string; special: boolean; override?: string | null }, known: ReadonlySet<string>): string {
    const o = input.override?.trim();
    if (o && known.has(o)) return o;
    if (input.kind === "trial") return "trial";
    if (input.kind === "lifetime") return LIFETIME_PLAN_KEY;
    if (String(input.currency).toUpperCase() === "INR") return input.special ? "inr_special" : "inr_standard";
    return "usd_standard";
}

/** The credits a period is nominally worth: a trial is one flat amount for the account, a paid period is per seat. */
export function nominalAllowance(plan: Pick<PlanRow, "credits_per_seat" | "trial_credits">, kind: BillingKind, seats: number): number {
    if (kind === "trial") return Math.max(0, plan.trial_credits);
    if (kind !== "paid") return 0;
    return Math.max(0, plan.credits_per_seat) * Math.max(1, Math.floor(seats));
}

/**
 * The allowance of a period, as a sum per source: the provider part (the paid plan per seat, or the trial's flat amount) plus the lifetime
 * part (the `appsumo_lifetime` plan per redeemed code). `seats` is the TOTAL (active_seats, which includes the lifetime seats); the paid plan
 * is applied to `seats - lifetimeSeats` (complimentary seats stay with the paid plan, as before). Pure.
 *   lifetime only:      lifetimePlan.credits_per_seat x lifetimeSeats
 *   paid:               plan.credits_per_seat x max(1, seats)                  (unchanged for an account without lifetime seats)
 *   paid plus lifetime: plan.credits_per_seat x (seats - lifetimeSeats) + lifetimePlan.credits_per_seat x lifetimeSeats
 *   trial plus lifetime: plan.trial_credits + lifetimePlan.credits_per_seat x lifetimeSeats
 */
export function allowanceBySource(input: {
    kind: BillingKind;
    plan: Pick<PlanRow, "credits_per_seat" | "trial_credits"> | null;
    lifetimePlan: Pick<PlanRow, "credits_per_seat"> | null;
    seats: number;
    lifetimeSeats: number;
}): { provider: number; lifetime: number; total: number } {
    const lifetimeSeats = Math.max(0, Math.floor(input.lifetimeSeats || 0));
    const live = input.kind === "paid" || input.kind === "trial" || input.kind === "lifetime";
    const lifetime = live && input.lifetimePlan ? Math.max(0, input.lifetimePlan.credits_per_seat) * lifetimeSeats : 0;
    let provider = 0;
    if (input.plan && input.kind === "trial") provider = Math.max(0, input.plan.trial_credits);
    if (input.plan && input.kind === "paid") {
        const providerSeats = Math.max(0, Math.floor(input.seats || 0) - lifetimeSeats);
        provider = Math.max(0, input.plan.credits_per_seat) * (lifetimeSeats > 0 ? providerSeats : Math.max(1, providerSeats));
    }
    return { provider, lifetime, total: provider + lifetime };
}

/**
 * Seats or plan went up in the middle of a period: grant the extra allowance for the part of the period that is left. Going down never claws back
 * (the caller keeps the highest nominal of the period). Returns whole credits.
 */
export function topUpCredits(input: { nominal: number; target: number; start: Date; end: Date; now: Date }): number {
    if (input.target <= input.nominal) return 0;
    const span = input.end.getTime() - input.start.getTime();
    const left = Math.min(Math.max(input.end.getTime() - input.now.getTime(), 0), span);
    const fraction = span > 0 ? left / span : 1;
    return Math.round((input.target - input.nominal) * fraction);
}

/** The plan balance for a new period: the new grant, plus what rolls over (only for a plan that allows it, up to its cap), minus any overdraft debt. */
export function rolloverPlan(input: { policy: string; cap: number; oldBalance: number; newGrant: number }): { balance: number; expired: number; carried: number; debt: number } {
    const positive = Math.max(0, input.oldBalance);
    const debt = Math.max(0, -input.oldBalance);
    const carried = input.policy === "capped" ? Math.min(positive, Math.max(0, input.cap)) : 0;
    return { balance: input.newGrant + carried - debt, expired: positive - carried, carried, debt };
}

// ---- debit ---------------------------------------------------------------------------------------------------------------------------------

export type SplitResult = { ok: true; fromPlan: number; fromAddon: number; overdraft: number } | { ok: false; shortBy: number };

/**
 * How a charge is paid. Plan credits are used first, then add-on credits. A NEW action must be covered by what is left; a step that continues an action
 * already started (a later step of a Pluto setup) may take the account down to minus `overdraft`. `overdraft` is 0 by default for every plan: then NO charge, a
 * continuing step included, may take a balance below zero, and one that does not fit is refused whole. Whatever is not covered
 * by the add-on pool is taken from the plan pool, which then reads below zero (a debt the next period's grant pays off).
 */
export function splitDebit(input: { cost: number; plan: number; addon: number; overdraft: number; continuing: boolean }): SplitResult {
    const cost = Math.max(0, Math.floor(input.cost));
    const total = input.plan + input.addon;
    const floor = input.continuing ? -Math.max(0, input.overdraft) : 0;
    if (total - cost < floor) return { ok: false, shortBy: floor - (total - cost) };
    const fromPlan = Math.min(Math.max(input.plan, 0), cost);
    let rest = cost - fromPlan;
    const fromAddon = Math.min(Math.max(input.addon, 0), rest);
    rest -= fromAddon;
    return { ok: true, fromPlan: fromPlan + rest, fromAddon, overdraft: rest };
}

/** Credits for `quantity` units at a flat rate; at least one unit. */
export function chargeFor(rate: number, quantity = 1): number {
    return Math.max(0, Math.floor(rate)) * Math.max(1, Math.floor(quantity));
}

/** 15-minute blocks of audio, rounded up (a 1 minute recording is one block). */
export function audioBlocks(seconds: number, blockSeconds = 900): number {
    return Math.max(1, Math.ceil(Math.max(0, seconds) / blockSeconds));
}

export type CreditState = "ok" | "low" | "exhausted";

/** low: at or under 20 percent of the monthly allowance is left (plan plus add-on); exhausted: nothing left. */
export function creditState(input: { remaining: number; nominal: number }): CreditState {
    if (input.remaining <= 0) return "exhausted";
    if (input.nominal > 0 && input.remaining <= input.nominal * 0.2) return "low";
    return "ok";
}

/** A rate card figure for a customer: whole numbers up to 9, then rounded to 5, 10, or 50 so it reads as "about". */
export function roundForDisplay(n: number): number {
    const v = Math.max(0, n);
    if (v < 10) return Math.round(v);
    if (v < 100) return Math.round(v / 5) * 5;
    if (v < 1000) return Math.round(v / 10) * 10;
    return Math.round(v / 50) * 50;
}

// ---- what a customer may never see ---------------------------------------------------------------------------------------------------

/** Keys that must never appear in a customer response, at any depth. */
export const FORBIDDEN_CUSTOMER_KEYS = [
    "model", "models", "provider", "vendor", "tokens", "tokens_in", "tokens_out", "tokensin", "tokensout", "prompt", "prompts", "latency", "latency_ms",
    "cost", "costs", "cost_paise", "est_cost_paise", "margin", "revenue", "net_revenue_paise_per_seat", "audio_seconds", "completion", "temperature", "usage_event",
];

/** Words that must never appear in a customer response value (vendor and model names, the words for what we hide). */
export const FORBIDDEN_CUSTOMER_WORDS = [
    "openai", "groq", "gpt", "llama", "mistral", "nvidia", "minimax", "anthropic", "claude", "whisper", "cloudflare", "vectorize", "posthog", "unipile",
    "token", "prompt", "completion", "embedding", "paise",
];

/** Returns the first forbidden key or word found in a value (any depth), or null. Used by the route tests and as a last guard before a response leaves. */
export function findForbidden(value: unknown, path = "$"): string | null {
    if (value === null || value === undefined) return null;
    if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
            const hit = findForbidden(value[i], `${path}[${i}]`);
            if (hit) return hit;
        }
        return null;
    }
    if (typeof value === "object") {
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
            if (FORBIDDEN_CUSTOMER_KEYS.includes(k.toLowerCase())) return `${path}.${k} (forbidden key)`;
            const hit = findForbidden(v, `${path}.${k}`);
            if (hit) return hit;
        }
        return null;
    }
    if (typeof value === "string") {
        const lower = value.toLowerCase();
        for (const w of FORBIDDEN_CUSTOMER_WORDS) if (new RegExp(`\\b${w}`, "i").test(lower)) return `${path} contains "${w}"`;
    }
    return null;
}
