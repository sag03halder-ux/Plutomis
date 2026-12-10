/**
 * AI credits (customer side). Routes: api-server routes/ai-credits. The workspace comes from the `x-workspace-id` header that apiJson adds.
 * Everything here is credits, categories, days and plain labels: the API never sends a model, vendor, token count or cost.
 */

import { ApiError, apiJson } from "./http";

export type CreditState = "ok" | "low" | "exhausted";
export type CreditCategoryKey = "xupy" | "build" | "replies" | "followups" | "content" | "meetings" | "leads" | "knowledge";

export interface CreditsSummary {
  enabled: boolean;
  can_buy: boolean;
  purchase_enabled: boolean;
  unlimited?: boolean;
  state?: CreditState;
  /** the monthly allowance */
  allowance?: number;
  /** plan plus add-on credits left; null when there is no limit */
  remaining?: number | null;
  plan_remaining?: number | null;
  addon_remaining?: number;
  used?: number;
  seats?: number | null;
  on_trial?: boolean;
  subscription_ended?: boolean;
  period_start?: string | null;
  resets_at?: string | null;
  addons?: { credits: number; remaining: number; expires_at: string | null }[];
  currency?: "INR" | "USD";
  addon_months?: number;
}

export interface CreditsUsage {
  from: string;
  to: string;
  total: number;
  categories: { key: CreditCategoryKey; label: string; credits: number }[];
  days: { day: string; credits: number }[];
}

export interface ActivityLine {
  id: string;
  at: string;
  kind: "spent" | "added" | "expired";
  category: CreditCategoryKey | null;
  category_label: string | null;
  label: string;
  credits: number;
}
export interface CreditsActivity {
  items: ActivityLine[];
  next_before: string | null;
}

export interface RateCardItem {
  category: CreditCategoryKey;
  category_label: string;
  label: string;
  credits: number;
  about: boolean;
  per: string;
}

export interface CreditPack {
  id: string;
  label: string;
  credits: number;
  currency: "INR" | "USD";
  price: number;
  includes_gst: boolean;
}
export interface CreditPacks {
  /** "stripe" when this account pays through Stripe; absent for Razorpay */
  provider?: "stripe" | "razorpay";
  currency: "INR" | "USD";
  purchase_enabled: boolean;
  can_buy: boolean;
  expires_after_months: number;
  items: CreditPack[];
}

/** A Stripe payer's purchase: Checkout (mode payment) at `url`, then back with ?session_id= to be verified. */
export interface StripePurchaseStart {
  provider: "stripe";
  purchase_id: string;
  url: string;
}
export interface PurchaseStart {
  provider?: "razorpay";
  purchase_id: string;
  order_id: string;
  key_id: string;
  amount: number;
  currency: string;
  credits: number;
  label: string;
}
export interface PurchaseView {
  id: string;
  status: "created" | "paid" | "failed" | "expired";
  credits: number;
  granted: boolean;
}

const get = async <T>(path: string): Promise<T> => (await apiJson<{ data: T }>(path)).data;
const qs = (o: Record<string, string | number | null | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== null && v !== undefined && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};

export const aiCreditsApi = {
  summary: () => get<CreditsSummary>("/api/v1/ai-credits/summary"),
  usage: (from: string, to: string) => get<CreditsUsage>(`/api/v1/ai-credits/usage${qs({ from, to })}`),
  activity: (o: { category?: string; before?: string | null; limit?: number } = {}) => get<CreditsActivity>(`/api/v1/ai-credits/activity${qs(o)}`),
  rates: () => get<{ items: RateCardItem[] }>("/api/v1/ai-credits/rates"),
  packs: () => get<CreditPacks>("/api/v1/ai-credits/packs"),
  // `appOrigin` is sent only for a Stripe buyer (the server allow-lists it for the return address); the Razorpay body is just the pack id
  startPurchase: async (packId: string, opts?: { appOrigin?: string }) =>
    (await apiJson<{ data: PurchaseStart | StripePurchaseStart }>("/api/v1/ai-credits/purchases", { method: "POST", body: opts?.appOrigin ? { pack_id: packId, app_origin: opts.appOrigin } : { pack_id: packId } })).data,
  verifyPurchase: async (id: string, body: { razorpay_payment_id: string; razorpay_signature: string } | { session_id: string }) =>
    (await apiJson<{ data: PurchaseView }>(`/api/v1/ai-credits/purchases/${encodeURIComponent(id)}/verify`, { method: "POST", body })).data,
  purchase: (id: string) => get<PurchaseView>(`/api/v1/ai-credits/purchases/${encodeURIComponent(id)}`),
};

/**
 * True when an error is "the AI credits are used up": a 402 with the code `ai_credits_exhausted` from an AI route.
 * The code alone decides. Other 402s exist (a failed trial payment, the meeting notes minutes cap) and are not about AI credits.
 */
export const isCreditsExhausted = (err: unknown): boolean => err instanceof ApiError && err.code === "ai_credits_exhausted";
