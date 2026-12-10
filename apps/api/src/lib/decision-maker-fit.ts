/**
 * Does a person found at a company fit as the decision maker for the job the company is hiring for? The title check in lib/icp.ts only
 * asks "is this a director, VP or owner". That let a Director of Engineering through at a company hiring a sales director. This adds
 * the question "of what": a director or VP is only kept when their function matches the job's, or when either is not clear.
 * Owners, founders and chief officers always fit, and so does anyone when the user chose the titles themselves. Pure.
 */
import { decisionMakerRank, isDecisionMaker, type Icp } from "./icp.js";

export type JobFunction = "sales" | "marketing" | "engineering" | "product" | "design" | "hr" | "finance" | "operations" | "customer" | "legal";

const FUNCTION_WORDS: Array<[JobFunction, RegExp]> = [
    ["sales", /\b(sales|business development|revenue|commercial|partnerships?|territory|account (executive|manager|director|rep\w*)|bdr|sdr|cro)\b/i],
    ["marketing", /\b(marketing|brand|demand gen\w*|communications|content|growth|cmo)\b/i],
    ["engineering", /\b(engineering|engineers?|software|technology|technical|information technology|it|cto|devops|data|infrastructure|developer|platform|r&d)\b/i],
    ["product", /\b(product|cpo)\b/i],
    ["design", /\b(design|ux|ui|creative)\b/i],
    ["hr", /\b(human resources|hr|people|talent|recruit\w*|culture)\b/i],
    ["finance", /\b(finance|financial|accounting|controller|treasury|cfo)\b/i],
    ["operations", /\b(operations|supply chain|logistics|procurement|manufacturing|production|facilities|coo)\b/i],
    ["customer", /\b(customer (success|support|service|experience)|client (success|services?)|support|onboarding|service delivery)\b/i],
    ["legal", /\b(legal|compliance|counsel)\b/i],
];

/** The functions a piece of title text names. Empty when it names none (a plain "Director" or "Managing Director"). */
export function functionsOf(text: string | null | undefined): Set<JobFunction> {
    const found = new Set<JobFunction>();
    if (!text) return found;
    for (const [fn, re] of FUNCTION_WORDS) if (re.test(text)) found.add(fn);
    return found;
}

/** The part of a headline that holds the title: the first `|`, `•` or `·` section that carries a decision-maker word, cut before "at" or "@". */
export function titleSegment(headline: string, icp: Icp): string {
    const sections = headline.split(/\s*[|•·●]\s*/).map((s) => s.trim()).filter(Boolean);
    const section = sections.find((s) => isDecisionMaker(s, icp)) ?? sections[0] ?? headline;
    return section.split(/\s+(?:at|@)\s+/i)[0];
}

const JOB_SEEKER = /\b(aspiring|graduate|recent grad\w*|student|job seeker|open to work|(seeking|looking for) (a |an |new )?(job|role|position|employment|opportunit\w*|work))\b/i;

/** A headline that says the person is looking for work, not someone who buys. */
export function looksLikeJobSeeker(headline: string | null | undefined): boolean {
    return !!headline && JOB_SEEKER.test(headline);
}

/** LinkedIn shows "LinkedIn Member" for people who hide their profile: there is nobody to write to. */
export function isHiddenMember(name: string | null | undefined): boolean {
    return /^linkedin member$/i.test((name ?? "").trim());
}

const COMPANY_STOP = new Set(["the", "of", "and", "inc", "llc", "ltd", "co", "corp", "corporation", "company", "group", "limited", "plc", "gmbh", "llp", "lp", "com"]);

/** The meaningful words of a company name or domain, lowercased: "Safe-Strap Company, LLC" -> safe, strap. */
function nameWords(text: string | null | undefined): string[] {
    return (String(text ?? "").toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => w.length > 1 && !COMPANY_STOP.has(w));
}

/** The employer a headline names in its title section: after "at" or "@", or after "Founder/Owner/CEO of". Must look like a name (capitalised, short). */
function namedEmployer(headline: string, icp: Icp): string | null {
    const section = titleSegment(headline, icp);
    // titleSegment cuts at "at" and "@", so look at the whole section the title came from
    const sections = headline.split(/\s*[|•·●]\s*/).map((x) => x.trim()).filter(Boolean);
    const whole = sections.find((x) => x.startsWith(section)) ?? section;
    const m = whole.match(/\s(?:at|@)\s+([A-Z0-9][^,.;(]{1,60})/) ?? whole.match(/\b(?:founder|co-?founder|owner|ceo)\s+of\s+([A-Z0-9][^,.;(]{1,60})/i);
    if (!m) return null;
    const phrase = m[1].trim();
    return /^[A-Z0-9]/.test(phrase) && phrase.split(/\s+/).length <= 6 ? phrase : null;
}

/** True when the headline names an employer that shares no word with the company the person was found through. */
export function namesOtherCompany(headline: string | null | undefined, icp: Icp, company: { name?: string | null; domain?: string | null } | null | undefined): boolean {
    if (!headline || !company) return false;
    const employer = namedEmployer(headline, icp);
    if (!employer) return false;
    const theirs = nameWords(employer);
    const ours = [...nameWords(company.name), ...nameWords((company.domain ?? "").split(".")[0])];
    if (theirs.length === 0 || ours.length === 0) return false;
    // a shared word, or one word that starts the other (Graphite / GraphiteConnect), counts as the same company
    return !theirs.some((t) => ours.some((o) => t === o || (Math.min(t.length, o.length) >= 4 && (t.startsWith(o) || o.startsWith(t)))));
}

export type FitVerdict = { rank: number; reason: null } | { rank: 0; reason: "not_decision_maker" | "hidden_profile" | "job_seeker" | "wrong_function" | "other_company" };

/**
 * How well a person fits, as a rank (higher is better, 0 means not a fit) and why when it is 0. With default titles a director or VP
 * whose function differs from the job's is dropped; one whose function matches is placed above generic ones of the same level.
 */
export function decisionMakerFit(person: { name?: string | null; headline?: string | null }, icp: Icp, jobTitle: string | null, company?: { name?: string | null; domain?: string | null } | null): FitVerdict {
    if (isHiddenMember(person.name)) return { rank: 0, reason: "hidden_profile" };
    const headline = person.headline ?? "";
    if (looksLikeJobSeeker(headline)) return { rank: 0, reason: "job_seeker" };
    const base = decisionMakerRank(headline, icp);
    if (base === 0) return { rank: 0, reason: "not_decision_maker" };
    // right title, wrong company: the headline says they work somewhere else (a founder of a side business found through the company's page)
    if (namesOtherCompany(headline, icp, company)) return { rank: 0, reason: "other_company" };
    // titles the user chose are taken as asked, and owners and chief officers decide whatever the job is
    if (icp.decision_maker_titles || base >= 4) return { rank: base, reason: null };

    const jobFunctions = functionsOf(jobTitle);
    const personFunctions = functionsOf(titleSegment(headline, icp));
    if (jobFunctions.size === 0 || personFunctions.size === 0) return { rank: base, reason: null };
    const matches = [...personFunctions].some((f) => jobFunctions.has(f));
    return matches ? { rank: base + 0.5, reason: null } : { rank: 0, reason: "wrong_function" };
}
