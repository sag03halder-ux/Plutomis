/**
 * How the Sales Navigator people search wants its filters, taken from Unipile's own validation schema for
 * `POST /api/v1/linkedin/search` with `api: "sales_navigator"` and `category: "people"`:
 *
 *  - `network_distance`  plain array of the numbers 1, 2, 3 (or "GROUP"). The app's checkboxes are "1st", "2nd", "3rd".
 *  - `profile_language`  plain array of two-letter ISO 639-1 codes.
 *  - `groups`            plain array of numeric id strings. There is NO exclude form.
 *  - `connections_of`    plain array of id strings. There is NO exclude form.
 *  - `company_type`      array of: public_company, privately_held, non_profit, educational_institution, partnership,
 *                        self_employed, self_owned, government_agency.
 *  - location, industry, school, company, company_location, past_company, function, role, past_role, seniority:
 *                        `{ include: [...], exclude: [...] }`.
 *
 * Wrapping the plain-array filters as `{ include: [...] }` made Unipile reject the whole search with a 400.
 */

type FilterItem = string | number | { id?: unknown } | null | undefined;

const idOf = (item: FilterItem): string | null => {
    if (typeof item === "string") return item.trim() || null;
    if (typeof item === "number") return String(item);
    if (item && typeof item === "object" && item.id !== undefined && item.id !== null && item.id !== "undefined") return String(item.id);
    return null;
};

const asList = (value: unknown): FilterItem[] => {
    if (Array.isArray(value)) return value as FilterItem[];
    if (value && typeof value === "object" && Array.isArray((value as { include?: unknown }).include)) return (value as { include: FilterItem[] }).include;
    return [];
};

/** "1st" | "2nd" | "3rd" | "3rd+" | "1" | 1 -> 1 | 2 | 3. Anything else is dropped. Duplicates are removed, order kept. */
export function toNetworkDistance(value: unknown): number[] {
    const out: number[] = [];
    for (const raw of asList(value)) {
        const n = typeof raw === "number" ? raw : parseInt(String(raw ?? "").trim(), 10);
        if ((n === 1 || n === 2 || n === 3) && !out.includes(n)) out.push(n);
    }
    return out;
}

/** Two-letter language codes, lower case, without duplicates. Accepts a plain array or `{ include: [...] }`. */
export function toLanguageCodes(value: unknown): string[] {
    const out: string[] = [];
    for (const raw of asList(value)) {
        const code = idOf(raw)?.toLowerCase();
        if (code && /^[a-z]{2}$/.test(code) && !out.includes(code)) out.push(code);
    }
    return out;
}

/** The ids of a filter that Unipile takes as a plain array (groups, connections_of). `{ include }` is unwrapped. */
export function toPlainIdList(value: unknown): string[] {
    const out: string[] = [];
    for (const raw of asList(value)) {
        const id = idOf(raw);
        if (id && !out.includes(id)) out.push(id);
    }
    return out;
}

/** Filters Sales Navigator cannot exclude on. */
export const NO_EXCLUDE_FILTERS = ["groups", "connections_of"] as const;

const FILTER_NAMES: Record<string, string> = { groups: "Groups", connections_of: "Connections of" };

/** The names of any filters the person asked to EXCLUDE although LinkedIn cannot do that. Empty when all is fine. */
export function unsupportedExcludes(params: Record<string, unknown> | null | undefined): string[] {
    const bad: string[] = [];
    for (const key of NO_EXCLUDE_FILTERS) {
        const v = params?.[key] as { exclude?: unknown } | undefined;
        if (v && typeof v === "object" && !Array.isArray(v) && Array.isArray(v.exclude) && v.exclude.length > 0) bad.push(FILTER_NAMES[key]);
    }
    return bad;
}

export const unsupportedExcludeMessage = (names: string[]): string =>
    `LinkedIn Sales Navigator cannot exclude by ${names.join(" or ")}. Remove the excluded entries, or include the ones you want instead.`;

const COMPANY_TYPES: Record<string, string> = {
    "Public Company": "public_company",
    "Privately Held": "privately_held",
    "Self-Employed": "self_employed",
    "Self-Owned": "self_owned",
    "Government Agency": "government_agency",
    Nonprofit: "non_profit",
    "Non-Profit": "non_profit",
    "Educational Institution": "educational_institution",
    Partnership: "partnership",
};

/** A company type as the person sees it ("Nonprofit") or as Unipile writes it ("non_profit") -> Unipile's value. */
export function toCompanyType(type: unknown): string {
    const s = String(type ?? "").trim();
    if (COMPANY_TYPES[s]) return COMPANY_TYPES[s];
    const snake = s.toLowerCase().replace(/[\s-]+/g, "_");
    return snake === "nonprofit" ? "non_profit" : snake;
}
