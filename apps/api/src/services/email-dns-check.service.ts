/**
 * SPF / DMARC / DKIM check for the domain a mailbox sends from. Read-only: it only asks DNS.
 *
 * Every answer is pass / warn / fail with a plain-language summary and, when something is wrong, what to change. Lookups use node:dns with a
 * short timeout (a dead resolver cannot hang a request); results are cached in memory for EMAIL_DNS_CACHE_HOURS (default 4) per domain + selector.
 *
 * DKIM cannot be listed from DNS (a selector has to be known), so the common selectors of the big providers are tried plus any selector the user
 * gives. Not finding one is a warning, not a failure, unless the user named the selector.
 */
import { Resolver } from "node:dns/promises";

export type CheckStatus = "pass" | "warn" | "fail";
export type DnsResolver = { resolveTxt(name: string): Promise<string[][]> };

export type SpfResult = { status: CheckStatus; record: string | null; summary: string; fix: string | null; all_qualifier: string | null; dns_lookups: number };
export type DmarcResult = { status: CheckStatus; record: string | null; summary: string; fix: string | null; policy: string | null; subdomain_policy: string | null; pct: number | null; reporting: boolean };
export type DkimResult = { status: CheckStatus; summary: string; fix: string | null; selectors_found: { selector: string; record: string }[]; selectors_tried: string[] };
export type EmailDnsReport = { domain: string; checked_at: string; cached: boolean; /** true when `refresh` was asked for but a refresh of this domain ran in the last 10 minutes, so the cached answer was used */ refresh_ignored?: boolean; overall: CheckStatus; spf: SpfResult; dmarc: DmarcResult; dkim: DkimResult };

export const COMMON_DKIM_SELECTORS = [
    "default", "google", "selector1", "selector2", "k1", "k2", "k3", "s1", "s2", "mail", "dkim", "smtp", "mandrill", "mxvue", "cm", "zoho", "mta",
    "protonmail", "protonmail2", "protonmail3", "fm1", "fm2", "fm3", "everlytickey1", "everlytickey2", "sig1", "ses", "amazonses", "mailo",
];

const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const SELECTOR_RE = /^[a-z0-9]([a-z0-9._-]{0,61}[a-z0-9])?$/i;

export class DnsCheckInputError extends Error {}

/** Names that never exist in public DNS: the check would only query internal resolvers for them (a probe), so they are refused up front. */
const PRIVATE_SUFFIXES = new Set(["internal", "local", "localhost", "localdomain", "lan", "corp", "home", "intranet", "private", "arpa", "onion"]);

export function normaliseDomain(raw: unknown): string {
    const v = String(raw ?? "").trim().toLowerCase().replace(/\.$/, "");
    const d = v.includes("@") ? v.slice(v.lastIndexOf("@") + 1) : v;
    if (!DOMAIN_RE.test(d)) throw new DnsCheckInputError("Not a valid domain");
    if (PRIVATE_SUFFIXES.has(d.slice(d.lastIndexOf(".") + 1))) throw new DnsCheckInputError("Not a public domain");
    return d;
}

export function normaliseSelector(raw: unknown): string | null {
    if (raw === undefined || raw === null || raw === "") return null;
    const v = String(raw).trim().toLowerCase();
    if (!SELECTOR_RE.test(v)) throw new DnsCheckInputError("Not a valid DKIM selector");
    return v;
}

let defaultResolver: DnsResolver | null = null;
function systemResolver(): DnsResolver {
    if (!defaultResolver) defaultResolver = new Resolver({ timeout: 3000, tries: 2 });
    return defaultResolver;
}

type Lookup = { records: string[]; error: string | null };

async function txt(resolver: DnsResolver, name: string): Promise<Lookup> {
    try {
        const rows = await resolver.resolveTxt(name);
        return { records: rows.map((parts) => parts.join("")), error: null };
    } catch (err: any) {
        const code = String(err?.code ?? "");
        if (code === "ENODATA" || code === "ENOTFOUND" || code === "NXDOMAIN" || code === "ENOTIMP") return { records: [], error: null };
        return { records: [], error: code || "DNS_ERROR" };
    }
}

const worst = (...s: CheckStatus[]): CheckStatus => (s.includes("fail") ? "fail" : s.includes("warn") ? "warn" : "pass");

export function evaluateSpf(lookup: Lookup, domain: string): SpfResult {
    const none = { record: null, all_qualifier: null, dns_lookups: 0 };
    if (lookup.error) return { status: "warn", ...none, summary: `Could not read the SPF record (DNS error ${lookup.error}). Try again in a few minutes.`, fix: null };
    const spf = lookup.records.filter((r) => /^v=spf1(\s|$)/i.test(r.trim()));
    if (spf.length === 0) {
        return { status: "fail", ...none, summary: `${domain} has no SPF record, so receiving servers cannot tell that your mail provider may send for it.`, fix: `Add a TXT record on ${domain} that starts with "v=spf1", includes your email provider (for example "v=spf1 include:<your provider's SPF host> ~all"), and ends with ~all or -all.` };
    }
    if (spf.length > 1) {
        return { status: "fail", record: spf[0]!, all_qualifier: null, dns_lookups: 0, summary: `${domain} has ${spf.length} SPF records. More than one makes SPF fail for every message.`, fix: "Merge them into one TXT record: keep a single \"v=spf1 ...\" and put all the include: entries in it." };
    }
    const record = spf[0]!.trim();
    const terms = record.split(/\s+/).slice(1);
    const lookups = terms.filter((t) => /^[+\-~?]?(include|a|mx|ptr|exists)([:/]|$)/i.test(t) || /^redirect=/i.test(t)).length;
    const all = terms.find((t) => /^[+\-~?]?all$/i.test(t)) ?? null;
    const qualifier = all ? (/^[+\-~?]/.test(all) ? all[0]! : "+") : null;
    const issues: string[] = [];
    let status: CheckStatus = "pass";
    let fix: string | null = null;
    if (qualifier === "+" ) {
        status = "fail";
        issues.push("it ends with +all, which lets anyone send as this domain");
        fix = "Change the ending to ~all (or -all once you are sure every sender is listed).";
    } else if (qualifier === "?") {
        status = "warn";
        issues.push("it ends with ?all, which says nothing about unlisted senders");
        fix = "Change ?all to ~all (or -all).";
    } else if (!all && !terms.some((t) => /^redirect=/i.test(t))) {
        status = "warn";
        issues.push("it has no 'all' at the end");
        fix = "End the record with ~all (or -all).";
    }
    if (lookups > 10) {
        status = worst(status, "fail");
        issues.push(`it needs ${lookups} DNS lookups at the top level (the limit is 10), so SPF will error`);
        fix = `${fix ? fix + " " : ""}Remove include: entries you no longer use, or flatten them.`;
    } else if (lookups > 8) {
        status = worst(status, "warn");
        issues.push(`it uses ${lookups} of the 10 allowed DNS lookups before counting nested includes`);
        fix = fix ?? "Remove include: entries you no longer use so nested includes do not push it over 10.";
    }
    const summary = status === "pass" ? `SPF is set up (${qualifier === "-" ? "strict -all" : "soft ~all"}).` : `SPF record found, but ${issues.join("; ")}.`;
    return { status, record, summary, fix, all_qualifier: qualifier, dns_lookups: lookups };
}

export function evaluateDmarc(lookup: Lookup, domain: string): DmarcResult {
    const empty = { policy: null, subdomain_policy: null, pct: null, reporting: false };
    if (lookup.error) return { status: "warn", record: null, ...empty, summary: `Could not read the DMARC record (DNS error ${lookup.error}). Try again in a few minutes.`, fix: null };
    const found = lookup.records.filter((r) => /^v=DMARC1\s*(;|$)/i.test(r.trim()));
    if (found.length === 0) {
        return { status: "fail", record: null, ...empty, summary: `${domain} has no DMARC record. Gmail and Yahoo expect one from anyone sending cold or bulk email.`, fix: `Add a TXT record named _dmarc.${domain} with the value "v=DMARC1; p=none; rua=mailto:<an address you read>". Start with p=none, then move to quarantine once reports look clean.` };
    }
    if (found.length > 1) {
        return { status: "fail", record: found[0]!, ...empty, summary: `${domain} has ${found.length} DMARC records; receivers ignore them all when there is more than one.`, fix: `Delete the extras so _dmarc.${domain} has exactly one TXT record.` };
    }
    const record = found[0]!.trim();
    const tags: Record<string, string> = {};
    for (const part of record.split(";")) {
        const i = part.indexOf("=");
        if (i > 0) tags[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim();
    }
    const policy = (tags.p ?? "").toLowerCase() || null;
    const sp = (tags.sp ?? "").toLowerCase() || null;
    const pctRaw = tags.pct !== undefined ? Number(tags.pct) : 100;
    const pct = Number.isFinite(pctRaw) ? Math.min(Math.max(pctRaw, 0), 100) : 100;
    const reporting = /mailto:/i.test(tags.rua ?? "");
    const base = { record, policy, subdomain_policy: sp, pct, reporting };
    if (!policy || !["none", "quarantine", "reject"].includes(policy)) {
        return { status: "fail", ...base, summary: "The DMARC record has no valid p= policy, so receivers ignore it.", fix: 'Set p= to none, quarantine or reject, for example "v=DMARC1; p=none; rua=mailto:<an address you read>".' };
    }
    if (policy === "none") {
        return { status: "warn", ...base, summary: "DMARC is present but only monitors (p=none): spoofed mail is still delivered.", fix: reporting ? "When the reports show only your own mail passing, change p=none to p=quarantine." : "Add rua=mailto:<an address you read> to get reports, then move p=none to p=quarantine when they look clean." };
    }
    if (pct < 100) {
        return { status: "warn", ...base, summary: `DMARC is ${policy} but applies to only ${pct}% of mail.`, fix: "Raise pct to 100 (or remove it) once you are comfortable." };
    }
    return { status: "pass", ...base, summary: `DMARC is enforced (p=${policy}).`, fix: null };
}

export function evaluateDkim(found: { selector: string; record: string }[], tried: string[], userSelector: string | null, userLookupError: string | null): DkimResult {
    const good = found.filter((f) => /\bp=[A-Za-z0-9+/=]{20,}/.test(f.record.replace(/\s+/g, "")));
    if (good.length > 0) {
        return { status: "pass", summary: `DKIM key found for selector ${good.map((g) => `"${g.selector}"`).join(", ")}.`, fix: null, selectors_found: good, selectors_tried: tried };
    }
    if (found.length > 0) {
        return { status: "fail", summary: `The DKIM record for "${found[0]!.selector}" has an empty key (p=), which means it was revoked.`, fix: "Publish the public key your email provider gives you for this selector, or remove the record if you no longer use it.", selectors_found: found, selectors_tried: tried };
    }
    if (userSelector) {
        return { status: "fail", summary: userLookupError ? `Could not read ${userSelector}._domainkey (DNS error ${userLookupError}).` : `No DKIM record at ${userSelector}._domainkey for this domain.`, fix: `In your email provider's settings find the DKIM record for this domain and add it as a TXT (or CNAME) record named ${userSelector}._domainkey.`, selectors_found: [], selectors_tried: tried };
    }
    return { status: "warn", summary: "No DKIM record found under the common selector names. Your provider may use a different selector.", fix: "Enter the selector your email provider shows (for example google, selector1 or s1) and check again. If your provider shows no DKIM setup, turn DKIM signing on there and add the record they give you.", selectors_found: [], selectors_tried: tried };
}

type CacheEntry = { at: number; report: EmailDnsReport };
const cache = new Map<string, CacheEntry>();
const MAX_CACHE = 500;
const cacheMs = () => {
    const h = Number(process.env.EMAIL_DNS_CACHE_HOURS);
    return (Number.isFinite(h) && h >= 0 && h <= 48 ? h : 4) * 3_600_000;
};
const refreshedAt = new Map<string, number>();
export const REFRESH_COOLDOWN_MS = 10 * 60_000;
export const clearEmailDnsCache = () => { cache.clear(); refreshedAt.clear(); };

export async function checkEmailDns(
    domainInput: string,
    opts: { selector?: string | null; resolver?: DnsResolver; refresh?: boolean; now?: () => number } = {},
): Promise<EmailDnsReport> {
    const domain = normaliseDomain(domainInput);
    const selector = normaliseSelector(opts.selector);
    const now = opts.now ?? Date.now;
    const key = `${domain}|${selector ?? ""}`;
    // a forced refresh is honoured once per domain per 10 minutes; otherwise the cached answer is used and says so
    let refresh = !!opts.refresh;
    let refreshIgnored = false;
    if (refresh) {
        const last = refreshedAt.get(domain);
        if (last !== undefined && now() - last < REFRESH_COOLDOWN_MS) { refresh = false; refreshIgnored = true; }
        else {
            if (refreshedAt.size >= MAX_CACHE) refreshedAt.delete(refreshedAt.keys().next().value as string);
            refreshedAt.set(domain, now());
        }
    }
    const hit = cache.get(key);
    if (!refresh && !opts.resolver && hit && now() - hit.at < cacheMs()) return { ...hit.report, cached: true, ...(refreshIgnored ? { refresh_ignored: true } : {}) };

    const resolver = opts.resolver ?? systemResolver();
    const tried = [...new Set([...(selector ? [selector] : []), ...COMMON_DKIM_SELECTORS])];
    const [spfRaw, dmarcRaw, ...dkimRaw] = await Promise.all([
        txt(resolver, domain),
        txt(resolver, `_dmarc.${domain}`),
        ...tried.map(async (s) => ({ s, l: await txt(resolver, `${s}._domainkey.${domain}`) })),
    ]);
    const found: { selector: string; record: string }[] = [];
    let userErr: string | null = null;
    for (const { s, l } of dkimRaw as { s: string; l: Lookup }[]) {
        const rec = l.records.find((r) => /v=DKIM1/i.test(r) || /\bp=/.test(r));
        if (rec) found.push({ selector: s, record: rec.slice(0, 400) });
        if (s === selector && l.error) userErr = l.error;
    }
    const spf = evaluateSpf(spfRaw as Lookup, domain);
    const dmarc = evaluateDmarc(dmarcRaw as Lookup, domain);
    const dkim = evaluateDkim(found, tried, selector, userErr);
    const report: EmailDnsReport = { domain, checked_at: new Date(now()).toISOString(), cached: false, overall: worst(spf.status, dmarc.status, dkim.status), spf, dmarc, dkim };
    if (!opts.resolver) {
        if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value as string);
        cache.set(key, { at: now(), report });
    }
    return refreshIgnored ? { ...report, refresh_ignored: true } : report;
}

/** The domain a mailbox sends from: the configured from address, else the account address. */
export function sendingDomainOf(account: { email_address?: string | null; settings_json?: unknown }): string | null {
    return sendingDomainCheck(account).domain;
}

/** Like sendingDomainOf, but says why when there is none: `error` is the validation message of the first candidate that was refused (for example a private suffix). */
export function sendingDomainCheck(account: { email_address?: string | null; settings_json?: unknown }): { domain: string | null; error: string | null } {
    let from: unknown = null;
    let error: string | null = null;
    try {
        const s = typeof account.settings_json === "string" ? JSON.parse(account.settings_json) : account.settings_json;
        from = (s as any)?.fromEmail;
    } catch {
        /* no settings */
    }
    for (const candidate of [from, account.email_address]) {
        try {
            if (candidate) return { domain: normaliseDomain(candidate), error: null };
        } catch (err) {
            if (!error && err instanceof DnsCheckInputError) error = err.message; // try the next candidate
        }
    }
    return { domain: null, error };
}
