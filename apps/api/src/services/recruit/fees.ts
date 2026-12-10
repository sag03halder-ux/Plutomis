/**
 * Agency money and names, pure (no database, no clock unless passed in): the placement fee from a client's terms, the guarantee end date, the revenue
 * summary, and the keys that warn about a client added twice.
 */

export const FEE_TYPES = ["percent", "fixed"] as const;
export type FeeType = (typeof FEE_TYPES)[number];
export const INVOICE_STATUSES = ["not_sent", "sent", "paid"] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

export interface FeeTerms { fee_type: FeeType | null; fee_percent: number | null; fee_fixed: number | null; fee_currency: string | null; guarantee_days: number | null }

const round2 = (n: number) => Math.round(n * 100) / 100;

/** The fee a placement earns under the client's terms: a percentage of the first year's salary, or the fixed fee. Null when it cannot be worked out. */
export function computeFee(terms: Pick<FeeTerms, "fee_type" | "fee_percent" | "fee_fixed"> | null | undefined, salary: number | null | undefined): number | null {
    if (!terms?.fee_type) return null;
    if (terms.fee_type === "fixed") return terms.fee_fixed === null || terms.fee_fixed === undefined || !Number.isFinite(Number(terms.fee_fixed)) ? null : round2(Number(terms.fee_fixed));
    const pct = Number(terms.fee_percent);
    const s = Number(salary);
    if (terms.fee_percent === null || terms.fee_percent === undefined || !Number.isFinite(pct) || salary === null || salary === undefined || !Number.isFinite(s)) return null;
    return round2((s * pct) / 100);
}

/** "2026-03-01" plus the guarantee days, as a date (UTC). Null without a start date or a guarantee. */
export function guaranteeEnd(startDate: string | null | undefined, days: number | null | undefined): string | null {
    if (!startDate || !/^\d{4}-\d{2}-\d{2}$/.test(startDate) || days === null || days === undefined || !Number.isFinite(Number(days)) || Number(days) <= 0) return null;
    const t = Date.parse(`${startDate}T00:00:00Z`);
    if (!Number.isFinite(t)) return null;
    return new Date(t + Number(days) * 86_400_000).toISOString().slice(0, 10);
}

/** Words that do not tell two companies apart ("Acme Inc." and "ACME" are the same client). */
const SUFFIXES = new Set(["inc", "incorporated", "ltd", "limited", "llc", "llp", "plc", "gmbh", "ag", "sa", "sas", "bv", "nv", "pvt", "private", "co", "corp", "corporation", "company", "group", "holdings", "the"]);

export function clientNameKey(name: string): string {
    const words = String(name ?? "")
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[̀-ͯ]/g, "")
        .replace(/&/g, " and ")
        .replace(/[^a-z0-9]+/g, " ")
        .trim()
        .split(" ")
        .filter(Boolean);
    const kept = words.filter((w) => !SUFFIXES.has(w));
    return (kept.length ? kept : words).join(" ").slice(0, 200);
}

/** The host of a website, lower case, without "www.": "https://www.Acme.com/jobs" is "acme.com". Null when it is not a usable web address. */
export function domainOf(website: string | null | undefined): string | null {
    const raw = String(website ?? "").trim();
    if (!raw) return null;
    try {
        const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
        if (u.protocol !== "http:" && u.protocol !== "https:") return null;
        const host = u.hostname.toLowerCase().replace(/^www\./, "");
        return host.includes(".") ? host.slice(0, 255) : null;
    } catch {
        return null;
    }
}

export interface PlacementRow { start_date: string; client_id: string | null; client_name: string | null; recruiter_id: string | null; currency: string | null; fee_amount: number | null; invoice_status: string }

type Money = Record<string, number>;
const add = (m: Money, cur: string | null, n: number | null) => {
    if (n === null || !Number.isFinite(n)) return;
    const k = (cur || "N/A").toUpperCase();
    m[k] = round2((m[k] ?? 0) + n);
};

export interface RevenueSummary {
    totals: { placements: number; fees: Money; unpaid: Money; paid: Money };
    by_month: Array<{ month: string; placements: number; fees: Money }>;
    by_client: Array<{ client_id: string | null; name: string; placements: number; fees: Money }>;
    by_recruiter: Array<{ recruiter_id: string | null; placements: number; fees: Money }>;
}

/** Placements and fees per start month, per client and per recruiter. Each currency is added up on its own (never converted). */
export function summarize(rows: PlacementRow[]): RevenueSummary {
    const totals = { placements: 0, fees: {} as Money, unpaid: {} as Money, paid: {} as Money };
    const months = new Map<string, { placements: number; fees: Money }>();
    const clients = new Map<string, { client_id: string | null; name: string; placements: number; fees: Money }>();
    const recruiters = new Map<string, { recruiter_id: string | null; placements: number; fees: Money }>();
    for (const r of rows) {
        const fee = r.fee_amount === null || r.fee_amount === undefined ? null : Number(r.fee_amount);
        totals.placements++;
        add(totals.fees, r.currency, fee);
        add(r.invoice_status === "paid" ? totals.paid : totals.unpaid, r.currency, fee);
        const month = String(r.start_date).slice(0, 7);
        const m = months.get(month) ?? { placements: 0, fees: {} };
        m.placements++;
        add(m.fees, r.currency, fee);
        months.set(month, m);
        const ck = r.client_id ?? "";
        const c = clients.get(ck) ?? { client_id: r.client_id, name: r.client_name ?? "No client", placements: 0, fees: {} };
        c.placements++;
        add(c.fees, r.currency, fee);
        clients.set(ck, c);
        const rk = r.recruiter_id ?? "";
        const p = recruiters.get(rk) ?? { recruiter_id: r.recruiter_id, placements: 0, fees: {} };
        p.placements++;
        add(p.fees, r.currency, fee);
        recruiters.set(rk, p);
    }
    const byTotal = (a: { placements: number; fees: Money }, b: { placements: number; fees: Money }) =>
        Object.values(b.fees).reduce((x, y) => x + y, 0) - Object.values(a.fees).reduce((x, y) => x + y, 0) || b.placements - a.placements;
    return {
        totals,
        by_month: [...months.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, v]) => ({ month, ...v })),
        by_client: [...clients.values()].sort(byTotal),
        by_recruiter: [...recruiters.values()].sort(byTotal),
    };
}
