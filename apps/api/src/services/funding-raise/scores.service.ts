/**
 * Saved match scores (migration 113). A request never scores the directory: a background RUN scores it once per (workspace, marker) in chunks of 1,000
 * funds streamed from the database, writes the rows to raise_match_scores and keeps its progress in raise_match_status; listings read those rows with a
 * keyset (matches.service.ts). Plan: docs/funding-suite/matching-paging-plan.md section 2.
 *
 * The marker (`scored_for`) is a hash of: algorithm version, the profile inputs the scorer reads, the competitor list, the calendar year (the only way the
 * date reaches the scorer) and a directory version. A saved score with another marker is stale.
 *
 * Single flight: one run per workspace in this process. The same marker running: nothing starts. Another marker: the running run is cancelled (it stops
 * between chunks), and the new run waits for it to stop before it writes, so two runs never write at once. A run whose database row has another run_id
 * stops too (its heartbeat update matches no row). A "scoring" row with no live run and an old heartbeat (a crash or restart) is restarted.
 *
 * Passes. 1: the funds that can be strong or good (stage unknown, or listing the round stage) are scored and their strong and good rows written; 2: the funds
 * that do not list the round stage, stretch by definition, are scored and written; 3: the stage pass again, writing the stretch rows pass 1 left out.
 * When pass 1 is done the default list and the strong and good tabs are exact, and so are the tier counts (every fund of pass 2 is stretch), so they are served
 * while passes 2 and 3 still run. A view that needs stretch rows waits for the end.
 */
import { createHash, randomUUID } from "node:crypto";
import { execute, getPool, query, queryOne } from "@plutomis/db";
import { ALGO_VERSION, NO_PORTFOLIO, fundOfRow, scoreFund, sortKeyOf, type MatchProfile, type PortfolioStats, type CompetitorHit, type Tier } from "./matching.js";
import { SCORE_COLUMNS, competitorHitsFor, portfolioStatsBetween } from "./match-data.js";
import { loadBusiness, loadProfile, matchProfileOf, profileReady, setAfterProfileSave, type RaiseProfile } from "./profile.js";

export const CHUNK = 1000;
const WRITE_BATCH = 250;
/** A "scoring" row with no live run in this process is taken as dead when its heartbeat is older than this. */
export const DEAD_AFTER_MS = 120_000;
/** After a failed run the next request waits this long before trying again. */
export const RETRY_AFTER_MS = 30_000;
const DIRECTORY_VERSION_MS = 60_000;

export interface StatusRow {
    state: "scoring" | "ready" | "failed";
    stage_pass_done: boolean;
    done: number;
    total: number;
    counts: { strong: number; good: number; stretch: number };
    scored_for: string;
    run_id: string | null;
    heartbeat_at: Date | null;
    finished_at: Date | null;
    error: string | null;
}

const sha = (s: string) => createHash("sha1").update(s).digest("hex");

// ---- the marker -------------------------------------------------------------------------------------------------------------------------------------

let dirCache: { at: number; v: string } | null = null;
export const clearDirectoryVersionCache = () => { dirCache = null; };
/** What the directory looks like now: counts and newest change of funds, and counts, newest row and a checksum of years of the portfolio (confirmed rows only, so a row that becomes confirmed or unconfirmed changes the marker). Cached for a minute. */
export async function directoryVersion(): Promise<string> {
    if (dirCache && Date.now() - dirCache.at < DIRECTORY_VERSION_MS) return dirCache.v;
    const f = await queryOne<any>("SELECT COUNT(*) AS n, MAX(updated_at) AS m FROM vc_funds");
    const p = await queryOne<any>("SELECT COUNT(*) AS n, MAX(created_at) AS m, SUM(year) AS y, COUNT(sector) AS s FROM vc_portfolio WHERE evidence = 'page'");
    const v = sha([f?.n, f?.m instanceof Date ? f.m.toISOString() : f?.m, p?.n, p?.m instanceof Date ? p.m.toISOString() : p?.m, p?.y, p?.s].join("|")).slice(0, 12) + `.${Number(f?.n ?? 0)}`;
    dirCache = { at: Date.now(), v };
    return v;
}

export interface Marker { id: string; parts: string }
export function scoreMarker(profile: RaiseProfile, competitors: string[], now: Date, dirVersion: string): Marker {
    const parts = [`a${ALGO_VERSION}`, `p${sha(JSON.stringify(matchProfileOf(profile))).slice(0, 8)}`, `c${sha(JSON.stringify(competitors)).slice(0, 8)}`, `y${now.getUTCFullYear()}`, `d${dirVersion}`].join("|");
    return { id: sha(parts).slice(0, 40), parts };
}

// ---- status ------------------------------------------------------------------------------------------------------------------------------------------

export async function loadStatus(workspaceId: string): Promise<StatusRow | null> {
    const r = await queryOne<any>("SELECT * FROM raise_match_status WHERE workspace_id = ? LIMIT 1", [workspaceId]);
    if (!r) return null;
    return {
        state: r.state === "ready" ? "ready" : r.state === "failed" ? "failed" : "scoring",
        stage_pass_done: !!Number(r.stage_pass_done), done: Number(r.done), total: Number(r.total),
        counts: { strong: Number(r.strong), good: Number(r.good), stretch: Number(r.stretch) },
        scored_for: String(r.scored_for ?? ""), run_id: r.run_id ?? null,
        heartbeat_at: r.heartbeat_at instanceof Date ? r.heartbeat_at : r.heartbeat_at ? new Date(r.heartbeat_at) : null,
        finished_at: r.finished_at instanceof Date ? r.finished_at : r.finished_at ? new Date(r.finished_at) : null,
        error: r.error ?? null,
    };
}

// ---- scoring rows -----------------------------------------------------------------------------------------------------------------------------------

export interface ScoreRow {
    fund_id: string; score: number; tier: Tier; known: number; signals_used: string; evidence: number; shown: number; sort_key: string;
    reasons_json: string; warnings_json: string; breakdown_json: string; stage_miss: boolean;
}

/** Pure: the saved row of one fund (the same scoreFund the whole product uses). */
export function scoreRowOf(mp: MatchProfile, fundRow: any, stats: PortfolioStats | undefined, hits: CompetitorHit[] | undefined, now: Date): ScoreRow {
    const id = String(fundRow.id);
    const res = scoreFund(mp, fundOfRow(fundRow), stats ?? NO_PORTFOLIO, hits ?? [], now);
    return {
        fund_id: id, score: res.score, tier: res.tier, known: res.known, signals_used: res.signals_used, evidence: res.evidence, shown: res.tier === "stretch" ? 0 : 1,
        sort_key: sortKeyOf(res.score, res.known, res.evidence, fundRow.name, id),
        reasons_json: JSON.stringify(res.reasons), warnings_json: JSON.stringify(res.warnings), breakdown_json: JSON.stringify(res.breakdown), stage_miss: res.stage_miss,
    };
}

async function writeRows(workspaceId: string, marker: string, rows: ScoreRow[]) {
    if (!rows.length) return;
    // one transaction per chunk: one commit (one disk flush) instead of one per statement
    const conn = await getPool().getConnection();
    try {
        await conn.beginTransaction();
        for (let i = 0; i < rows.length; i += WRITE_BATCH) {
            const part = rows.slice(i, i + WRITE_BATCH);
            const params: Array<string | number> = [];
            for (const r of part) params.push(workspaceId, r.fund_id, r.score, r.tier, r.known, r.signals_used, r.evidence, r.shown, r.sort_key, r.reasons_json, r.warnings_json, r.breakdown_json, marker);
            await conn.query(
                `INSERT INTO raise_match_scores (workspace_id, fund_id, score, tier, known, signals_used, evidence, shown, sort_key, reasons_json, warnings_json, breakdown_json, scored_for)
                 VALUES ${part.map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").join(",")}
                 ON DUPLICATE KEY UPDATE score = VALUES(score), tier = VALUES(tier), known = VALUES(known), signals_used = VALUES(signals_used), evidence = VALUES(evidence), shown = VALUES(shown),
                                         sort_key = VALUES(sort_key), reasons_json = VALUES(reasons_json), warnings_json = VALUES(warnings_json), breakdown_json = VALUES(breakdown_json), scored_for = VALUES(scored_for)`,
                params,
            );
        }
        await conn.commit();
    } catch (err) {
        await conn.rollback().catch(() => undefined);
        throw err;
    } finally {
        conn.release();
    }
}

// ---- runs --------------------------------------------------------------------------------------------------------------------------------------------

interface Run { workspaceId: string; marker: string; runId: string; cancelled: boolean; finished: boolean; promise: Promise<void>; claimed: Promise<void> }
const runs = new Map<string, Run>();
export const runningFor = (workspaceId: string): { marker: string; runId: string } | null => {
    const r = runs.get(workspaceId);
    return r && !r.finished ? { marker: r.marker, runId: r.runId } : null;
};
/** Resolves when the workspace's run (if any) has finished or stopped. Never rejects. */
export const settleScoring = async (workspaceId?: string): Promise<void> => {
    for (let guard = 0; guard < 20; guard++) {
        const list = [...runs.values()].filter((r) => !r.finished && (!workspaceId || r.workspaceId === workspaceId));
        if (!list.length) return;
        await Promise.all(list.map((r) => r.promise.catch(() => undefined)));
    }
};
/** Stops the run of a workspace at its next chunk (the next run, if any, waits for it). */
export const cancelScoring = (workspaceId: string) => { const r = runs.get(workspaceId); if (r) r.cancelled = true; };

// Stage pass in SQL, a superset of the code's rule (csv() trims, FIND_IN_SET ignores case): spaces, tabs and line breaks are taken out of the list first,
// so a fund the scorer treats as passing the stage is never left for phase 2.
const SQL_STAGES = "REPLACE(REPLACE(REPLACE(REPLACE(stages, ' ', ''), CHAR(9), ''), CHAR(10), ''), CHAR(13), '')";
const stagePredicate = `(REPLACE(${SQL_STAGES}, ',', '') = '' OR FIND_IN_SET(?, ${SQL_STAGES}) > 0)`;

export interface RunInput { profile: RaiseProfile; competitors: string[]; now: Date; marker: Marker }

/** Counters for tests and logs: runs started, and runs that cancelled a running one. */
export const runStats = { started: 0, superseded: 0, ms: { read: 0, stats: 0, score: 0, write: 0, status: 0 } };
/** Knobs the tests turn: a smaller chunk, and a hook the run awaits at the start of each phase (a gate). Production never sets them. */
export const tuning: { chunk: number; beforePhase: ((stagePass: boolean) => Promise<void>) | null } = { chunk: CHUNK, beforePhase: null };

/** Starts a run unless the same marker is already running (single flight). A different marker running is cancelled and waited for. */
export async function ensureScoring(workspaceId: string, input: RunInput): Promise<void> {
    const cur = runs.get(workspaceId);
    if (cur && !cur.finished && cur.marker === input.marker.id && !cur.cancelled) return cur.claimed; // single flight: the same marker is already running
    const prev = cur && !cur.finished ? cur : null;
    if (prev) prev.cancelled = true;
    const run: Run = { workspaceId, marker: input.marker.id, runId: randomUUID(), cancelled: false, finished: false, promise: Promise.resolve(), claimed: Promise.resolve() };
    runStats.started++;
    if (prev) runStats.superseded++;
    runs.set(workspaceId, run); // synchronous: a second request in the same tick finds this run
    // the status row is claimed before the old run has stopped, so a poll sees "scoring" for the new marker at once; the old run's updates match no row any more
    run.claimed = claim(run, input);
    run.promise = (async () => {
        try {
            if (prev) await prev.promise.catch(() => undefined);
            if (run.cancelled) return;
            await doRun(run, input);
        } catch (err: any) {
            await markFailed(run, err).catch(() => undefined);
        } finally {
            run.finished = true;
            if (runs.get(workspaceId) === run) runs.delete(workspaceId);
        }
    })();
    return run.claimed;
}

async function claim(run: Run, input: RunInput) {
    const { workspaceId } = run;
    const total = Number((await queryOne<any>("SELECT COUNT(*) AS n FROM vc_funds"))?.n ?? 0);
    await execute(
        `INSERT INTO raise_match_status (workspace_id, state, stage_pass_done, done, total, strong, good, stretch, scored_for, marker_parts, run_id, started_at, heartbeat_at, finished_at, error)
         VALUES (?, 'scoring', 0, 0, ?, 0, 0, 0, ?, ?, ?, ?, ?, NULL, NULL)
         ON DUPLICATE KEY UPDATE state = 'scoring', stage_pass_done = 0, done = 0, total = VALUES(total), strong = 0, good = 0, stretch = 0, scored_for = VALUES(scored_for),
                                 marker_parts = VALUES(marker_parts), run_id = VALUES(run_id), started_at = VALUES(started_at), heartbeat_at = VALUES(heartbeat_at), finished_at = NULL, error = NULL`,
        [workspaceId, total, input.marker.id, input.marker.parts.slice(0, 255), run.runId, new Date(), new Date()],
    );
}

async function markFailed(run: Run, err: any) {
    await execute("UPDATE raise_match_status SET state = 'failed', error = ?, finished_at = ? WHERE workspace_id = ? AND run_id = ?", [String(err?.message ?? err).slice(0, 250), new Date(), run.workspaceId, run.runId]);
}

async function doRun(run: Run, input: RunInput) {
    const { workspaceId } = run;
    const mp = matchProfileOf(input.profile);
    const { now, marker } = input;
    await run.claimed; // our own status row exists before anything is written
    if (run.cancelled) return;
    const hits = await competitorHitsFor(input.competitors);
    const counts = { strong: 0, good: 0, stretch: 0 };
    let done = 0;
    let total = Number((await loadStatus(workspaceId))?.total ?? 0);

    // Passes. 1: the funds of the stage pass are all scored; only the rows a default list can show (strong, good) are written, so the first page waits for little
    // more than reading and scoring. 2: the funds that do not list the round stage, all stretch, written. 3: the stage pass again, writing the stretch rows left out
    // in pass 1 (scoring is cheap next to writing; the directory is never held in memory). Without a round stage there is one pass that writes everything.
    type Pass = { stagePass: boolean; scope: "pass" | "miss" | "pass-stretch"; progress: boolean };
    const passes: Pass[] = mp.round_stage
        ? [{ stagePass: true, scope: "pass", progress: true }, { stagePass: false, scope: "miss", progress: true }, { stagePass: true, scope: "pass-stretch", progress: false }]
        : [{ stagePass: true, scope: "pass", progress: true }];
    for (const pass of passes) {
        if (tuning.beforePhase && pass.scope !== "pass-stretch") await tuning.beforePhase(pass.stagePass);
        const where = !mp.round_stage ? "1 = 1" : pass.stagePass ? stagePredicate : `NOT ${stagePredicate}`;
        const stageParams = mp.round_stage ? [mp.round_stage] : [];
        const writes = (r: ScoreRow) => !mp.round_stage || pass.scope === "miss" || (pass.scope === "pass" ? r.tier !== "stretch" : r.tier === "stretch");
        let last = "";
        for (;;) {
            if (run.cancelled) return;
            let t = Date.now();
            const lap = (k: keyof typeof runStats.ms) => { const n = Date.now(); runStats.ms[k] += n - t; t = n; };
            const funds = await query<any>(`SELECT ${SCORE_COLUMNS} FROM vc_funds WHERE id > ? AND ${where} ORDER BY id LIMIT ${tuning.chunk}`, [last, ...stageParams]);
            lap("read");
            if (!funds.length) break;
            const first = String(funds[0].id);
            last = String(funds[funds.length - 1].id);
            const stats = await portfolioStatsBetween(first, last, new Set(funds.map((f: any) => String(f.id))));
            lap("stats");
            const rows = funds.map((f: any) => scoreRowOf(mp, f, stats.get(String(f.id)), hits.get(String(f.id)), now));
            lap("score");
            if (run.cancelled) return;
            await writeRows(workspaceId, marker.id, rows.filter(writes));
            lap("write");
            if (pass.scope === "pass") for (const r of rows) counts[r.tier]++;
            if (pass.progress) done += rows.length;
            // the tier counts are written in pass 1 only: from its end they are exact (the funds of pass 2 are all stretch and are added once, below)
            const res = pass.scope === "pass"
                ? await execute("UPDATE raise_match_status SET done = ?, strong = ?, good = ?, stretch = ?, heartbeat_at = ? WHERE workspace_id = ? AND run_id = ?", [done, counts.strong, counts.good, counts.stretch, new Date(), workspaceId, run.runId])
                : await execute("UPDATE raise_match_status SET done = ?, heartbeat_at = ? WHERE workspace_id = ? AND run_id = ?", [done, new Date(), workspaceId, run.runId]);
            lap("status");
            if (!res.affectedRows) return; // another run took the row: this one is superseded
            if (funds.length < tuning.chunk) break;
        }
        if (pass.scope === "pass") {
            // funds of the stage pass are all scored: strong and good rows of the old marker (funds still waiting for pass 2) must not be served
            await execute("DELETE FROM raise_match_scores WHERE workspace_id = ? AND shown = 1 AND scored_for <> ?", [workspaceId, marker.id]);
            total = Number((await queryOne<any>("SELECT COUNT(*) AS n FROM vc_funds"))?.n ?? total);
            const rest = mp.round_stage ? Math.max(0, total - done) : 0; // every fund still to score does not list the round stage: stretch
            const res = await execute(
                "UPDATE raise_match_status SET stage_pass_done = 1, total = ?, stretch = ?, heartbeat_at = ? WHERE workspace_id = ? AND run_id = ?",
                [total, counts.stretch + rest, new Date(), workspaceId, run.runId],
            );
            if (!res.affectedRows) return;
        }
    }
    if (run.cancelled) return;
    // finish: drop rows of funds that left the directory, then take the exact figures from the table
    await execute("DELETE FROM raise_match_scores WHERE workspace_id = ? AND scored_for <> ?", [workspaceId, marker.id]);
    const by = await query<any>("SELECT tier, COUNT(*) AS n FROM raise_match_scores WHERE workspace_id = ? GROUP BY tier", [workspaceId]);
    const final = { strong: 0, good: 0, stretch: 0 } as Record<string, number>;
    for (const r of by) if (r.tier in final) final[r.tier] = Number(r.n);
    total = final.strong + final.good + final.stretch;
    await execute(
        "UPDATE raise_match_status SET state = 'ready', stage_pass_done = 1, done = ?, total = ?, strong = ?, good = ?, stretch = ?, heartbeat_at = ?, finished_at = ?, error = NULL WHERE workspace_id = ? AND run_id = ?",
        [total, total, final.strong, final.good, final.stretch, new Date(), new Date(), workspaceId, run.runId],
    );
}

export interface ScoreState { marker: Marker; status: StatusRow }

/**
 * What a listing needs: the saved status for the CURRENT marker. A missing or stale status starts a run (and is returned as scoring); a dead or failed run
 * is restarted (a failed one at most every RETRY_AFTER_MS).
 */
export async function currentScores(workspaceId: string, profile: RaiseProfile, now: Date): Promise<ScoreState> {
    const [competitors, dir, status] = await Promise.all([loadBusiness(workspaceId).then((b) => b.competitors), directoryVersion(), loadStatus(workspaceId)]);
    const marker = scoreMarker(profile, competitors, now, dir);
    const input: RunInput = { profile, competitors, now, marker };
    const live = runningFor(workspaceId);
    let start = false;
    if (!status || status.scored_for !== marker.id) start = !(live && live.marker === marker.id);
    else if (status.state === "scoring" && !live && (!status.heartbeat_at || Date.now() - status.heartbeat_at.getTime() > DEAD_AFTER_MS)) start = true;
    else if (status.state === "failed" && !live && (!status.finished_at || Date.now() - status.finished_at.getTime() > RETRY_AFTER_MS)) start = true;
    if (!start) {
        if (live && live.marker === marker.id && (!status || status.scored_for !== marker.id)) await runs.get(workspaceId)?.claimed;
        return { marker, status: (await loadStatus(workspaceId))! };
    }
    await ensureScoring(workspaceId, input);
    return { marker, status: (await loadStatus(workspaceId))! };
}

/** After a profile save: score again in the background if the saved scores are stale. Never throws, never awaited by the caller. */
export function scheduleScoring(workspaceId: string, now = new Date()): void {
    (async () => {
        const profile = await loadProfile(workspaceId);
        if (!profileReady(profile)) return;
        await currentScores(workspaceId, profile, now);
    })().catch(() => undefined);
}
setAfterProfileSave((workspaceId) => scheduleScoring(workspaceId));
