/**
 * AI credits: the pure rules (lib/ai-credits.ts). No database. Covers modes, billing kind and period, the allowance of each plan, proration,
 * rollover, the split of a charge between the plan and add-on pools, the overdraft, the low/exhausted state, the rounding of the rate card, and the
 * guard that finds model, vendor and token words in a customer response.
 */
import assert from "node:assert/strict";
import { describe, it } from "vitest";
import {
    addMonthsUtc, audioBlocks, billingKind, chargeFor, creditState, effectiveMode, findForbidden, nominalAllowance, parseMode, periodFor, resolvePlanKey, rolloverPlan, roundForDisplay,
    splitDebit, topUpCredits, type BillingSnapshot, type PlanRow,
} from "../lib/ai-credits.js";

const D = (s: string) => new Date(s);
const snap = (o: Partial<BillingSnapshot> = {}): BillingSnapshot => ({ status: "active", expires: D("2026-12-02T10:00:00Z"), seats: 3, currency: "INR", special: false, everSubscribed: true, ...o });
const PLANS: Record<string, PlanRow> = {
    inr_standard: { plan_key: "inr_standard", label: "", region: "india", currency: "INR", credits_per_seat: 5000, trial_credits: 500, rollover_policy: "none", rollover_cap: 0, overdraft_credits: 0, net_revenue_paise_per_seat: 127119 },
    inr_special: { plan_key: "inr_special", label: "", region: "india", currency: "INR", credits_per_seat: 4000, trial_credits: 500, rollover_policy: "none", rollover_cap: 0, overdraft_credits: 0, net_revenue_paise_per_seat: 100000 },
    usd_standard: { plan_key: "usd_standard", label: "", region: "global", currency: "USD", credits_per_seat: 8400, trial_credits: 500, rollover_policy: "none", rollover_cap: 0, overdraft_credits: 0, net_revenue_paise_per_seat: 210000 },
};
const KNOWN = new Set(["inr_standard", "inr_special", "usd_standard", "trial"]);

describe("mode", () => {
    it("defaults to off and ignores junk", () => {
        assert.equal(parseMode(undefined), "off");
        assert.equal(parseMode(""), "off");
        assert.equal(parseMode("ENFORCE"), "enforce");
        assert.equal(parseMode(" shadow "), "shadow");
        assert.equal(parseMode("on"), "off");
    });
    it("an account override wins over the server mode, inherit and junk do not", () => {
        assert.equal(effectiveMode("off", "enforce"), "enforce");
        assert.equal(effectiveMode("enforce", "off"), "off");
        assert.equal(effectiveMode("shadow", "inherit"), "shadow");
        assert.equal(effectiveMode("shadow", null), "shadow");
        assert.equal(effectiveMode("shadow", "nonsense"), "shadow");
    });
});

describe("billing kind and period", () => {
    it("maps subscription status to a kind", () => {
        assert.equal(billingKind(snap({ status: "active" })), "paid");
        assert.equal(billingKind(snap({ status: "past_due" })), "paid");
        assert.equal(billingKind(snap({ status: "trialing" })), "trial");
        assert.equal(billingKind(snap({ status: "canceled" })), "ended");
        assert.equal(billingKind(snap({ status: "inactive", everSubscribed: false, seats: 0 })), "unbilled");
        assert.equal(billingKind(null), "unbilled");
    });
    it("a paid period is the month ending at the provider's date", () => {
        const p = periodFor(snap(), D("2026-11-20T00:00:00Z"))!;
        assert.equal(p.key, "p:2026-12-02");
        assert.equal(p.end.toISOString(), "2026-12-02T10:00:00.000Z");
        assert.equal(p.start.toISOString(), "2026-11-02T10:00:00.000Z");
    });
    it("a late webhook rolls the period forward by whole months and lands on the provider's date later", () => {
        const stale = snap({ expires: D("2026-11-02T10:00:00Z") });
        assert.equal(periodFor(stale, D("2026-11-20T00:00:00Z"))!.key, "p:2026-12-02");
        assert.equal(periodFor(snap({ expires: D("2026-12-02T10:00:00Z") }), D("2026-11-20T00:00:00Z"))!.key, "p:2026-12-02");
    });
    it("month end dates clamp (31 January + 1 month is 28 February)", () => {
        assert.equal(addMonthsUtc(D("2027-01-31T00:00:00Z"), 1).toISOString().slice(0, 10), "2027-02-28");
        assert.equal(addMonthsUtc(D("2026-12-02T00:00:00Z"), -1).toISOString().slice(0, 10), "2026-11-02");
    });
    it("no date on file uses the calendar month", () => {
        const p = periodFor(snap({ expires: null }), D("2026-11-20T00:00:00Z"))!;
        assert.equal(p.end.toISOString().slice(0, 10), "2026-12-01");
    });
    it("a trial is one period that ends with the trial; an ended subscription has none", () => {
        const t = periodFor(snap({ status: "trialing", expires: D("2026-11-10T00:00:00Z") }), D("2026-11-06T00:00:00Z"))!;
        assert.equal(t.key, "trial:2026-11-10");
        assert.equal(periodFor(snap({ status: "canceled" }), D("2026-11-06T00:00:00Z")), null);
    });
});

describe("plan choice and allowance of each plan", () => {
    it("India standard, India special, global and the trial", () => {
        assert.equal(resolvePlanKey({ kind: "paid", currency: "INR", special: false }, KNOWN), "inr_standard");
        assert.equal(resolvePlanKey({ kind: "paid", currency: "INR", special: true }, KNOWN), "inr_special");
        assert.equal(resolvePlanKey({ kind: "paid", currency: "USD", special: false }, KNOWN), "usd_standard");
        assert.equal(resolvePlanKey({ kind: "trial", currency: "INR", special: false }, KNOWN), "trial");
    });
    it("an admin override wins, an unknown one is ignored", () => {
        assert.equal(resolvePlanKey({ kind: "paid", currency: "USD", special: false, override: "inr_special" }, KNOWN), "inr_special");
        assert.equal(resolvePlanKey({ kind: "paid", currency: "USD", special: false, override: "gone" }, KNOWN), "usd_standard");
    });
    it("credits per seat times seats, a trial is a flat amount, other kinds get none", () => {
        assert.equal(nominalAllowance(PLANS.inr_standard, "paid", 1), 5000);
        assert.equal(nominalAllowance(PLANS.inr_special, "paid", 3), 12000);
        assert.equal(nominalAllowance(PLANS.usd_standard, "paid", 2), 16800);
        assert.equal(nominalAllowance(PLANS.usd_standard, "trial", 5), 500);
        assert.equal(nominalAllowance(PLANS.usd_standard, "ended", 5), 0);
        assert.equal(nominalAllowance(PLANS.usd_standard, "paid", 0), 8400, "at least one seat");
    });
});

describe("proration and rollover", () => {
    const start = D("2026-11-01T00:00:00Z"), end = D("2026-12-01T00:00:00Z");
    it("an added seat gets the share of its allowance for the part of the month left", () => {
        assert.equal(topUpCredits({ nominal: 4000, target: 8000, start, end, now: D("2026-11-16T00:00:00Z") }), 2000);
        assert.equal(topUpCredits({ nominal: 4000, target: 8000, start, end, now: start }), 4000);
        assert.equal(topUpCredits({ nominal: 4000, target: 8000, start, end, now: end }), 0);
    });
    it("fewer seats or a cheaper plan never takes credits back", () => {
        assert.equal(topUpCredits({ nominal: 8000, target: 4000, start, end, now: D("2026-11-16T00:00:00Z") }), 0);
        assert.equal(topUpCredits({ nominal: 8000, target: 8000, start, end, now: D("2026-11-16T00:00:00Z") }), 0);
    });
    it("plan credits do not roll over by default, a debt is paid by the next grant, a capped plan carries up to its cap", () => {
        assert.deepEqual(rolloverPlan({ policy: "none", cap: 0, oldBalance: 900, newGrant: 5000 }), { balance: 5000, expired: 900, carried: 0, debt: 0 });
        assert.deepEqual(rolloverPlan({ policy: "none", cap: 0, oldBalance: -150, newGrant: 5000 }), { balance: 4850, expired: 0, carried: 0, debt: 150 });
        assert.deepEqual(rolloverPlan({ policy: "capped", cap: 500, oldBalance: 900, newGrant: 5000 }), { balance: 5500, expired: 400, carried: 500, debt: 0 });
    });
});

describe("charging", () => {
    it("plan credits first, then add-on credits", () => {
        const r = splitDebit({ cost: 10, plan: 6, addon: 100, overdraft: 0, continuing: false });
        assert.deepEqual(r, { ok: true, fromPlan: 6, fromAddon: 4, overdraft: 0 });
        assert.deepEqual(splitDebit({ cost: 3, plan: 6, addon: 100, overdraft: 0, continuing: false }), { ok: true, fromPlan: 3, fromAddon: 0, overdraft: 0 });
    });
    it("a new action needs the credits; it may not use an overdraft even when one is set", () => {
        const r = splitDebit({ cost: 10, plan: 5, addon: 0, overdraft: 400, continuing: false });
        assert.equal(r.ok, false);
    });
    it("with no overdraft (the default) NO charge may take a balance below zero, a continuing step included: it is refused whole, never partly charged", () => {
        const a = splitDebit({ cost: 36, plan: 20, addon: 0, overdraft: 0, continuing: true });
        assert.deepEqual(a, { ok: false, shortBy: 16 });
        assert.equal(splitDebit({ cost: 36, plan: 20, addon: 10, overdraft: 0, continuing: true }).ok, false, "plan and add-on together are still short");
        assert.deepEqual(splitDebit({ cost: 36, plan: 20, addon: 16, overdraft: 0, continuing: true }), { ok: true, fromPlan: 20, fromAddon: 16, overdraft: 0 });
        assert.deepEqual(splitDebit({ cost: 20, plan: 20, addon: 0, overdraft: 0, continuing: true }), { ok: true, fromPlan: 20, fromAddon: 0, overdraft: 0 });
        assert.equal(splitDebit({ cost: 1, plan: 0, addon: 0, overdraft: 0, continuing: true }).ok, false);
    });
    it("every seeded plan has an overdraft of zero (checked against the migration in the real-database tests); an overdraft is an admin's choice", () => {
        for (const p of Object.values(PLANS)) assert.equal(p.overdraft_credits, 0);
    });
    it("when an admin does allow an overdraft, a continuing step may go down to minus it and no further", () => {
        const a = splitDebit({ cost: 36, plan: 10, addon: 0, overdraft: 400, continuing: true });
        assert.deepEqual(a, { ok: true, fromPlan: 36, fromAddon: 0, overdraft: 26 });
        assert.equal(splitDebit({ cost: 36, plan: -380, addon: 0, overdraft: 400, continuing: true }).ok, false);
        assert.equal(splitDebit({ cost: 20, plan: -380, addon: 0, overdraft: 400, continuing: true }).ok, true);
    });
    it("flat credits per unit, audio in 15 minute blocks rounded up", () => {
        assert.equal(chargeFor(20, 3), 60);
        assert.equal(chargeFor(7), 7);
        assert.equal(chargeFor(7, 0), 7);
        assert.equal(audioBlocks(60), 1);
        assert.equal(audioBlocks(900), 1);
        assert.equal(audioBlocks(901), 2);
        assert.equal(audioBlocks(2700), 3);
    });
    it("low at 20 percent of the allowance, exhausted at zero", () => {
        assert.equal(creditState({ remaining: 4000, nominal: 5000 }), "ok");
        assert.equal(creditState({ remaining: 1000, nominal: 5000 }), "low");
        assert.equal(creditState({ remaining: 1001, nominal: 5000 }), "ok");
        assert.equal(creditState({ remaining: 0, nominal: 5000 }), "exhausted");
        assert.equal(creditState({ remaining: -20, nominal: 5000 }), "exhausted");
    });
});

describe("rate card rounding", () => {
    it("reads as about: exact below 10, then nearest 5, 10 and 50", () => {
        assert.deepEqual([1, 7, 9, 14, 22, 94, 360, 372, 1230].map(roundForDisplay), [1, 7, 9, 15, 20, 95, 360, 370, 1250]);
    });
});

describe("the customer guard", () => {
    it("finds a forbidden key at any depth", () => {
        for (const k of ["model", "provider", "tokens_in", "tokens", "prompt", "est_cost_paise", "cost", "margin", "latency_ms"]) {
            assert.ok(findForbidden({ a: [{ b: { [k]: 1 } }] }), k);
        }
    });
    it("finds vendor and model names in values", () => {
        for (const w of ["gpt-5.4-mini", "Groq said no", "whisper-large-v3-turbo", "llama-3.3-70b", "Mistral", "NVIDIA NIM", "OpenAI error", "used 400 tokens", "Cloudflare Vectorize"]) {
            assert.ok(findForbidden({ x: [w] }), w);
        }
    });
    it("lets plain customer data through", () => {
        assert.equal(findForbidden({ remaining: 12, items: [{ label: "Reply to Priya Shah", credits: 1 }], category_label: "Setup and campaign building" }), null);
    });
});
