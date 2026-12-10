/**
 * A removed LinkedIn account keeps its row (migration 187). It must never use a seat, show in the Accounts list, or be picked by a cron or a
 * sender, so every query that reads linkedin_accounts says `removed_at IS NULL`, unless it is on the list below with the reason it must
 * also see removed rows. This test reads the source: a new query without the filter fails here, before it can ship.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@plutomis/db", () => ({ query: vi.fn(), queryOne: vi.fn(), execute: vi.fn(), getPool: vi.fn() }));
vi.mock("../services/files.service.js", () => ({ purgeWorkspaceFiles: vi.fn() }));

import { ORDERED_WORKSPACE_TABLES, WORKSPACE_PURGE_DENYLIST, planPurge } from "../services/workspace-purge.service.js";

const SRC = join(__dirname, "..");

/** file (relative to src) + a piece of the SQL that identifies it, and why it may see removed rows. */
const MAY_SEE_REMOVED: Array<{ file: string; sql: string; why: string }> = [
    { file: "lib/linkedin-account-lifecycle.ts", sql: "removed_at IS NOT NULL", why: "finds the removed row a connect revives" },
    { file: "lib/linkedin-account-lifecycle.ts", sql: "ORDER BY (removed_at IS NULL) DESC", why: "the resolver: reports removed rows as removed" },
    { file: "lib/linkedin-account-lifecycle.ts", sql: "JOIN linkedin_accounts a ON a.id = al.account_row_id", why: "alias lookup; callers check removed_at" },
    { file: "lib/linkedin-account-lifecycle.ts", sql: "SELECT id, workspace_id, removed_at FROM linkedin_accounts", why: "dangling report: a removed row still exists" },
    { file: "lib/linkedin-account-lifecycle.ts", sql: "SELECT daily_metrics FROM linkedin_accounts WHERE provider_id = ? AND id <> ? AND removed_at >= ?", why: "today's counters of a row removed today carry over" },
    { file: "lib/linkedin-usage.ts", sql: "SELECT id FROM linkedin_accounts WHERE provider_id = ? AND id <> ? AND removed_at >= ?", why: "today's calls of a row removed today still count" },
    { file: "lib/tenant-references.ts", sql: "SELECT id, account_id, workspace_id FROM linkedin_accounts WHERE id IN", why: "guard: another workspace's id is refused whether removed or not" },
    { file: "lib/tenant-references.ts", sql: "SELECT id, workspace_id FROM linkedin_accounts WHERE id IN", why: "guard: the owner of an old Unipile id (alias), removed or not, decides whether it is foreign" },
    { file: "lib/tenant-references.ts", sql: "SELECT id, account_id, workspace_id, removed_at FROM linkedin_accounts", why: "guard: tells removed from foreign from missing" },
    { file: "lib/tenant-references.ts", sql: "SELECT id FROM linkedin_accounts WHERE id = ? OR account_id = ? LIMIT 1", why: "hidden 404: exists in another workspace" },
    { file: "services/unipile-webhook.service.ts", sql: "SELECT * FROM linkedin_accounts WHERE account_id = ? OR provider_id = ?", why: "connect: revives this person's removed row" },
    { file: "services/extension/linkedin-connect.service.ts", sql: "SELECT * FROM linkedin_accounts WHERE provider_id = ? OR account_id = ?", why: "connect: revives this person's removed row" },
    { file: "lib/linkedin-chat-repair.ts", sql: "SELECT workspace_id, provider_id FROM linkedin_accounts WHERE id = ?", why: "chat repair: reads the workspace and person of the row it was given" },
    { file: "lib/linkedin-chat-repair.ts", sql: "SELECT id, account_id, removed_at FROM linkedin_accounts WHERE workspace_id = ? AND provider_id = ?", why: "chat repair: leads may still be assigned to the removed row of the same person; the rows are only used to find those leads" },
    { file: "lib/linkedin-identity-claims.ts", sql: "SELECT user_id, workspace_id, created_at FROM linkedin_accounts WHERE provider_id = ?", why: "connect gate: a removed row still proves who connected the person first" },
    { file: "lib/linkedin-identity-claims.ts", sql: "SELECT id FROM linkedin_accounts WHERE account_id = ? AND workspace_id <> 'pending-workspace'", why: "guard before deleting at Unipile: any real row, live or removed, using the id keeps it" },
    { file: "services/cleanup-campaigns-batch.service.ts", sql: "SELECT id FROM linkedin_accounts WHERE id = ? LIMIT 1", why: "a campaign of a removed account keeps its account id" },
    { file: "lib/linkedin-account-move.ts", sql: "SELECT id, removed_at, account_name FROM linkedin_accounts WHERE workspace_id = ? AND provider_id = ? AND id <> ?", why: "Move: a live or removed row of the same person in the target workspace blocks the move (the identity_key is unique)" },
    { file: "routes/workspaces/index.ts", sql: "SELECT * FROM linkedin_accounts WHERE user_id = ?", why: "legacy: moves rows without a workspace into one" },
    { file: "routes/workspaces/index.ts", sql: "INNER JOIN linkedin_accounts la ON la.id = c.linkedin_account_id", why: "legacy: moves campaigns without a workspace" },
    { file: "routes/workspaces/index.ts", sql: "SELECT COUNT(*) AS n FROM linkedin_accounts WHERE workspace_id = ?", why: "workspace delete: the response counts every row the purge will remove, removed ones included" },
    { file: "services/workspace-purge.service.ts", sql: "SELECT id FROM linkedin_accounts WHERE workspace_id = ?", why: "workspace purge: finds the lead sheets of every account of the workspace, removed ones included, before the accounts go" },
];
/**
 * The only DELETEs allowed that name linkedin_accounts in the source: unfinished placeholder rows. A whole workspace being deleted is
 * not listed here any more: the purge service (services/workspace-purge.service.ts) deletes by a table name it holds in a variable,
 * so no literal says `DELETE FROM linkedin_accounts`. The "workspace purge" test below guards that path instead.
 */
const MAY_DELETE: Array<{ file: string; sql: string }> = [
    { file: "lib/linkedin-account-lifecycle.ts", sql: "AND workspace_id = 'pending-workspace'" },
    { file: "services/unipile-webhook.service.ts", sql: "DELETE FROM linkedin_accounts WHERE id = ? AND workspace_id = ?" },
    { file: "services/extension/linkedin-connect.service.ts", sql: "DELETE FROM linkedin_accounts WHERE id = ? AND workspace_id = ?" },
    { file: "services/extension/linkedin-connect.service.ts", sql: "DELETE FROM linkedin_accounts WHERE account_id = ? AND workspace_id = ? AND id <> ?" },
    { file: "lib/linkedin-identity-claims.ts", sql: "DELETE FROM linkedin_accounts WHERE account_id = ? AND workspace_id = 'pending-workspace'" },
];

const LITERAL = /`(?:\\.|[^`\\])*`|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/gs;
const squash = (s: string) => s.replace(/\s+/g, " ");

function files(dir: string): string[] {
    return readdirSync(dir).flatMap((n) => {
        const p = join(dir, n);
        if (statSync(p).isDirectory()) return n === "tests" || n === "node_modules" ? [] : files(p);
        return p.endsWith(".ts") ? [p] : [];
    });
}

export function findUnfiltered(sources: Array<{ file: string; text: string }>) {
    const problems: string[] = [];
    for (const { file, text } of sources) {
        for (const m of text.matchAll(LITERAL)) {
            const sql = squash(m[0]);
            if (!/\b(FROM|JOIN)\s+linkedin_accounts\b/i.test(sql)) continue;
            const line = text.slice(0, m.index).split("\n").length;
            if (/^.\s*DELETE\b/i.test(sql)) {
                if (!MAY_DELETE.some((a) => a.file === file && sql.includes(a.sql))) problems.push(`${file}:${line} deletes linkedin_accounts rows: ${sql.slice(0, 120)}`);
                continue;
            }
            if (/removed_at IS NULL/i.test(sql)) continue;
            if (MAY_SEE_REMOVED.some((a) => a.file === file && sql.includes(a.sql))) continue;
            problems.push(`${file}:${line} reads linkedin_accounts without "removed_at IS NULL": ${sql.slice(0, 120)}`);
        }
    }
    return problems;
}

describe("every read of linkedin_accounts sees only live accounts, or says why not", () => {
    it("the source has no unfiltered query and no unlisted delete", () => {
        const sources = files(SRC).map((p) => ({ file: relative(SRC, p).split("\\").join("/"), text: readFileSync(p, "utf8") }));
        expect(sources.length).toBeGreaterThan(100);
        expect(findUnfiltered(sources)).toEqual([]);
    });

    it("catches a new query without the filter, and a new delete", () => {
        const bad = findUnfiltered([{ file: "services/new.ts", text: 'await query("SELECT * FROM linkedin_accounts WHERE workspace_id = ?", [ws]);\nawait execute(`DELETE FROM linkedin_accounts WHERE id = ?`, [id]);' }]);
        expect(bad).toHaveLength(2);
        expect(bad[0]).toMatch(/without "removed_at IS NULL"/);
        expect(bad[1]).toMatch(/deletes/);
        expect(findUnfiltered([{ file: "services/new.ts", text: 'await query(`SELECT * FROM linkedin_accounts la JOIN workspaces w ON w.id = la.workspace_id WHERE la.removed_at IS NULL AND la.id = ?`, [id]);' }])).toEqual([]);
    });

    it("every allow-list entry still matches a query (no stale exceptions)", () => {
        const sources = files(SRC).map((p) => ({ file: relative(SRC, p).split("\\").join("/"), text: squash(readFileSync(p, "utf8")) }));
        for (const a of [...MAY_SEE_REMOVED, ...MAY_DELETE]) {
            const src = sources.find((s) => s.file === a.file);
            expect(src, a.file).toBeTruthy();
            expect(src!.text.includes(a.sql), `${a.file}: ${a.sql}`).toBe(true);
        }
    });
});

describe("workspace purge is the only other way rows of linkedin_accounts leave", () => {
    it("removes every row of the workspace, removed accounts included, and is not an unlisted delete", () => {
        // removed accounts keep their row until the workspace goes: the purge must still take them, so the table is on its plan, never retained
        expect(ORDERED_WORKSPACE_TABLES).toContain("linkedin_accounts");
        expect(WORKSPACE_PURGE_DENYLIST).not.toHaveProperty("linkedin_accounts");
        expect(planPurge(["linkedin_accounts"]).ordered).toContain("linkedin_accounts");
        // the delete is one generic statement filtered by workspace_id (no removed_at filter), and it is the only DELETE in the service
        const text = squash(readFileSync(join(SRC, "services/workspace-purge.service.ts"), "utf8"));
        expect(text).toContain("DELETE FROM \\`${table}\\` WHERE ${where} LIMIT ${batch}");
        expect(text.match(/DELETE FROM/g)).toHaveLength(1);
        // the purge's only caller deletes the workspace's row first, so an account of a deleted workspace cannot be reached any more
        expect(readFileSync(join(SRC, "routes/workspaces/index.ts"), "utf8")).toContain("startWorkspacePurge(");
    });
});
