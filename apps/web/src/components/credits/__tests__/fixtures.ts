import type { CreditsActivity, CreditsSummary, CreditsUsage, CreditPacks, RateCardItem } from "@/lib/api/ai-credits-api";

export const summaryFixture = (over: Partial<CreditsSummary> = {}): CreditsSummary => ({
  enabled: true, can_buy: true, purchase_enabled: false, unlimited: false, state: "ok", allowance: 5600, remaining: 4210, plan_remaining: 4210, addon_remaining: 0, used: 1390, seats: 2,
  on_trial: false, subscription_ended: false, period_start: "2026-11-02T10:00:00.000Z", resets_at: "2026-12-02T10:00:00.000Z", addons: [], currency: "INR", addon_months: 12, ...over,
});

export const usageFixture = (empty = false): CreditsUsage => {
  const days = Array.from({ length: 14 }, (_, i) => ({ day: `2026-11-${String(i + 1).padStart(2, "0")}`, credits: empty ? 0 : [40, 0, 120, 85, 20, 0, 0, 300, 150, 60, 25, 90, 210, 190][i]! }));
  const cats = ["xupy", "build", "replies", "followups", "content", "meetings", "leads", "knowledge"] as const;
  const labels = ["Xupy assistant", "Setup and campaign building", "Replies", "Follow-ups", "Content", "Meetings", "Lead insights", "Knowledge and SOPs"];
  const credits = empty ? [0, 0, 0, 0, 0, 0, 0, 0] : [420, 380, 160, 90, 150, 110, 50, 30];
  return { from: "2026-11-01", to: "2026-11-14", total: credits.reduce((a, b) => a + b, 0), categories: cats.map((k, i) => ({ key: k, label: labels[i]!, credits: credits[i]! })), days };
};

export const activityFixture = (more = false): CreditsActivity => ({
  items: [
    { id: "9", at: "2026-11-14T09:30:00.000Z", kind: "spent", category: "replies", category_label: "Replies", label: "Reply to a lead: Priya Shah", credits: 1 },
    { id: "8", at: "2026-11-14T09:10:00.000Z", kind: "spent", category: "build", category_label: "Setup and campaign building", label: "Set up a campaign or plan with the assistant", credits: 38 },
    { id: "7", at: "2026-11-13T15:00:00.000Z", kind: "spent", category: "content", category_label: "Content", label: "Draft a post", credits: 8 },
    { id: "6", at: "2026-11-02T10:00:00.000Z", kind: "added", category: null, category_label: null, label: "Monthly credits added", credits: 11200 },
  ],
  next_before: more ? "6" : null,
});

export const packsFixture = (over: Partial<CreditPacks> = {}): CreditPacks => ({
  currency: "INR", purchase_enabled: false, can_buy: true, expires_after_months: 12,
  items: [
    { id: "small", label: "Small pack", credits: 2000, currency: "INR", price: 499, includes_gst: true },
    { id: "medium", label: "Medium pack", credits: 6000, currency: "INR", price: 1299, includes_gst: true },
    { id: "large", label: "Large pack", credits: 15000, currency: "INR", price: 2799, includes_gst: true },
  ], ...over,
});

export const ratesFixture = (): { items: RateCardItem[] } => ({
  items: [
    { category: "xupy", category_label: "Xupy assistant", label: "Ask the assistant a question", credits: 14, about: true, per: "each" },
    { category: "build", category_label: "Setup and campaign building", label: "Set up a campaign or plan with the assistant", credits: 360, about: true, per: "each" },
    { category: "replies", category_label: "Replies", label: "Reply to a lead", credits: 1, about: false, per: "each" },
    { category: "meetings", category_label: "Meetings", label: "Meeting recording (per 15 minutes)", credits: 20, about: false, per: "per 15 minutes" },
  ],
});
