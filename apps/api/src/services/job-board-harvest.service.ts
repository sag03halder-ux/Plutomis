import { execute, query } from "@plutomis/db";
import { BOARDS, boardUrl, parseBoardTitles, slugCandidates, type Board } from "../lib/job-boards.js";
import { KNOWN_BOARDS } from "../data/job-board-slugs.js";
import { autoApproveMinCompanies, promoteSightings, recordSightings } from "./job-title-sightings.service.js";

/** A board that does not exist is not asked again for this long; one that does is read again after a week. */
const MISSING_RETRY_MS = 30 * 24 * 60 * 60 * 1000;
const FOUND_REFRESH_MS = 7 * 24 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 20000;
const USER_AGENT = "plutomis-job-titles/1.0 (reads public job board titles only)";

export class BoardRateLimited extends Error {
    constructor() { super("job board answered 429"); }
}

export interface BoardResult {
    status: "found" | "missing" | "error";
    titles: string[];
}

/** One board request. A 429 throws BoardRateLimited so the run stops; 404 is "no such board"; anything else unexpected is an error. */
export async function fetchBoard(board: Board, slug: string, fetchImpl: typeof fetch = fetch): Promise<BoardResult> {
    try {
        const res = await fetchImpl(boardUrl[board](slug), { headers: { "user-agent": USER_AGENT, accept: "application/json" }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
        if (res.status === 429) throw new BoardRateLimited();
        if (res.status === 404) return { status: "missing", titles: [] };
        if (!res.ok) return { status: "error", titles: [] };
        const titles = parseBoardTitles(board, await res.json());
        return titles === null ? { status: "error", titles: [] } : { status: "found", titles };
    } catch (err) {
        if (err instanceof BoardRateLimited) throw err;
        return { status: "error", titles: [] };
    }
}

export interface HarvestStats {
    requests: number;
    boards_found: number;
    missing: number;
    errors: number;
    titles_seen: number;
    promoted: number;
    stopped: "done" | "limit" | "rate_limited";
}

export interface HarvestDeps {
    fetchBoard: typeof fetchBoard;
    record: (board: Board, slug: string, result: BoardResult) => Promise<void>;
    sleep: (ms: number) => Promise<void>;
}

/** Reads the boards in `targets`, one request every `delayMs`, at most `maxRequests`, and stops at the first 429. */
export async function harvestTargets(targets: Array<{ board: Board; slug: string }>, opts: { maxRequests: number; delayMs: number }, deps: HarvestDeps): Promise<Omit<HarvestStats, "promoted">> {
    const stats = { requests: 0, boards_found: 0, missing: 0, errors: 0, titles_seen: 0, stopped: "done" as HarvestStats["stopped"] };
    for (const t of targets) {
        if (stats.requests >= opts.maxRequests) { stats.stopped = "limit"; break; }
        if (stats.requests > 0) await deps.sleep(opts.delayMs);
        stats.requests++;
        let result: BoardResult;
        try {
            result = await deps.fetchBoard(t.board, t.slug);
        } catch (err) {
            if (err instanceof BoardRateLimited) { stats.stopped = "rate_limited"; break; }
            result = { status: "error", titles: [] };
        }
        if (result.status === "found") { stats.boards_found++; stats.titles_seen += result.titles.length; }
        else if (result.status === "missing") stats.missing++;
        else stats.errors++;
        await deps.record(t.board, t.slug, result);
    }
    return stats;
}

/**
 * One harvest run: the verified boards first, then guesses from the companies our users have looked at, skipping boards checked recently,
 * then promotion of titles that enough different companies post. Never run it without a delay: public boards are shared.
 */
export async function runJobTitleHarvest(opts: { maxRequests?: number; delayMs?: number; log?: any; sleep?: (ms: number) => Promise<void> } = {}): Promise<HarvestStats> {
    const maxRequests = opts.maxRequests ?? 120;
    const delayMs = opts.delayMs ?? 1200;
    const probes = (await query("SELECT company_key, board, status, checked_at FROM job_board_probe")) as any[] | undefined;
    const lastProbe = new Map<string, { status: string; at: number }>();
    for (const p of probes ?? []) lastProbe.set(`${p.board}:${p.company_key}`, { status: String(p.status), at: new Date(p.checked_at).getTime() });
    const due = (board: Board, slug: string) => {
        const p = lastProbe.get(`${board}:${slug}`);
        return !p || Date.now() - p.at > (p.status === "found" ? FOUND_REFRESH_MS : MISSING_RETRY_MS);
    };

    const targets: Array<{ board: Board; slug: string }> = KNOWN_BOARDS.filter((t) => due(t.board, t.slug));
    const companies = (await query("SELECT name, domain FROM linkedin_companies WHERE name IS NOT NULL ORDER BY fetched_at DESC LIMIT 300")) as any[] | undefined;
    const seen = new Set(targets.map((t) => `${t.board}:${t.slug}`));
    for (const c of companies ?? []) {
        for (const slug of slugCandidates(c.name, c.domain)) {
            for (const board of BOARDS) {
                const key = `${board}:${slug}`;
                if (!seen.has(key) && due(board, slug)) { seen.add(key); targets.push({ board, slug }); }
            }
        }
    }

    const stats = await harvestTargets(targets, { maxRequests, delayMs }, {
        fetchBoard,
        sleep: opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
        record: async (board, slug, result) => {
            try {
                await execute(
                    `INSERT INTO job_board_probe (company_key, board, status, jobs_found, checked_at) VALUES (?, ?, ?, ?, ?)
                     ON DUPLICATE KEY UPDATE status = VALUES(status), jobs_found = VALUES(jobs_found), checked_at = VALUES(checked_at)`,
                    [slug, board, result.status, result.titles.length, new Date()],
                );
                if (result.status === "found") await recordSightings(result.titles.map((title) => ({ title, companyRef: `${board}:${slug}` })), board);
            } catch (err) {
                opts.log?.warn?.({ err: err instanceof Error ? err.message : String(err), board, slug }, "[JOB_TITLES] could not store a board result");
            }
        },
    });
    const min = autoApproveMinCompanies();
    const promoted = min > 0 ? await promoteSightings(min) : 0;
    opts.log?.info?.({ ...stats, promoted }, "[JOB_TITLES] harvest finished");
    return { ...stats, promoted };
}
