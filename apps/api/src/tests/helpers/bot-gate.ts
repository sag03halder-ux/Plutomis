/**
 * Test helper: opens the Assist gate of a scope without running the suite, by storing a passing built-in run for the CURRENT published
 * config (gate hash and version included). Real runs are exercised in bot-assist-realdb.test.ts; the other tests only need Assist selectable.
 */
import { randomUUID } from "node:crypto";
import { execute } from "@plutomis/db";
import { gateHash } from "../../lib/bot-config.js";
import { BUILTIN_CASES } from "../../lib/bot-sandbox-suite.js";
import { loadEffective } from "../../services/bot/config.service.js";

export async function openGate(workspaceId: string, campaignId: string | null, opts: { failIds?: string[]; ageDays?: number } = {}): Promise<void> {
    const loaded = await loadEffective(workspaceId, campaignId, "published");
    const version = campaignId ? loaded.campaign?.published_version ?? null : loaded.workspace.published_version;
    const results = BUILTIN_CASES.map((c) => ({ id: c.id, name: c.name, passed: !(opts.failIds ?? []).includes(c.id), failures: [], steps: [] }));
    const failed = results.filter((r) => !r.passed).length;
    await execute(
        `INSERT INTO bot_sandbox_runs (id, workspace_id, scope_key, suite, config_version, config_hash, use_state, passed, total, failed, results_json, run_by, created_at)
         VALUES (?, ?, ?, 'builtin', ?, ?, 'published', ?, ?, ?, ?, 'test', DATE_SUB(NOW(3), INTERVAL ? DAY))`,
        [randomUUID(), workspaceId, campaignId ?? "workspace", version, gateHash(loaded.fields), failed === 0 ? 1 : 0, results.length, failed, JSON.stringify(results), opts.ageDays ?? 0],
    );
}
