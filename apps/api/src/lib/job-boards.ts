/**
 * Public company job boards that need no key: Greenhouse, Lever and Ashby publish each company's open jobs as JSON. Only the titles are
 * read. Pure parts: the URLs, the title extraction, and the guesses of a company's board name from its name or website.
 */

export type Board = "greenhouse" | "lever" | "ashby";
export const BOARDS: readonly Board[] = ["greenhouse", "lever", "ashby"];

export const boardUrl: Record<Board, (slug: string) => string> = {
    greenhouse: (s) => `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(s)}/jobs`,
    lever: (s) => `https://api.lever.co/v0/postings/${encodeURIComponent(s)}?mode=json`,
    ashby: (s) => `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(s)}?includeCompensation=false`,
};

/** The posted titles in a board's response, or null when the response is not the shape that board answers with. */
export function parseBoardTitles(board: Board, body: unknown): string[] | null {
    const list = board === "lever" ? body : (body as any)?.jobs;
    if (!Array.isArray(list)) return null;
    const key = board === "lever" ? "text" : "title";
    return list.map((j: any) => j?.[key]).filter((t: unknown): t is string => typeof t === "string" && t.trim().length > 0);
}

const LEGAL_WORDS = new Set(["inc", "llc", "ltd", "limited", "gmbh", "corp", "corporation", "co", "company", "plc", "sa", "ag", "bv", "the", "group", "holdings", "technologies", "technology", "labs", "software"]);

/** Board names a company may use: its name joined or hyphenated without legal words, and the first label of its website. Lowercase, a-z, 0-9 and hyphens only. */
export function slugCandidates(name: string | null | undefined, domain: string | null | undefined): string[] {
    const out = new Set<string>();
    const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9-]/g, "");
    const words = String(name ?? "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/&/g, " and ").split(/[^a-z0-9]+/).filter((w) => w && !LEGAL_WORDS.has(w));
    if (words.length > 0 && words.length <= 4) {
        out.add(clean(words.join("")));
        if (words.length > 1) out.add(clean(words.join("-")));
    }
    const label = String(domain ?? "").toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[/.]/)[0];
    if (label) out.add(clean(label));
    return [...out].filter((s) => s.length >= 3 && s.length <= 40);
}
