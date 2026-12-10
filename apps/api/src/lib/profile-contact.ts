/**
 * Contact details in a Unipile LinkedIn profile: emails (`contact_info.emails`, filled for people we are connected with),
 * websites (`websites`, `creator_website`) and the company id of the current role. Pure, so the odd shapes Unipile returns
 * are tested without a network.
 */

const FREE_EMAIL_DOMAINS = new Set([
    "gmail.com", "googlemail.com", "yahoo.com", "ymail.com", "hotmail.com", "outlook.com", "live.com", "msn.com", "icloud.com",
    "me.com", "aol.com", "proton.me", "protonmail.com", "mail.com", "gmx.com", "yandex.com", "zoho.com", "rediffmail.com",
]);

/** Links people put in the website box that are not their company's site. */
const NOT_A_COMPANY_SITE = [
    "linkedin.com", "licdn.com", "lnkd.in", "linktr.ee", "linktree.com", "beacons.ai", "carrd.co", "bio.link", "calendly.com",
    "cal.com", "bit.ly", "twitter.com", "x.com", "instagram.com", "facebook.com", "youtube.com", "youtu.be", "tiktok.com",
    "github.com", "medium.com", "substack.com", "wa.me", "t.me", "docs.google.com", "drive.google.com", "notion.site",
];

const EMAIL_SHAPE = /^[a-z0-9._%+'-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/i;

export function normalizeEmail(raw: unknown): string | null {
    const v = (typeof raw === "object" && raw !== null ? (raw as any).email ?? (raw as any).address : raw);
    if (typeof v !== "string") return null;
    const email = v.trim().toLowerCase().replace(/^mailto:/, "");
    if (email.length > 254 || !EMAIL_SHAPE.test(email)) return null;
    return email;
}

/** Every email LinkedIn lists for the profile, de-duplicated. */
export function extractProfileEmails(profile: Record<string, any> | null | undefined): string[] {
    if (!profile) return [];
    const raw: unknown[] = [];
    const listed = profile.contact_info?.emails;
    if (Array.isArray(listed)) raw.push(...listed);
    else if (listed) raw.push(listed);
    // the fields view-profile used to read; kept in case a profile still carries them
    raw.push(profile.email, profile.contact_email, profile.email_address);
    const out: string[] = [];
    for (const r of raw) {
        const e = normalizeEmail(r);
        if (e && !out.includes(e)) out.push(e);
    }
    return out;
}

export function hostOf(url: unknown): string | null {
    if (typeof url !== "string" || !url.trim()) return null;
    const v = url.trim();
    try {
        const host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? v : `https://${v}`).hostname.toLowerCase().replace(/^www\./, "");
        return host.includes(".") && !/\s/.test(host) ? host : null;
    } catch {
        return null;
    }
}

const isHost = (host: string, list: string[]) => list.some((d) => host === d || host.endsWith(`.${d}`));
export const isFreeEmailDomain = (domain: string) => FREE_EMAIL_DOMAINS.has(domain.toLowerCase());
export const isCompanySiteHost = (host: string | null): host is string => !!host && !isHost(host, NOT_A_COMPANY_SITE);

/** Trimmed URLs with https added when missing, no duplicates, at most 10; entries that are not a website are dropped. */
function normalizeUrls(raw: unknown[]): string[] {
    const out: string[] = [];
    for (const r of raw) {
        if (typeof r !== "string" || !hostOf(r)) continue;
        const url = (/^[a-z][a-z0-9+.-]*:\/\//i.test(r.trim()) ? r.trim() : `https://${r.trim()}`).slice(0, 500);
        if (!out.includes(url)) out.push(url);
        if (out.length >= 10) break;
    }
    return out;
}

/** Every website on the profile: the listed ones, then the creator website. */
export function extractProfileWebsites(profile: Record<string, any> | null | undefined): string[] {
    const creator = extractCreatorWebsite(profile);
    const listed = extractListedWebsites(profile);
    return creator && !listed.includes(creator) ? [...listed, creator].slice(0, 10) : listed;
}

/** Hosts from the listed websites that could be a company site (no LinkedIn, link hubs, social networks). */
export function candidateCompanyHosts(websites: string[]): string[] {
    const hosts: string[] = [];
    for (const w of websites) {
        const h = hostOf(w);
        if (isCompanySiteHost(h) && !hosts.includes(h)) hosts.push(h);
    }
    return hosts;
}

/**
 * Which listed email to keep as THE email: one on the company's own domain first, then any non-free-provider address,
 * then the first one. `domains` are the company domains we know (the company website, the profile's own sites).
 */
export function pickBestEmail(emails: string[], hints: { domains?: string[] } = {}): string | null {
    if (emails.length === 0) return null;
    const domains = (hints.domains ?? []).map((d) => d.toLowerCase());
    const domainOf = (e: string) => e.split("@")[1];
    return (
        emails.find((e) => domains.some((d) => domainOf(e) === d || domainOf(e).endsWith(`.${d}`))) ??
        emails.find((e) => !isFreeEmailDomain(domainOf(e))) ??
        emails[0]
    );
}

export interface RankedDomain {
    host: string;
    /** 'company' = the website of the latest current role, 'email' = the domain of a business email, 'website' = a website listed
     *  on the profile, 'creator' = the creator website, 'other_role' = the site of another current role. */
    source: "company" | "email" | "website" | "creator" | "other_role";
}

/** The websites LISTED on the profile (not the creator website), as written, https added, at most 10. */
export function extractListedWebsites(profile: Record<string, any> | null | undefined): string[] {
    if (!profile || !Array.isArray(profile.websites)) return [];
    return normalizeUrls(profile.websites.map((w: any) => (typeof w === "object" && w ? w.url ?? w.website : w)));
}

/** The creator website (LinkedIn creator mode), or null. */
export function extractCreatorWebsite(profile: Record<string, any> | null | undefined): string | null {
    if (!profile) return null;
    return normalizeUrls([profile.creator_website?.url ?? profile.creator_website])[0] ?? null;
}

/**
 * Every domain we know for the person, best first, de-duplicated; the first is the primary domain and the rest are secondary.
 * Order: the site of the latest current role, the domain of a business email, a listed website, the creator website, then the
 * sites of the other current roles. Only sources tied to the person's current situation are used: no past jobs, no text
 * mentions, and no link hubs, social networks or free email providers.
 */
export function rankDomains(input: { roleDomains?: Array<string | null>; emails?: string[]; listedWebsites?: string[]; creatorWebsite?: string | null }): RankedDomain[] {
    const out: RankedDomain[] = [];
    const add = (host: string | null | undefined, source: RankedDomain["source"]) => {
        const h = (host ?? "").toLowerCase();
        if (h && !out.some((d) => d.host === h)) out.push({ host: h, source });
    };
    const roles = input.roleDomains ?? [];
    add(roles[0], "company");
    for (const e of input.emails ?? []) {
        const d = e.split("@")[1];
        if (d && !isFreeEmailDomain(d)) add(d, "email");
    }
    candidateCompanyHosts(input.listedWebsites ?? []).forEach((h) => add(h, "website"));
    candidateCompanyHosts(input.creatorWebsite ? [input.creatorWebsite] : []).forEach((h) => add(h, "creator"));
    roles.slice(1).forEach((h) => add(h, "other_role"));
    return out;
}

export interface ActiveRole {
    company: string | null;
    company_id: string | null;
    position: string | null;
    start: string | null;
}

/** "2021-03", "2021" or {year, month} as a sortable number (year * 12 + month); unknown = 0. */
function startValue(start: unknown): number {
    if (typeof start === "string") {
        const m = start.match(/^(\d{4})(?:-(\d{1,2}))?/);
        return m ? Number(m[1]) * 12 + (m[2] ? Number(m[2]) : 1) : 0;
    }
    if (start && typeof start === "object") {
        const y = Number((start as any).year);
        return Number.isFinite(y) ? y * 12 + (Number((start as any).month) || 1) : 0;
    }
    return 0;
}

const startLabel = (start: unknown): string | null => {
    if (typeof start === "string" && start) return start.slice(0, 20);
    if (start && typeof start === "object" && Number.isFinite(Number((start as any).year))) {
        const m = Number((start as any).month);
        return m ? `${(start as any).year}-${String(m).padStart(2, "0")}` : String((start as any).year);
    }
    return null;
};

/**
 * Every role the person holds NOW (no end date, or marked current), latest start first: the first one is the main role.
 * Past roles are not returned, so their companies never get looked up or stored. Some people hold more than one role.
 */
export function activeRoles(experience: unknown): ActiveRole[] {
    if (!Array.isArray(experience)) return [];
    return (experience.filter((e) => e && typeof e === "object") as Array<Record<string, any>>)
        .map((e, i) => ({ e, i }))
        .filter(({ e }) => e.current === true || e.status === "current" || !e.end)
        .sort((a, b) => startValue(b.e.start) - startValue(a.e.start) || a.i - b.i)
        .map(({ e }) => ({
            company: typeof e.company === "string" && e.company ? e.company.slice(0, 255) : null,
            company_id: e.company_id ? String(e.company_id).slice(0, 64) : null,
            position: typeof e.position === "string" && e.position ? e.position.slice(0, 255) : null,
            start: startLabel(e.start),
        }));
}

/** LinkedIn company id of the main (latest current) role that has one. */
export function currentCompanyId(experience: unknown): string | null {
    return activeRoles(experience).find((r) => r.company_id)?.company_id ?? null;
}
