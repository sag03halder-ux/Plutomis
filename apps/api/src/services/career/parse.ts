/**
 * Reads what Unipile returns for LinkedIn jobs, people, companies and the person's own profile into the small shapes Career keeps. Pure and defensive:
 * a field LinkedIn did not send is null, never a crash (an empty work history once broke the LinkedIn connect flow, PR 207).
 *
 * Job search items: id, title, url, location, posted_at, company { id, name } (the shape the daily leads feature reads in production).
 * Job detail: description, applicants_counter, published_at (same). Anything else (salary, workplace type) is read only when present.
 */
import { parsePostedAt } from "../../lib/buying-signals.js";

const str = (v: unknown, max: number): string | null => {
    if (typeof v === "number" && Number.isFinite(v)) return String(v).slice(0, max);
    if (typeof v !== "string") return null;
    const t = v.replace(/\s+/g, " ").trim();
    return t ? t.slice(0, max) : null;
};
const longText = (v: unknown, max: number): string | null => {
    if (typeof v !== "string") return null;
    const t = v.replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    return t ? t.slice(0, max) : null;
};
const digits = (v: unknown): string | null => {
    const s = typeof v === "number" ? String(Math.trunc(v)) : typeof v === "string" ? v.trim() : "";
    const m = s.match(/(\d{1,20})$/);
    return m ? m[1] : null;
};

export interface JobCard {
    linkedin_job_id: string;
    title: string;
    company_name: string | null;
    company_linkedin_id: string | null;
    location: string | null;
    url: string;
    posted_at: string | null;
}

export const jobUrl = (id: string) => `https://www.linkedin.com/jobs/view/${encodeURIComponent(id)}/`;

/** One item of a jobs search, or null when it has no id (it could not be opened or tracked). */
export function parseJobItem(item: any): JobCard | null {
    const id = digits(item?.id ?? item?.job_id ?? item?.provider_id);
    if (!id) return null;
    const company = item?.company;
    const companyName = typeof company === "string" ? str(company, 255) : str(company?.name, 255);
    const companyId = typeof company === "object" && company ? digits(company.id ?? company.provider_id) : null;
    const posted = parsePostedAt(item?.posted_at ?? item?.published_at ?? item?.listed_at);
    const url = typeof item?.url === "string" && /^https:\/\/([a-z0-9-]+\.)*linkedin\.com\//i.test(item.url) ? item.url.slice(0, 1000) : jobUrl(id);
    return {
        linkedin_job_id: id,
        title: str(item?.title, 300) ?? "Untitled job",
        company_name: companyName,
        company_linkedin_id: companyId,
        location: str(item?.location, 255),
        url,
        posted_at: posted ? posted.toISOString() : null,
    };
}

export interface JobDetail {
    description: string | null;
    applicants: number | null;
    posted_at: string | null;
    /** only when LinkedIn sent them */
    salary: string | null;
    workplace: string | null;
    employment_type: string | null;
}

export function parseJobDetail(job: any): JobDetail {
    const posted = parsePostedAt(job?.published_at ?? job?.posted_at);
    const salaryRaw = job?.salary ?? job?.compensation;
    const salary = typeof salaryRaw === "string" ? str(salaryRaw, 120) : salaryRaw && typeof salaryRaw === "object" ? str(salaryRaw.text ?? salaryRaw.label ?? null, 120) : null;
    return {
        description: longText(job?.description, 20000),
        applicants: typeof job?.applicants_counter === "number" && Number.isFinite(job.applicants_counter) ? Math.max(0, Math.round(job.applicants_counter)) : null,
        posted_at: posted ? posted.toISOString() : null,
        salary,
        workplace: str(job?.workplace_type ?? job?.workplace, 40),
        employment_type: str(job?.employment_type ?? job?.job_type, 40),
    };
}

export interface PersonCard {
    provider_id: string;
    name: string;
    headline: string | null;
    location: string | null;
    profile_url: string | null;
    network_distance: 1 | 2 | 3 | null;
    shared_connections: number | null;
}

/** LinkedIn writes the degree in several ways: 1, "DISTANCE_1", "FIRST_DEGREE", "1st". */
export function parseDistance(v: unknown): 1 | 2 | 3 | null {
    const s = String(v ?? "").toUpperCase();
    if (/(^|_)1$|FIRST|^1ST$|SELF/.test(s)) return /SELF/.test(s) ? null : 1;
    if (/(^|_)2$|SECOND|^2ND$/.test(s)) return 2;
    if (/(^|_)3$|THIRD|^3RD|OUT_OF_NETWORK/.test(s)) return 3;
    return null;
}

export function parsePerson(item: any): PersonCard | null {
    const id = str(item?.id ?? item?.provider_id ?? item?.member_urn, 128);
    const name = str(item?.name ?? [item?.first_name, item?.last_name].filter(Boolean).join(" "), 255);
    if (!id || !name) return null;
    const url = typeof item?.profile_url === "string" && /^https:\/\/([a-z0-9-]+\.)*linkedin\.com\//i.test(item.profile_url)
        ? item.profile_url.slice(0, 1000)
        : typeof item?.public_identifier === "string" && item.public_identifier
          ? `https://www.linkedin.com/in/${encodeURIComponent(item.public_identifier)}/`
          : null;
    return {
        provider_id: id,
        name,
        headline: str(item?.headline, 500),
        location: str(item?.location, 255),
        profile_url: url,
        network_distance: parseDistance(item?.network_distance),
        shared_connections: typeof item?.shared_connections_count === "number" ? item.shared_connections_count : null,
    };
}

export interface OwnProfile {
    name: string | null;
    headline: string | null;
    about: string | null;
    location: string | null;
    open_to_work: boolean | null;
    experience: { title: string; company: string | null; current: boolean; description: string | null; start: string | null; end: string | null }[];
    education: { school: string; degree: string | null; field: string | null }[];
    skills: string[];
    certifications: string[];
    languages: string[];
}

const dateText = (v: unknown): string | null => (typeof v === "string" ? str(v, 20) : v && typeof v === "object" ? str([(v as any).month, (v as any).year].filter(Boolean).join("/"), 20) : null);

/** The person's own LinkedIn profile (GET /api/v1/users/{id}?linkedin_sections=*), cut to what the optimizer and the AI may use. */
export function parseOwnProfile(p: any): OwnProfile {
    const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);
    return {
        name: str(p?.name ?? [p?.first_name, p?.last_name].filter(Boolean).join(" "), 255),
        headline: str(p?.headline, 500),
        about: longText(p?.summary ?? p?.about, 4000),
        location: str(p?.location, 255),
        open_to_work: typeof p?.is_open_to_work === "boolean" ? p.is_open_to_work : null,
        experience: list(p?.work_experience ?? p?.experience)
            .map((e: any) => ({ title: str(e?.position ?? e?.title, 200) ?? "", company: str(e?.company, 200), current: e?.current === true || !e?.end, description: longText(e?.description, 1500), start: dateText(e?.start), end: dateText(e?.end) }))
            .filter((e) => e.title)
            .slice(0, 15),
        education: list(p?.education)
            .map((e: any) => ({ school: str(e?.school, 200) ?? "", degree: str(e?.degree, 200), field: str(e?.field_of_study, 200) }))
            .filter((e) => e.school)
            .slice(0, 8),
        skills: [...new Set(list(p?.skills).map((s: any) => str(typeof s === "string" ? s : s?.name, 80)).filter(Boolean) as string[])].slice(0, 60),
        certifications: list(p?.certifications).map((c: any) => str(c?.name, 160)).filter(Boolean).slice(0, 20) as string[],
        languages: list(p?.languages).map((l: any) => str(typeof l === "string" ? l : l?.name, 60)).filter(Boolean).slice(0, 10) as string[],
    };
}

/** The plain text of the own profile, for the keyword check and the AI. */
export function profileAsText(p: OwnProfile | null): string {
    if (!p) return "";
    return [
        p.headline, p.about,
        ...p.experience.map((e) => [e.title, e.company, e.description].filter(Boolean).join(". ")),
        ...p.education.map((e) => [e.degree, e.field, e.school].filter(Boolean).join(", ")),
        p.skills.length ? `Skills: ${p.skills.join(", ")}` : null,
        p.certifications.length ? `Certifications: ${p.certifications.join(", ")}` : null,
    ]
        .filter(Boolean)
        .join("\n");
}

export interface CompanyFacts { about: string | null; size: number | null; industry: string | null; name: string | null }

export function parseCompany(c: any): CompanyFacts {
    const count = typeof c?.employee_count === "number" && Number.isFinite(c.employee_count) && c.employee_count > 0 ? Math.round(c.employee_count) : null;
    const industry = Array.isArray(c?.industry) ? c.industry[0] : c?.industry;
    return { about: longText(c?.description ?? c?.about ?? c?.tagline, 3000), size: count, industry: str(industry, 160), name: str(c?.name, 255) };
}

/** Location and company lookups (GET /api/v1/linkedin/search/parameters): { id, title } items. */
export function parseParameterItems(res: any): { id: string; label: string }[] {
    const items = Array.isArray(res?.items) ? res.items : [];
    const out: { id: string; label: string }[] = [];
    for (const it of items) {
        const id = digits(it?.id);
        const label = str(it?.title ?? it?.name, 120);
        if (id && label && !out.some((o) => o.id === id)) out.push({ id, label });
    }
    return out.slice(0, 20);
}
