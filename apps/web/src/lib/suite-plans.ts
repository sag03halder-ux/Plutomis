/**
 * What the suite plans UI says, as plain functions (no React): the badge of a state, the call to action of a locked suite, a trial line.
 * Words: plain and short, no em dashes. "Read only" always comes with the reassurance that nothing is lost.
 */
import type { SuiteEntry, SuiteStateKey } from "@/lib/api/suite-plans-api";
import type { Tone } from "@/components/ds/tone";

export interface StateBadge {
  tone: Tone;
  label: string;
}

const dayLabel = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;
const shortDate = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "");

/** The badge on a suite card. */
export function stateBadge(e: Pick<SuiteEntry, "state" | "trial_days_left" | "subscription">): StateBadge {
  switch (e.state) {
    case "included":
      return { tone: "success", label: "On for your team" };
    case "trial":
      return { tone: "info", label: `Free trial: ${dayLabel(Math.max(1, e.trial_days_left))} left` };
    case "active":
      return { tone: "success", label: "Active" };
    case "past_due":
      return { tone: "warning", label: "Payment failed, retrying" };
    case "canceling":
      return { tone: "warning", label: e.subscription?.ends_at ? `Ends ${shortDate(e.subscription.ends_at)}` : "Ending" };
    case "trial_ended":
      return { tone: "neutral", label: "Trial ended, read only" };
    case "ended":
      return { tone: "neutral", label: "Ended, read only" };
    case "outreach_lapsed":
      return { tone: "warning", label: "Needs Outreach, read only" };
    default:
      return { tone: "neutral", label: "Not started" };
  }
}

export type LockedCta = "try" | "upgrade" | null;

/**
 * The call to action of a suite the person does not have fully: "Try it" when a free trial is on offer, "Upgrade" when the plan is the way in (a trial that is
 * over, a subscription that ended, or no trial offered), nothing when the suite is not sold yet or the person already has full access.
 */
export function lockedCta(e: Pick<SuiteEntry, "access" | "offered" | "can_try" | "plans">): LockedCta {
  if (e.access === "full") return null;
  if (!e.offered || !e.plans.some((p) => p.available)) return null;
  return e.can_try ? "try" : "upgrade";
}

/** One line under the suite switcher for a suite that is in use but not plain "paid": a trial running, a payment failing, an access that ended. Null when there is nothing to say. */
export function suiteNote(e: Pick<SuiteEntry, "label" | "state" | "trial_days_left" | "subscription">): { tone: Tone; text: string; cta: string } | null {
  const state: SuiteStateKey = e.state;
  if (state === "trial") return { tone: "info", text: `${e.label} trial: ${dayLabel(Math.max(1, e.trial_days_left))} left`, cta: "Pick a plan" };
  if (state === "past_due") return { tone: "warning", text: `${e.label}: the last payment failed`, cta: "Fix payment" };
  if (state === "canceling") return { tone: "warning", text: `${e.label} ends ${shortDate(e.subscription?.ends_at)}`.trim(), cta: "Keep it" };
  if (state === "outreach_lapsed") return { tone: "warning", text: `${e.label} is read only because your Outreach seats ended. Your data is safe.`, cta: "See plans" };
  if (state === "trial_ended" || state === "ended") return { tone: "neutral", text: `${e.label} is read only. Your data is safe.`, cta: "Upgrade" };
  return null;
}

type PriceInput = { price: number | null; currency: "INR" | "USD"; tax: "plus_gst" | "none"; gst_percent: number; price_with_gst: number | null; seat_model: "single" | "per_seat" };

const money = (n: number, currency: "INR" | "USD") => `${currency === "INR" ? "₹" : "$"}${n.toLocaleString(currency === "INR" ? "en-IN" : "en-US", { maximumFractionDigits: 2 })}`;

/** "₹1,000" (or "Not set"): the number part of a price, before tax. */
export function priceAmount(plan: PriceInput): string {
  return plan.price === null ? "Not set" : money(plan.price, plan.currency);
}

/** "per seat per month + GST": what the number is for. */
export function priceUnit(plan: PriceInput): string {
  if (plan.price === null) return "";
  return `${plan.seat_model === "single" ? "per month" : "per seat per month"}${plan.tax === "plus_gst" ? " + GST" : ""}`;
}

/** "₹1,180 charged with 18% GST": the amount that is debited, shown only when tax is added. */
export function chargedLine(plan: PriceInput): string | null {
  if (plan.price === null || plan.tax !== "plus_gst" || plan.price_with_gst === null) return null;
  return `${money(plan.price_with_gst, plan.currency)} charged with ${plan.gst_percent}% GST`;
}

export function priceLine(plan: PriceInput): string {
  if (plan.price === null) return "Price not set";
  return `${priceAmount(plan)} ${priceUnit(plan)}`;
}

/** The suites the sidebar lists as locked: the ones a person cannot use fully and that can be tried or bought. */
export function lockedSuites(entries: SuiteEntry[]): (SuiteEntry & { cta: Exclude<LockedCta, null> })[] {
  const out: (SuiteEntry & { cta: Exclude<LockedCta, null> })[] = [];
  for (const e of entries) {
    const cta = lockedCta(e);
    if (cta) out.push({ ...e, cta });
  }
  return out;
}
