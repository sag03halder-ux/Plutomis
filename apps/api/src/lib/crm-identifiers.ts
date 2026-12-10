/**
 * Identifier normalisation for CRM identity resolution (migration 39). Pure functions, no I/O.
 *
 * A person is known by several ids: the Unipile/LinkedIn provider id (ACo...), a member urn, the vanity slug in the
 * profile URL, a Sales Navigator id, an email, a phone number. Each is normalised to ONE stable string so the
 * unique index on person_identifiers (workspace_id, kind, value_norm) can recognise the same person across sheets:
 *  - provider ids and urns keep their case (LinkedIn ids are case sensitive);
 *  - slugs, emails and domains are lowercased.
 * A company is known by its LinkedIn company id, its domain, or (only when it has nothing stronger) its normalised
 * name. Free-mail and social domains never become a company.
 */

import { CHANNEL_ID_KINDS, normaliseChannelIdentifier } from "./channel-identifiers.js";

// The channel kinds (migration 226: facebook_psid, instagram_id, x_user_id, x_handle, reddit_username) come after the original six.
export const PERSON_ID_KINDS = ["linkedin_provider_id", "member_urn", "sales_nav_id", "linkedin_slug", "email", "phone", ...CHANNEL_ID_KINDS] as const;
export type PersonIdKind = (typeof PERSON_ID_KINDS)[number];

export const COMPANY_ID_KINDS = ["linkedin_company_id", "domain", "name_alt"] as const;
export type CompanyIdKind = (typeof COMPANY_ID_KINDS)[number];

export type PersonIdentifier = { kind: PersonIdKind; value_norm: string };
export type CompanyIdentifier = { kind: CompanyIdKind; value_norm: string };

const MAX_NORM = 255;

/** Strongest first: used to order claims and to pick the winner when identifiers point at different people. */
export const PERSON_KIND_STRENGTH: Record<PersonIdKind, number> = {
    linkedin_provider_id: 0,
    member_urn: 1,
    sales_nav_id: 2,
    linkedin_slug: 3,
    email: 4,
    phone: 5,
    // channel ids rank after every original kind, so an existing person's winner and claim order never change
    facebook_psid: 6,
    instagram_id: 7,
    x_user_id: 8,
    x_handle: 9,
    reddit_username: 10,
};

const PROVIDER_ID_RE = /^AC[A-Za-z0-9_-]{15,200}$/;

/** Domains that identify a mailbox provider, not a company. */
export const FREE_MAIL_DOMAINS = new Set([
    "gmail.com", "googlemail.com", "yahoo.com", "yahoo.co.uk", "yahoo.co.in", "yahoo.fr", "yahoo.de", "yahoo.es", "yahoo.it",
    "ymail.com", "rocketmail.com", "outlook.com", "outlook.fr", "outlook.de", "hotmail.com", "hotmail.co.uk", "hotmail.fr",
    "hotmail.de", "hotmail.it", "hotmail.es", "live.com", "live.co.uk", "live.fr", "msn.com", "icloud.com", "me.com", "mac.com",
    "aol.com", "proton.me", "protonmail.com", "protonmail.ch", "pm.me", "gmx.com", "gmx.de", "gmx.net", "gmx.at", "mail.com",
    "zoho.com", "zohomail.com", "yandex.com", "yandex.ru", "mail.ru", "bk.ru", "inbox.ru", "list.ru", "rambler.ru", "qq.com",
    "163.com", "126.com", "sina.com", "naver.com", "daum.net", "hanmail.net", "rediffmail.com", "fastmail.com", "fastmail.fm",
    "hey.com", "tutanota.com", "tuta.io", "web.de", "t-online.de", "freenet.de", "orange.fr", "free.fr", "wanadoo.fr",
    "laposte.net", "sfr.fr", "libero.it", "virgilio.it", "comcast.net", "verizon.net", "att.net", "sbcglobal.net", "cox.net",
    "btinternet.com", "bigpond.com", "optusnet.com.au", "seznam.cz", "wp.pl", "o2.pl", "interia.pl", "inbox.com", "duck.com",
    "skiff.com", "mailinator.com", "guerrillamail.com", "10minutemail.com", "yopmail.com",
]);

/** Sites a profile lists as "website" that are not the person's company. */
export const NON_COMPANY_DOMAINS = new Set([
    "linkedin.com", "lnkd.in", "facebook.com", "fb.com", "twitter.com", "x.com", "instagram.com", "youtube.com", "youtu.be",
    "tiktok.com", "github.com", "gitlab.com", "linktr.ee", "bit.ly", "calendly.com", "medium.com", "substack.com", "notion.site",
    "google.com", "docs.google.com", "drive.google.com", "wa.me", "t.me", "wordpress.com", "blogspot.com", "wixsite.com",
    "about.me", "behance.net", "dribbble.com", "pinterest.com", "reddit.com",
]);

function clip(value: string): string | null {
    const v = value.trim();
    return v.length > 0 && v.length <= MAX_NORM ? v : null;
}

function safeDecode(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

export function normaliseEmail(raw: unknown): string | null {
    if (typeof raw !== "string") return null;
    const v = raw.trim().toLowerCase().replace(/^mailto:/, "");
    if (!/^[^\s@,;<>()]+@[^\s@,;<>()]+\.[^\s@,;<>()]+$/.test(v)) return null;
    return clip(v);
}

export function domainOfEmail(email: string | null | undefined): string | null {
    const e = normaliseEmail(email);
    return e ? e.slice(e.lastIndexOf("@") + 1) : null;
}

export function normalisePhone(raw: unknown): string | null {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    const digits = trimmed.replace(/[^\d]/g, "");
    if (digits.length < 7 || digits.length > 15) return null;
    return trimmed.startsWith("+") || trimmed.startsWith("00") ? `+${digits.replace(/^00/, "")}` : digits;
}

/** A domain from a bare domain, a website or an email address. Strips scheme, credentials, port, path and a leading www. */
export function normaliseDomain(raw: unknown): string | null {
    if (typeof raw !== "string") return null;
    let v = raw.trim().toLowerCase();
    if (!v) return null;
    if (v.includes("@") && !v.includes("/")) v = v.slice(v.lastIndexOf("@") + 1);
    v = v.replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/^[^/@]*@/, "");
    v = v.split(/[/?#]/)[0]!.replace(/:\d+$/, "").replace(/^www\d*\./, "").replace(/\.$/, "");
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(v)) return null;
    if (/^\d+(\.\d+){3}$/.test(v)) return null; // an IP address
    return clip(v);
}

/** True for a mailbox provider or a social/link site: such a domain never becomes a company. */
export function isNonCompanyDomain(domain: string): boolean {
    if (FREE_MAIL_DOMAINS.has(domain) || NON_COMPANY_DOMAINS.has(domain)) return true;
    // a subdomain of a non-company site, for example someone.wordpress.com or user.medium.com
    for (const d of NON_COMPANY_DOMAINS) if (domain.endsWith(`.${d}`)) return true;
    return false;
}

/** A company domain, or null when the input is not a domain or belongs to a free-mail or social site. */
export function companyDomain(raw: unknown): string | null {
    const d = normaliseDomain(raw);
    return d && !isNonCompanyDomain(d) ? d : null;
}

const LEGAL_SUFFIXES = new Set([
    "inc", "incorporated", "llc", "llp", "lp", "ltd", "limited", "gmbh", "ag", "corp", "corporation", "co", "company", "plc",
    "pvt", "private", "pte", "sa", "sarl", "bv", "nv", "oy", "ab", "as", "srl", "spa", "kg", "ug", "pty", "sdn", "bhd", "llc.",
]);

/** Name key for a company that has no id or domain: case, accents, punctuation and trailing legal suffixes ignored. */
export function normaliseCompanyName(raw: unknown): string | null {
    if (typeof raw !== "string") return null;
    let v = raw.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\./g, "").replace(/&/g, " and ");
    v = v.replace(/[^a-z0-9Ѐ-ӿ぀-ヿ一-鿿 ]+/g, " ").replace(/\s+/g, " ").trim();
    const words = v.split(" ");
    while (words.length > 1 && LEGAL_SUFFIXES.has(words[words.length - 1]!)) words.pop();
    v = words.join(" ");
    return v.length >= 2 ? clip(v) : null;
}

export type ProfileRef = { kind: "linkedin_provider_id" | "linkedin_slug" | "sales_nav_id"; value: string };

/** What a LinkedIn profile URL identifies: a vanity slug, a provider id used as the slug, or a Sales Navigator id. */
export function parseProfileUrl(raw: unknown): ProfileRef | null {
    if (typeof raw !== "string") return null;
    const v = raw.trim();
    if (!v) return null;
    const sales = v.match(/linkedin\.com\/sales\/(?:lead|people|profile)\/([^/?#,]+)/i);
    if (sales) {
        const id = safeDecode(sales[1]!).trim();
        return id ? { kind: "sales_nav_id", value: id } : null;
    }
    const m = v.match(/linkedin\.com\/(?:in|pub)\/([^/?#]+)/i);
    if (!m) return null;
    const slug = safeDecode(m[1]!).trim();
    if (!slug) return null;
    if (PROVIDER_ID_RE.test(slug)) return { kind: "linkedin_provider_id", value: slug };
    return { kind: "linkedin_slug", value: slug.toLowerCase() };
}

/** Normalise one identifier of a known kind; null when it does not look like that kind of id. */
export function normalisePersonIdentifier(kind: PersonIdKind, raw: unknown): string | null {
    if (typeof raw !== "string") return null;
    const v = raw.trim();
    if (!v) return null;
    switch (kind) {
        case "email":
            return normaliseEmail(v);
        case "phone":
            return normalisePhone(v);
        case "linkedin_provider_id":
            return PROVIDER_ID_RE.test(v) ? v : null;
        case "member_urn": {
            const fsd = v.match(/^urn:li:fsd?_profile:(AC[A-Za-z0-9_-]{15,200})$/i);
            if (fsd) return null; // that is a provider id; callers use identifiersFromRaw to route it
            const m = v.match(/^urn:li:member:(\d{1,20})$/i);
            return m ? `urn:li:member:${m[1]}` : null;
        }
        case "sales_nav_id":
            return /^[A-Za-z0-9_-]{10,200}$/.test(v) ? v : null;
        case "linkedin_slug": {
            const parsed = parseProfileUrl(v.includes("linkedin.com") ? v : `https://www.linkedin.com/in/${v}`);
            return parsed?.kind === "linkedin_slug" ? clip(parsed.value) : null;
        }
        case "facebook_psid":
        case "instagram_id":
        case "x_user_id":
        case "x_handle":
        case "reddit_username":
            return normaliseChannelIdentifier(kind, v);
    }
}

/** Route a member urn or bare ACo id column to the right identifier. */
function fromUrnOrId(raw: unknown): PersonIdentifier | null {
    if (typeof raw !== "string") return null;
    const v = raw.trim();
    if (!v) return null;
    const fsd = v.match(/^urn:li:fsd?_profile:(AC[A-Za-z0-9_-]{15,200})$/i);
    if (fsd) return { kind: "linkedin_provider_id", value_norm: fsd[1]! };
    if (PROVIDER_ID_RE.test(v)) return { kind: "linkedin_provider_id", value_norm: v };
    const urn = normalisePersonIdentifier("member_urn", v);
    return urn ? { kind: "member_urn", value_norm: urn } : null;
}

export type LeadIdentitySource = {
    [key: string]: unknown;
    profile_id?: unknown;
    member_urn?: unknown;
    profile_url?: unknown;
    email?: unknown;
    contact_emails?: unknown;
};

function emailsOf(contactEmails: unknown): string[] {
    if (typeof contactEmails !== "string" || !contactEmails.trim()) return [];
    try {
        const parsed = JSON.parse(contactEmails);
        if (Array.isArray(parsed)) {
            return parsed
                .map((e) => (typeof e === "string" ? e : typeof e?.email === "string" ? e.email : null))
                .filter((e): e is string => typeof e === "string");
        }
    } catch {
        /* a plain comma separated list */
    }
    return contactEmails.split(/[,;\s]+/);
}

/** All identifiers a lead row carries, normalised, de-duplicated and ordered strongest first. */
export function identifiersFromLead(lead: LeadIdentitySource): PersonIdentifier[] {
    const out = new Map<string, PersonIdentifier>();
    const add = (id: PersonIdentifier | null) => {
        if (id) out.set(`${id.kind}|${id.value_norm}`, id);
    };
    // profile_id is a Unipile id, a vanity slug, or (in old rows) a Sales Navigator id
    const pid = typeof lead.profile_id === "string" ? lead.profile_id.trim() : "";
    if (pid) {
        const viaUrn = fromUrnOrId(pid);
        if (viaUrn) add(viaUrn);
        else if (pid.includes("linkedin.com")) {
            const ref = parseProfileUrl(pid);
            if (ref) add({ kind: ref.kind, value_norm: ref.value });
        } else if (/^[A-Za-z0-9%._-]{3,100}$/.test(pid) && !/^\d+$/.test(pid)) {
            const slug = normalisePersonIdentifier("linkedin_slug", pid);
            if (slug) add({ kind: "linkedin_slug", value_norm: slug });
        }
    }
    add(fromUrnOrId(lead.member_urn));
    const ref = parseProfileUrl(lead.profile_url);
    if (ref) add({ kind: ref.kind, value_norm: ref.value });
    for (const e of [lead.email, ...emailsOf(lead.contact_emails)]) {
        const email = normaliseEmail(e);
        if (email) add({ kind: "email", value_norm: email });
    }
    return sortIdentifiers([...out.values()]);
}

export function sortIdentifiers(ids: PersonIdentifier[]): PersonIdentifier[] {
    return [...ids].sort((a, b) => PERSON_KIND_STRENGTH[a.kind] - PERSON_KIND_STRENGTH[b.kind] || a.value_norm.localeCompare(b.value_norm));
}

export type LeadCompanySource = {
    [key: string]: unknown;
    company_id?: unknown;
    current_company?: unknown;
    primary_domain?: unknown;
    primary_domain_source?: unknown;
    company_website?: unknown;
    email?: unknown;
};

export type CompanyKey = {
    identifiers: CompanyIdentifier[];
    /** the display name to store when the company is created */
    name: string | null;
    domain: string | null;
    linkedin_company_id: string | null;
    website: string | null;
    /** true when there is no LinkedIn id and no domain: only the name identifies it */
    name_only: boolean;
};

/**
 * What a lead says about its company. The domain comes from the company website or a business email (primary_domain
 * with source 'company' or 'email'). A website listed on the person's own profile, or a free-mail address, never does.
 */
export function companyKeyFromLead(lead: LeadCompanySource): CompanyKey | null {
    const identifiers: CompanyIdentifier[] = [];
    const rawId = typeof lead.company_id === "string" || typeof lead.company_id === "number" ? String(lead.company_id).trim() : "";
    const linkedin = /^\d{1,20}$/.test(rawId) ? rawId : null;
    if (linkedin) identifiers.push({ kind: "linkedin_company_id", value_norm: linkedin });

    const source = typeof lead.primary_domain_source === "string" ? lead.primary_domain_source : "";
    let domain: string | null = null;
    if (source === "company" || source === "email") domain = companyDomain(lead.primary_domain);
    if (!domain && linkedin) domain = companyDomain(lead.company_website);
    if (domain) identifiers.push({ kind: "domain", value_norm: domain });

    const name = typeof lead.current_company === "string" && lead.current_company.trim() ? lead.current_company.trim().slice(0, 255) : null;
    const nameNorm = normaliseCompanyName(name);
    const nameOnly = identifiers.length === 0;
    if (nameNorm) identifiers.push({ kind: "name_alt", value_norm: nameNorm });
    if (identifiers.length === 0) return null;
    const website = typeof lead.company_website === "string" && lead.company_website.trim() ? lead.company_website.trim().slice(0, 500) : null;
    return { identifiers, name: name ?? domain, domain, linkedin_company_id: linkedin, website: domain ? website : null, name_only: nameOnly };
}
