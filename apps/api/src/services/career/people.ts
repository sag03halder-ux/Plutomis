/**
 * The hiring team and warm paths for one job: who at the company to reach, and why. At most 4 LinkedIn searches (each counted against the account's
 * daily cap), all of them "people at this company" searches with the classic LinkedIn search:
 *
 *   1. people whose profile matches the job's field (keywords = the core words of the job title): the likely hiring manager and future teammates
 *   2. recruiters and talent people (keywords "recruiter OR talent acquisition OR sourcer"; LinkedIn reads OR in keywords, unverified through Unipile:
 *      if it is not honoured the search just returns fewer people)
 *   3. the person's own 1st-degree connections at the company (network_distance [1]): the warmest path
 *   4. alumni of the person's first school at the company (advanced_keywords.school), when a school is known
 *
 * Each person is then classified and ranked here (pure): hiring manager, recruiter, connection, alumni or team, with a plain reason. Nothing is sent.
 */
import type { PersonCard } from "./parse.js";

export const CONTACT_ROLES = ["recruiter", "hiring_manager", "team", "connection", "alumni", "other"] as const;
export type ContactRole = (typeof CONTACT_ROLES)[number];

export interface FoundPerson extends PersonCard {
    role: ContactRole;
    why: string;
    rank: number;
}

const SENIORITY_WORDS = /\b(senior|sr|junior|jr|staff|principal|lead|head|chief|vp|vice president|director|manager|associate|intern|graduate|entry level|mid level|i{1,3}|iv|[1-5])\b\.?/gi;
const NOISE = /\(.*?\)|\[.*?\]|[-–—,/|:].*$/g;

/** The words of a job title that say what the work is: "Senior Product Designer (Remote)" -> "product designer". */
export function coreOfTitle(title: string): string {
    const t = String(title ?? "").replace(NOISE, " ").replace(SENIORITY_WORDS, " ").replace(/\s+/g, " ").trim().toLowerCase().replace(/^(of|for|the|and)\s+/, "");
    return t.split(" ").filter((w) => w.length > 1).slice(0, 3).join(" ");
}

/** The words that identify the field ("product designer" -> ["product", "design"]), stems kept short so "designer" also finds "design". */
function fieldWords(core: string): string[] {
    return core.split(" ").map((w) => w.replace(/(er|ers|ing|ist|ists|or|ors)$/, "")).filter((w) => w.length >= 3);
}

const RECRUITER = /\b(recruit\w*|talent|sourc\w*|people partner|hr business partner|hiring)\b/i;
const LEADER = /\b(head|director|manager|lead|vp|vice president|chief|cto|cpo|cmo|cfo|coo|founder|owner)\b/i;

export interface FindInput {
    jobTitle: string;
    /** the person's schools, from their LinkedIn profile */
    schools: string[];
}

export function searchesFor(companyId: string, input: FindInput): { key: "field" | "recruiters" | "connections" | "alumni"; body: Record<string, unknown>; limit: number }[] {
    const base = { api: "classic", category: "people", company: [companyId] };
    const core = coreOfTitle(input.jobTitle);
    const out: { key: "field" | "recruiters" | "connections" | "alumni"; body: Record<string, unknown>; limit: number }[] = [];
    if (core) out.push({ key: "field", body: { ...base, keywords: core }, limit: 20 });
    out.push({ key: "recruiters", body: { ...base, keywords: 'recruiter OR "talent acquisition" OR sourcer' }, limit: 10 });
    out.push({ key: "connections", body: { ...base, network_distance: [1] }, limit: 10 });
    const school = input.schools.map((s) => s.trim()).find(Boolean);
    if (school) out.push({ key: "alumni", body: { ...base, advanced_keywords: { school: school.slice(0, 120) } }, limit: 10 });
    return out;
}

/** Classifies and ranks everyone the searches found. One entry per person; a person found twice keeps the strongest role and both reasons. */
export function rankPeople(found: { key: "field" | "recruiters" | "connections" | "alumni"; people: PersonCard[] }[], input: FindInput & { company: string; school?: string | null }): FoundPerson[] {
    const words = fieldWords(coreOfTitle(input.jobTitle));
    const inField = (h: string) => words.some((w) => h.toLowerCase().includes(w));
    const byId = new Map<string, FoundPerson>();
    const school = input.schools.map((s) => s.trim()).find(Boolean) ?? null;
    for (const { key, people } of found) {
        for (const p of people) {
            const h = `${p.headline ?? ""}`;
            let role: ContactRole = "other";
            let why = "";
            let rank = 5;
            if (RECRUITER.test(h)) {
                role = "recruiter";
                why = `Recruits at ${input.company}`;
                rank = 40;
            } else if (LEADER.test(h) && inField(h)) {
                role = "hiring_manager";
                why = `Leads the ${coreOfTitle(input.jobTitle) || "team"} work at ${input.company}: likely the hiring manager or close to them`;
                rank = 50;
            } else if (inField(h)) {
                role = "team";
                why = `Works in the same field at ${input.company}`;
                rank = 20;
            }
            if (key === "connections" || p.network_distance === 1) {
                if (role === "other") role = "connection";
                why = why ? `${why}. You are already connected` : `You are already connected, and they work at ${input.company}`;
                rank += 30;
            } else if (key === "alumni") {
                if (role === "other") role = "alumni";
                why = why ? `${why}. Went to ${school ?? "your school"} like you` : `Went to ${school ?? "your school"} like you, and works at ${input.company}`;
                rank += 20;
            } else if (p.network_distance === 2) {
                why = why ? `${why}. You share a connection` : `You share a connection, and they work at ${input.company}`;
                rank += 10;
            }
            if (role === "other" && key !== "field") continue;
            if (role === "other") {
                role = "team";
                why = why || `Works at ${input.company}`;
            }
            const prev = byId.get(p.provider_id);
            if (!prev) byId.set(p.provider_id, { ...p, role, why: why.slice(0, 300), rank });
            else {
                const better = rank > prev.rank;
                const reasons = [...new Set([...(prev.why.split(". ")), ...why.split(". ")])].join(". ");
                byId.set(p.provider_id, { ...(better ? { ...p, role } : prev), why: reasons.slice(0, 300), rank: Math.max(rank, prev.rank) + 5, network_distance: prev.network_distance ?? p.network_distance });
            }
        }
    }
    return [...byId.values()].sort((a, b) => b.rank - a.rank || a.name.localeCompare(b.name)).slice(0, 15);
}
