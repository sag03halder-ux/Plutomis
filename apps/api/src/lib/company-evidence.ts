/**
 * Revenue and funding lines about a company from web search results, shown as "reported by" evidence next to our own estimate and
 * never in place of it: the sources are other sites' estimates and they disagree with each other. Pure.
 *
 * Measured on ten small companies, a plain `"Name" annual revenue` search put a usable figure on a company-profile page for about
 * four of ten, so this is a bonus. Every line must name the company, and revenue only counts from company-profile sites.
 */

export interface Evidence {
    kind: "revenue" | "funding";
    /** What to show, for example "Reported $4.2M revenue (Kona Equity)". */
    text: string;
    source: string;
    url: string | null;
}

export interface SearchResult {
    url: string;
    title?: string | null;
    content?: string | null;
}

/** Sites that publish company revenue estimates. Revenue found anywhere else (news, Wikipedia, stock pages) is not used. */
const PROFILE_HOSTS: Record<string, string> = {
    "zoominfo.com": "ZoomInfo", "growjo.com": "Growjo", "getlatka.com": "Latka", "owler.com": "Owler", "tracxn.com": "Tracxn",
    "crunchbase.com": "Crunchbase", "pitchbook.com": "PitchBook", "rocketreach.co": "RocketReach", "prospeo.io": "Prospeo",
    "craft.co": "Craft", "cbinsights.com": "CB Insights", "dnb.com": "Dun & Bradstreet", "leadiq.com": "LeadIQ", "apollo.io": "Apollo",
    "konaequity.com": "Kona Equity", "buzzfile.com": "Buzzfile", "globaldata.com": "GlobalData", "comparably.com": "Comparably",
    "datanyze.com": "Datanyze", "signalhire.com": "SignalHire", "compworth.com": "CompWorth", "privatemarketview.com": "PrivateMarketView",
};

const MONEY = String.raw`\$\s?\d[\d,.]*\s?(?:k|m|b|mm|million|billion|thousand)?(?![\w])`;
// "sales" alone is not enough: "sales reps earn $70000" is a salary. Revenue needs the word revenue, or "annual sales" / "sales of".
const NOT_SALES_ROLE = String.raw`(?!\s+(?:reps?|managers?|teams?|executives?|associates?|directors?|jobs?|positions?|roles?))`;
const REVENUE = new RegExp(
    String.raw`(?:revenue|annual sales|sales of|in sales)[^.$]{0,60}?(${MONEY})|(${MONEY})[^.]{0,40}?(?:in\s)?(?:annual\s)?(?:revenue|sales\b${NOT_SALES_ROLE})`,
    "i",
);
const FUNDING = new RegExp(String.raw`(?:rais(?:ed|es)|funding|seed|series\s[a-d]|investment)[^.$]{0,60}?(${MONEY})|(${MONEY})[^.]{0,40}?(?:rais|funding|seed|series\s[a-d]|investment)`, "i");

const hostOf = (url: string): string => {
    try { return new URL(url).hostname.replace(/^www\./, "").toLowerCase(); } catch { return ""; }
};
const profileSource = (host: string): string | null => {
    for (const [domain, label] of Object.entries(PROFILE_HOSTS)) if (host === domain || host.endsWith(`.${domain}`)) return label;
    return null;
};
const sourceName = (host: string) => profileSource(host) ?? host;

export function extractEvidence(company: { name: string | null; domain: string | null }, results: SearchResult[]): Evidence[] {
    const name = company.name?.trim().toLowerCase();
    const domain = company.domain?.trim().toLowerCase();
    if (!name && !domain) return [];
    let revenue: Evidence | null = null;
    let funding: Evidence | null = null;

    for (const r of results) {
        const host = hostOf(r.url);
        if (!host) continue;
        const text = `${r.title ?? ""} ${r.content ?? ""}`;
        const lower = text.toLowerCase();
        // the result must be about this company, by name or by its site
        if (!((name && lower.includes(name)) || (domain && (lower.includes(domain) || host === domain || host.endsWith(`.${domain}`))))) continue;

        const fromProfile = profileSource(host);
        if (!revenue && fromProfile) {
            const m = text.match(REVENUE);
            const figure = m && (m[1] ?? m[2])?.trim().replace(/[.,]$/, "");
            if (figure) revenue = { kind: "revenue", text: `Reported ${figure} revenue (${fromProfile})`, source: fromProfile, url: r.url };
        }
        if (!funding) {
            const m = text.match(FUNDING);
            const figure = m && (m[1] ?? m[2])?.trim().replace(/[.,]$/, "");
            if (figure) funding = { kind: "funding", text: `${figure} (${sourceName(host)})`, source: sourceName(host), url: r.url };
        }
        if (revenue && funding) break;
    }
    return [revenue, funding].filter((e): e is Evidence => !!e);
}
