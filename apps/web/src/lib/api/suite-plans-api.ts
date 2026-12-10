/**
 * Suite plans (api-server routes/suite-plans): what a workspace's account holds of Funding, Recruit and Career, and how to start a trial, pay or cancel.
 * The workspace goes in the x-workspace-id header that apiJson adds. With SUITE_PLANS off the overview says `enabled: false` and nothing else is shown.
 */
import { apiJson } from "./http";

export type PaidSuiteKey = "funding" | "recruit" | "career";
export type SuiteAccess = "full" | "read_only" | "none";
/** `included` = opened by the internal switch (no plan needed). The rest follow the account's trial or subscription. */
export type SuiteStateKey = "none" | "included" | "trial" | "trial_ended" | "active" | "past_due" | "canceling" | "ended" | "outreach_lapsed";
/** How a plan is sold: Career on its own; Recruit and Funding as an add-on to Outreach seats, or as a bundle that includes the Outreach seat. */
export type PlanKind = "standalone" | "addon" | "bundle";

export interface SuitePlan {
  key: string;
  label: string;
  tagline: string | null;
  kind: PlanKind;
  seat_model: "single" | "per_seat";
  max_seats: number;
  /** per seat per month in `currency`, BEFORE tax; null when the plan has no price in that currency */
  price: number | null;
  currency: "INR" | "USD";
  /** "plus_gst": GST is added on top of `price` (INR); "none": `price` is what is charged (USD) */
  tax: "plus_gst" | "none";
  gst_percent: number;
  /** what is charged per seat per month (price plus GST) */
  price_with_gst: number | null;
  /** a bundle: the two lines of its price before GST (the Outreach seat and the suite seat) */
  parts: { label: string; price: number }[] | null;
  trial_days: number;
  credits_per_seat: number;
  includes_outreach_seat: boolean;
  features: string[];
  /** can be bought right now */
  available: boolean;
}

export interface SuiteSubscription {
  plan_key: string | null;
  plan_label: string | null;
  kind: PlanKind;
  status: string;
  provider: string;
  seats: number;
  /** seats the suite can be used for: never more than the Outreach seats for an add-on or a bundle */
  usable_seats: number;
  currency: string | null;
  trial_ends_at: string | null;
  renews_at: string | null;
  ends_at: string | null;
}

export interface SuiteEntry {
  suite: PaidSuiteKey;
  label: string;
  open_by_flag: boolean;
  access: SuiteAccess;
  state: SuiteStateKey;
  trial_days_left: number;
  can_try: boolean;
  offered: boolean;
  /** how it is sold to this account now: an add-on when it has live Outreach seats, a bundle when it has none */
  sold_as: PlanKind;
  plans: SuitePlan[];
  subscription: SuiteSubscription | null;
}

export interface SuitesOverview {
  enabled: boolean;
  can_manage: boolean;
  currency: "INR" | "USD" | null;
  /** the account's Outreach seats (null with suite plans off) */
  outreach: { live: boolean; seats: number; status: string } | null;
  suites: SuiteEntry[];
}

export type SuiteCheckout =
  | { provider: "razorpay"; subscription_id: string; key_id: string; price: number; price_with_gst: number; gst_percent: number; currency: "INR" | "USD"; seats: number; kind: PlanKind; trial_days: number }
  | { provider: "stripe"; url: string; session_id: string; price: number; price_with_gst: number; gst_percent: number; currency: "INR" | "USD"; seats: number; kind: PlanKind; trial_days: number };

const B = "/api/v1/billing/suites";
type Wrapped<T> = { success: true; data: T };

export const suitePlansApi = {
  overview: async (signal?: AbortSignal) => (await apiJson<Wrapped<SuitesOverview>>(B, { signal })).data,
  startTrial: async (suite: PaidSuiteKey) => (await apiJson<Wrapped<{ suite: string; trial_ends_at: string; days: number }>>(`${B}/${suite}/trial`, { method: "POST", body: {} })).data,
  checkout: async (suite: PaidSuiteKey, input: { plan?: string; seats?: number }) =>
    (await apiJson<Wrapped<SuiteCheckout>>(`${B}/${suite}/checkout`, { method: "POST", body: { ...input, app_origin: window.location.origin } })).data,
  verify: async (suite: PaidSuiteKey, input: { razorpay_payment_id: string; razorpay_signature: string }) =>
    (await apiJson<Wrapped<{ applied: boolean; status?: string }>>(`${B}/${suite}/verify`, { method: "POST", body: input })).data,
  refresh: async (suite: PaidSuiteKey) => (await apiJson<Wrapped<{ refreshed: boolean }>>(`${B}/${suite}/refresh`, { method: "POST", body: {} })).data,
  cancel: async (suite: PaidSuiteKey) => (await apiJson<Wrapped<{ immediate: boolean; access_until: string | null }>>(`${B}/${suite}/cancel`, { method: "POST", body: {} })).data,
};
