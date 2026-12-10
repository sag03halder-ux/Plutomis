/** How far the event scanner has read, per workspace and source (playbook_cursors). A playbook that is switched on listens from that moment: it never fires for the past. */
import { execute, queryOne } from "@plutomis/db";
import { dbTime } from "./common.js";

export const SOURCES = ["leads", "stage_events", "bot_turns", "bookings", "held", "deal_activity", "quotes", "brain", "stalled"] as const;
export type Source = (typeof SOURCES)[number];

/** `fresh` is true when there was no cursor yet: it starts at `now` and the first read has no overlap (nothing from before the switch-on is read). */
export async function readCursor(ws: string, source: Source, now: number): Promise<{ at: number; fresh: boolean }> {
    const r = (await queryOne(`SELECT cursor_at FROM playbook_cursors WHERE workspace_id = ? AND source = ?`, [ws, source])) as any;
    if (r) return { at: new Date(r.cursor_at instanceof Date ? r.cursor_at : String(r.cursor_at).includes("T") ? r.cursor_at : `${String(r.cursor_at).replace(" ", "T")}Z`).getTime(), fresh: false };
    await execute(`INSERT IGNORE INTO playbook_cursors (workspace_id, source, cursor_at) VALUES (?, ?, ?)`, [ws, source, dbTime(now)]);
    return { at: now, fresh: true };
}
export async function writeCursor(ws: string, source: Source, at: number): Promise<void> {
    await execute(
        `INSERT INTO playbook_cursors (workspace_id, source, cursor_at) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE cursor_at = GREATEST(cursor_at, VALUES(cursor_at))`,
        [ws, source, dbTime(at)],
    );
}
/** Called when the first playbook of a workspace goes on: every source starts reading from now. */
export async function resetCursors(ws: string, now = Date.now()): Promise<void> {
    await execute(`DELETE FROM playbook_cursors WHERE workspace_id = ?`, [ws]);
    // "stalled" is a state, not a past event: it sweeps as soon as it is on, then once a day
    // stored two minutes ahead, because every read looks two minutes back: the first window starts exactly at the switch-on
    for (const s of SOURCES.filter((x) => x !== "stalled")) await execute(`INSERT IGNORE INTO playbook_cursors (workspace_id, source, cursor_at) VALUES (?, ?, ?)`, [ws, s, dbTime(now + 2 * 60_000)]);
}
/** Workspaces with nothing switched on keep no cursor, so the next switch-on starts fresh. */
export async function dropIdleCursors(): Promise<void> {
    await execute(`DELETE c FROM playbook_cursors c WHERE NOT EXISTS (SELECT 1 FROM playbooks p WHERE p.workspace_id = c.workspace_id AND p.status = 'on')`);
}
