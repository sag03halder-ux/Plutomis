/**
 * One compact shape for a candidate, whatever it came from: a classic, Sales Navigator or Recruiter search result, a full LinkedIn profile, or a job
 * applicant. Pure (no database, no network). Every text is bounded and cleaned; nothing here trusts the field names to exist (the shapes of Recruiter
 * search results and of applicants are not confirmed, see research.md), so each value is read from the names Unipile is known or likely to use.
 */

export interface Position {
    title: string;
    company: string;
    /** months since year 0 (year * 12 + month - 1), or null when unknown */
    start: number | null;
    end: number | null;
    current: boolean;
    description: string;
}

export interface CandidateProfile {
    profile_id: string;
    public_id: string | null;
    name: string;
    headline: string;
    location: string;
    current_title: string;
    current_company: string;
    profile_url: string | null;
    picture_url: string | null;
    summary: string;
    skills: string[];
    positions: Position[];
    education: string[];
    open_to_work: boolean;
    /** years of experience reported by the source (Recruiter results may carry it); otherwise computed from positions */
    years_reported: number | null;
}

const MAX = { name: 200, line: 500, title: 200, summary: 2000, skill: 60, skills: 60, positions: 15, desc: 400, edu: 8 };

export const cleanText = (v: unknown, max: number): string =>
    String(v ?? "")
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, max);

const str = (...vals: unknown[]): string => {
    for (const v of vals) if (typeof v === "string" && v.trim()) return v.trim();
    return "";
};

/** A date in any of the shapes seen: "2019-03", "2019-03-01T..", "3/2019", "Mar 2019", "2019", { year, month }. Months since year 0, or null. */
export function monthIndex(v: unknown): number | null {
    if (v === null || v === undefined || v === "") return null;
    if (typeof v === "object") {
        const o = v as { year?: unknown; month?: unknown };
        const y = Number(o.year);
        if (!Number.isFinite(y) || y < 1900 || y > 2200) return null;
        const m = Number(o.month);
        return y * 12 + (Number.isFinite(m) && m >= 1 && m <= 12 ? m - 1 : 0);
    }
    const s = String(v).trim();
    let m = s.match(/^(\d{4})-(\d{1,2})/);
    if (m) return Number(m[1]) * 12 + Math.min(Math.max(Number(m[2]), 1), 12) - 1;
    m = s.match(/^(\d{1,2})\/(\d{4})$/);
    if (m) return Number(m[2]) * 12 + Math.min(Math.max(Number(m[1]), 1), 12) - 1;
    const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    m = s.toLowerCase().match(/^([a-z]{3})[a-z]*\.?\s+(\d{4})$/);
    if (m && months.includes(m[1])) return Number(m[2]) * 12 + months.indexOf(m[1]);
    m = s.match(/^(\d{4})$/);
    if (m) return Number(m[1]) * 12;
    return null;
}

function skillsOf(raw: any): string[] {
    const list = Array.isArray(raw?.skills) ? raw.skills : Array.isArray(raw?.top_skills) ? raw.top_skills : [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const s of list) {
        const name = cleanText(typeof s === "string" ? s : s?.name ?? s?.title ?? s?.skill, MAX.skill);
        if (!name || seen.has(name.toLowerCase())) continue;
        seen.add(name.toLowerCase());
        out.push(name);
        if (out.length >= MAX.skills) break;
    }
    return out;
}

function positionsOf(raw: any): Position[] {
    const list = Array.isArray(raw?.work_experience)
        ? raw.work_experience
        : Array.isArray(raw?.experience)
          ? raw.experience
          : Array.isArray(raw?.positions)
            ? raw.positions
            : Array.isArray(raw?.current_positions)
              ? raw.current_positions
              : [];
    const out: Position[] = [];
    for (const p of list.slice(0, MAX.positions)) {
        if (!p || typeof p !== "object") continue;
        const title = cleanText(p.position ?? p.title ?? p.role, MAX.title);
        const company = cleanText(typeof p.company === "object" ? p.company?.name : p.company ?? p.company_name, MAX.title);
        if (!title && !company) continue;
        const start = monthIndex(p.start ?? p.start_date ?? p.started_on ?? p.date_range?.start);
        const end = monthIndex(p.end ?? p.end_date ?? p.ended_on ?? p.date_range?.end);
        const current = p.current === true || p.is_current === true || (start !== null && (p.end === null || p.end === undefined) && (p.end_date === null || p.end_date === undefined));
        out.push({ title, company, start, end: current ? null : end, current, description: cleanText(p.description, MAX.desc) });
    }
    return out;
}

function educationOf(raw: any): string[] {
    const list = Array.isArray(raw?.education) ? raw.education : Array.isArray(raw?.educations) ? raw.educations : [];
    const out: string[] = [];
    for (const e of list.slice(0, MAX.edu)) {
        const text = typeof e === "string" ? e : [e?.degree, e?.field_of_study ?? e?.field, e?.school ?? e?.school_name].filter(Boolean).join(", ");
        const t = cleanText(text, 200);
        if (t) out.push(t);
    }
    return out;
}

/** The LinkedIn id used to dedupe a person inside a job: the provider id when there is one, else the public identifier. Lower case. */
export function profileKey(p: { profile_id?: string | null; public_id?: string | null }): string {
    return String(p.profile_id || p.public_id || "").trim().toLowerCase().slice(0, 128);
}

/** The public identifier inside a LinkedIn profile URL (linkedin.com/in/<id>), or null. */
export function publicIdFromUrl(url: unknown): string | null {
    const m = String(url ?? "").match(/linkedin\.com\/in\/([^/?#\s]+)/i);
    return m ? decodeURIComponent(m[1]).slice(0, 128) : null;
}

/**
 * Normalises a search result, a profile or an applicant. Returns null when the item has no LinkedIn id at all (it cannot be saved or deduped).
 * `applicant` items may nest the person under `applicant`, `profile` or `candidate`; those are unwrapped first.
 */
export function toCandidateProfile(item: any): CandidateProfile | null {
    if (!item || typeof item !== "object") return null;
    const raw = item.applicant && typeof item.applicant === "object" ? { ...item.applicant, ...item } : item.profile && typeof item.profile === "object" ? { ...item.profile, ...item } : item.candidate && typeof item.candidate === "object" ? { ...item.candidate, ...item } : item;
    const profileUrl = str(raw.public_profile_url, raw.profile_url, raw.linkedin_url, raw.url) || null;
    const publicId = str(raw.public_identifier, raw.public_id) || publicIdFromUrl(profileUrl);
    const profileId = str(raw.provider_id, raw.member_id, raw.profile_id, raw.member_urn, raw.id === raw.applicant_id ? "" : raw.id);
    if (!profileId && !publicId) return null;
    const first = str(raw.first_name, raw.firstName);
    const last = str(raw.last_name, raw.lastName);
    const name = cleanText(str(raw.name, raw.full_name, [first, last].filter(Boolean).join(" ")) || "LinkedIn member", MAX.name);
    const positions = positionsOf(raw);
    const current = positions.find((p) => p.current) ?? positions[0];
    const currentCompany = cleanText(
        typeof raw.current_company === "object" ? raw.current_company?.name : str(raw.current_company, raw.company_name, raw.company) || current?.company,
        MAX.title,
    );
    const currentTitle = cleanText(str(raw.current_title, raw.current_position, raw.occupation) || current?.title, MAX.title);
    const yrs = Number(raw.years_of_experience ?? raw.total_experience_years ?? raw.experience_years);
    return {
        profile_id: (profileId || publicId || "").slice(0, 128),
        public_id: publicId ? publicId.slice(0, 128) : null,
        name,
        headline: cleanText(str(raw.headline, raw.occupation, raw.title), MAX.line),
        location: cleanText(typeof raw.location === "object" ? raw.location?.name ?? raw.location?.title : raw.location ?? raw.geo_location, MAX.title),
        current_title: currentTitle,
        current_company: currentCompany,
        profile_url: profileUrl ? profileUrl.slice(0, 500) : publicId ? `https://www.linkedin.com/in/${encodeURIComponent(publicId)}` : null,
        picture_url: str(raw.profile_picture_url, raw.profile_picture_url_large, raw.picture_url) ? str(raw.profile_picture_url, raw.profile_picture_url_large, raw.picture_url).slice(0, 1000) : null,
        summary: cleanText(str(raw.summary, raw.about), MAX.summary),
        skills: skillsOf(raw),
        positions,
        education: educationOf(raw),
        open_to_work: raw.is_open_to_work === true || raw.open_to_work === true || (Array.isArray(raw.spotlights) && raw.spotlights.includes("OPEN_TO_WORK")),
        years_reported: Number.isFinite(yrs) && yrs >= 0 && yrs < 70 ? yrs : null,
    };
}

/** Merges a richer profile (a full profile fetch) into what a job already has; the richer value wins when it is not empty. */
export function mergeProfiles(base: CandidateProfile, richer: CandidateProfile | null): CandidateProfile {
    if (!richer) return base;
    const pick = <T>(a: T, b: T) => (Array.isArray(b) ? ((b as unknown[]).length ? b : a) : b ? b : a);
    const out = { ...base };
    for (const k of Object.keys(base) as (keyof CandidateProfile)[]) {
        if (k === "profile_id") continue;
        (out as any)[k] = pick(base[k] as any, richer[k] as any);
    }
    out.open_to_work = base.open_to_work || richer.open_to_work;
    return out;
}
