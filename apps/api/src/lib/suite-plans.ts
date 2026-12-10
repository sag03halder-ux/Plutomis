/**
 * Suite plans (design: v2/docs/SUITE_PLANS.md): Funding, Recruit and Career are products with their own plans. Pure functions, no database, no clock of their own.
 *
 * SUITE_PLANS is the switch. OFF by default: with it off nothing here is consulted, the suites follow their own env flags (FUNDING_SUITE, RECRUITER_SUITE,
 * CAREERS_SUITE) exactly as before. Same grammar as those flags: "all" / "on" for every workspace, or a list of workspace ids for a first rollout.
 *
 * Who may use a suite, in one sentence: a workspace has a suite when its env flag is on (the internal override) OR its account holds a trial or a paid
 * subscription for it; when a trial or a subscription ends the workspace keeps READ-ONLY access, so nothing a customer made is ever hidden or deleted.
 */

// The same grammar as FUNDING_SUITE (services/funding-suite/flag.ts). Repeated here, not imported, because that file will import the suite grants and an
// import cycle between the gate and the plans would be fragile. Pinned by a test that runs both parsers on the same words.
const OFF_WORDS = /^(|off|0|false|no|none)$/i;
const ALL_WORDS = /^(all|on|1|true|yes)$/i;
export function parseSuitePlansSetting(raw: unknown): { mode: "off" } | { mode: "all" } | { mode: "workspaces"; ids: ReadonlySet<string> } {
    const text = String(raw ?? "").trim();
    if (OFF_WORDS.test(text)) return { mode: "off" };
    if (ALL_WORDS.test(text)) return { mode: "all" };
    const ids = new Set(text.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean));
    return ids.size ? { mode: "workspaces", ids } : { mode: "off" };
}

export const SUITE_PLANS_FLAG = "SUITE_PLANS";

/** The suites that are sold on their own. Outreach is the product every account already has (the seat plans) and is not in this list. */
export const PAID_SUITES = ["funding", "recruit", "career"] as const;
export type PaidSuite = (typeof PAID_SUITES)[number];
export const isPaidSuite = (v: unknown): v is PaidSuite => typeof v === "string" && (PAID_SUITES as readonly string[]).includes(v);

export const SUITE_LABELS: Record<PaidSuite, string> = { funding: "Funding", recruit: "Recruit", career: "Career" };

/** True when suite plans are on for this workspace. A missing workspace id is never on. Same words and id list as the suite flags. */
export function suitePlansEnabled(workspaceId: string | null | undefined, env: Record<string, string | undefined> = process.env): boolean {
    const id = String(workspaceId ?? "").trim().toLowerCase();
    if (!id) return false;
    const setting = parseSuitePlansSetting(env[SUITE_PLANS_FLAG]);
    if (setting.mode === "all") return true;
    return setting.mode === "workspaces" && setting.ids.has(id);
}

/** True when the flag is on for anyone at all (a server-wide question: should the webhooks and the grant cache be running). */
export function suitePlansOnAnywhere(env: Record<string, string | undefined> = process.env): boolean {
    return parseSuitePlansSetting(env[SUITE_PLANS_FLAG]).mode !== "off";
}

// ---- states -------------------------------------------------------------------------------------------------------------------------------

export type SuiteStatus = "incomplete" | "trialing" | "active" | "past_due" | "canceling" | "canceled" | "unpaid";
export const SUITE_STATUSES: readonly SuiteStatus[] = ["incomplete", "trialing", "active", "past_due", "canceling", "canceled", "unpaid"];

/** The fields of a subscription row that decide access. Dates are Date or null. */
export interface SuiteAccessInput {
    status: string;
    trial_started_at?: Date | string | null;
    trial_ends_at?: Date | string | null;
    current_period_end?: Date | string | null;
    /** how it is sold; an add-on and a bundle need live Outreach seats */
    kind?: string | null;
}

export type SuiteAccess = "full" | "read_only" | "none";

/** What the person sees: the badge on the plans page and the note under the suite switcher. */
export type SuiteState = "none" | "trial" | "trial_ended" | "active" | "past_due" | "canceling" | "ended" | "outreach_lapsed";

/**
 * How a suite is sold. `standalone` (Career): a plan of its own, no Outreach needed. `addon` (Recruit, Funding): sits on top of the account's Outreach seats,
 * one for one, billed on its own subscription. `bundle` (Recruit, Funding for a new customer): one subscription that is one Outreach seat plus one add-on seat
 * per unit; it IS the account's seat subscription. An add-on and a bundle only work while the Outreach seats are live.
 */
export type SuiteKind = "standalone" | "addon" | "bundle";
export const SUITE_KINDS: readonly SuiteKind[] = ["standalone", "addon", "bundle"];
export const needsOutreach = (kind: string | null | undefined) => kind === "addon" || kind === "bundle";

/** Outreach seat statuses that count as a live plan (the same set the seat plans use). */
// "has Outreach access": a live seat subscription, or lifetime seats from AppSumo codes (migration 193)
export const OUTREACH_LIVE_STATUSES = ["active", "trialing", "past_due", "lifetime"] as const;
export const outreachIsLive = (status: string | null | undefined, seats: number | null | undefined) => (OUTREACH_LIVE_STATUSES as readonly string[]).includes(String(status ?? "")) && Number(seats ?? 0) > 0;

const ms = (d: Date | string | null | undefined): number | null => {
    if (!d) return null;
    const t = d instanceof Date ? d.getTime() : new Date(d).getTime();
    return Number.isFinite(t) ? t : null;
};

/**
 * Access for a subscription row at a moment.
 *
 *   trialing                 full until the trial ends, then read only
 *   active                   full
 *   past_due                 full: the provider is still retrying the charge (the AI credits treat past_due as paid the same way)
 *   canceling                full until the paid month ends, then read only
 *   unpaid (retries used up) read only
 *   canceled                 read only
 *   incomplete               a checkout that was never paid: whatever the trial said (full during an unexpired trial), else none
 *
 * "read only" means the pages open and every record is there, but nothing new can be written and no AI is spent (the routes answer 402 to writes).
 */
export function accessFor(row: SuiteAccessInput | null | undefined, now: number = Date.now(), outreachLive: boolean = true): { access: SuiteAccess; state: SuiteState } {
    const base = accessForOwn(row, now);
    // An add-on or a bundle is layered on the Outreach seats: when they lapse it goes read only (data kept), whatever its own state says.
    if (needsOutreach(row?.kind) && !outreachLive && base.access === "full") return { access: "read_only", state: "outreach_lapsed" };
    return base;
}

function accessForOwn(row: SuiteAccessInput | null | undefined, now: number): { access: SuiteAccess; state: SuiteState } {
    if (!row) return { access: "none", state: "none" };
    const trialEnds = ms(row.trial_ends_at);
    const trialRunning = trialEnds !== null && trialEnds > now;
    const everTrialled = trialEnds !== null || ms(row.trial_started_at) !== null;
    switch (row.status) {
        case "active":
            return { access: "full", state: "active" };
        case "past_due":
            return { access: "full", state: "past_due" };
        case "trialing":
            return trialRunning ? { access: "full", state: "trial" } : { access: "read_only", state: "trial_ended" };
        case "canceling": {
            const end = ms(row.current_period_end);
            return end !== null && end > now ? { access: "full", state: "canceling" } : { access: "read_only", state: "ended" };
        }
        case "unpaid":
        case "canceled":
            return { access: "read_only", state: "ended" };
        case "incomplete":
        default:
            if (trialRunning) return { access: "full", state: "trial" };
            return everTrialled ? { access: "read_only", state: "trial_ended" } : { access: "none", state: "none" };
    }
}

/** Whole days left of a running trial (rounded up), 0 when it is over or there is none. */
export function trialDaysLeft(row: SuiteAccessInput | null | undefined, now: number = Date.now()): number {
    const end = ms(row?.trial_ends_at);
    if (end === null || end <= now) return 0;
    return Math.ceil((end - now) / 86400_000);
}

// ---- provider states -> our status ----------------------------------------------------------------------------------------------------------

export interface MappedState {
    status: SuiteStatus;
    current_period_end: Date | null;
    cancel_at: Date | null;
    /** a provider-side trial (a first charge in the future): the date it starts charging */
    trial_ends_at: Date | null;
    ended: boolean;
}

const fromUnix = (s: number | null | undefined) => (s ? new Date(s * 1000) : null);

/**
 * A Razorpay subscription as a suite status.
 *   authenticated, first charge in the future  trialing (the card is set up, the trial runs until the first charge)
 *   authenticated or active                    active (an active subscription with a cancellation scheduled for the cycle end is canceling)
 *   pending                                    past_due (a charge failed and is being retried)
 *   halted, paused                             unpaid (the retries are used up, or paused)
 *   cancelled, completed, expired              canceled
 *   created                                    null (nothing paid yet: leave the state alone)
 */
export function mapRazorpayState(sub: any, now: number = Date.now()): MappedState | null {
    const nowS = Math.floor(now / 1000);
    const periodEnd = fromUnix(sub?.current_end ?? sub?.charge_at ?? null);
    const base = { current_period_end: periodEnd, cancel_at: null as Date | null, trial_ends_at: null as Date | null, ended: false };
    switch (sub?.status) {
        case "authenticated":
            if ((sub.start_at ?? 0) > nowS + 60) return { ...base, status: "trialing", trial_ends_at: fromUnix(sub.start_at), current_period_end: fromUnix(sub.start_at) };
            return { ...base, status: sub.has_scheduled_changes === true ? "canceling" : "active", cancel_at: sub.has_scheduled_changes === true ? periodEnd : null };
        case "active":
            return sub.has_scheduled_changes === true ? { ...base, status: "canceling", cancel_at: periodEnd } : { ...base, status: "active" };
        case "pending":
            return { ...base, status: "past_due" };
        case "halted":
        case "paused":
            return { ...base, status: "unpaid" };
        case "cancelled":
        case "completed":
        case "expired":
            return { ...base, status: "canceled", ended: true };
        default:
            return null;
    }
}

/**
 * A Stripe subscription as a suite status. incomplete and incomplete_expired are null (never paid). A cancellation scheduled for the period end is canceling.
 */
export function mapStripeState(sub: any): MappedState | null {
    const end = fromUnix(sub?.current_period_end ?? null);
    const base = { current_period_end: end, cancel_at: fromUnix(sub?.cancel_at ?? null), trial_ends_at: null as Date | null, ended: false };
    switch (sub?.status) {
        case "trialing":
            return { ...base, status: "trialing", trial_ends_at: fromUnix(sub.trial_end ?? null) ?? end };
        case "active":
            return sub.cancel_at_period_end || sub.cancel_at ? { ...base, status: "canceling", cancel_at: base.cancel_at ?? end } : { ...base, status: "active" };
        case "past_due":
            return { ...base, status: "past_due" };
        case "unpaid":
            return { ...base, status: "unpaid" };
        case "canceled":
            return { ...base, status: "canceled", ended: true };
        default:
            return null;
    }
}

// ---- prices -------------------------------------------------------------------------------------------------------------------------------

export type SuiteCurrency = "INR" | "USD";

/** The currency a plan is sold in to this payer: INR for India, USD for everyone else. A plan with no price in that currency is not offered to them. */
export function currencyFor(country: string | null | undefined): SuiteCurrency {
    const c = String(country ?? "").trim().toLowerCase();
    return c === "india" || c === "in" ? "INR" : "USD";
}

/**
 * Suite plan prices in INR are stored EXCLUDING GST (the seat plan, Outreach, is the other way round: INR 1,500 including GST). GST is added on top: the
 * Razorpay plan carries the GST-inclusive amount, and the tax invoice splits it back into the taxable value (the catalogue price) and CGST + SGST or IGST
 * with lib/gst.ts splitGst. USD prices carry no tax. `gstPercent` is 0 when GST invoicing is off (then the price is the amount charged).
 */
export function suiteGstPercent(currency: SuiteCurrency, gstEnabled: boolean, ratePercent: number): number {
    return currency === "INR" && gstEnabled && Number.isFinite(ratePercent) && ratePercent > 0 ? ratePercent : 0;
}

/** The amount charged for a catalogue price (minor units): the price plus GST, rounded to the paisa. */
export function grossPaise(netMinor: number, gstPercent: number): number {
    return Math.round((netMinor * (100 + (gstPercent > 0 ? gstPercent : 0))) / 100);
}

/** Credits a paid period grants: credits per seat times the seats on the subscription. */
export function periodCredits(creditsPerSeat: number, seats: number): number {
    const c = Math.floor(Number(creditsPerSeat));
    const s = Math.floor(Number(seats));
    return Number.isFinite(c) && Number.isFinite(s) && c > 0 && s > 0 ? c * s : 0;
}

// ---- the env flags that open each suite (the internal override) --------------------------------------------------------------------------

/** The env switch that opens each suite for internal use and rollout. Read here by NAME, not imported, so the Career and Recruit code stay separate. */
export const SUITE_ENV_FLAG: Record<PaidSuite, string> = { funding: "FUNDING_SUITE", recruit: "RECRUITER_SUITE", career: "CAREERS_SUITE" };

/** True when the suite's own env flag opens it for this workspace. */
export function suiteOpenByFlag(suite: PaidSuite, workspaceId: string | null | undefined, env: Record<string, string | undefined> = process.env): boolean {
    const id = String(workspaceId ?? "").trim().toLowerCase();
    if (!id) return false;
    const s = parseSuitePlansSetting(env[SUITE_ENV_FLAG[suite]]);
    return s.mode === "all" || (s.mode === "workspaces" && s.ids.has(id));
}

/**
 * The price of a bundle seat is the Outreach seat plus the add-on seat, each before GST: Outreach INR 1,500 including 18 percent GST is INR 1,271.19 before
 * GST (127,119 paise), so Recruit (2,999 before GST) is 4,270.19 before GST and 5,038.82 charged. Pure.
 */
export function outreachNetPaise(outreachGrossPaise: number, gstPercent: number): number {
    return Math.round((outreachGrossPaise * 100) / (100 + (gstPercent > 0 ? gstPercent : 0)));
}

/** How many seats fit in one UPI or card autopay debit (null: no cap, a dollar plan). At least one. */
export function seatsPerDebit(chargedPerSeatMinor: number, maxDebitMajor: number): number {
    return Math.max(1, Math.floor(maxDebitMajor / (chargedPerSeatMinor / 100)));
}
