/**
 * The one-time merge into THE keyword list (see services/shared-keywords-merge.service.ts). Run it inside the api-server container (the NEW image,
 * after migration 166 and before the new code goes live):
 *
 *   docker compose ... run --rm --no-deps api-server node dist/cli/merge-shared-keywords.js                  # dry run: prints what would change, writes nothing
 *   docker compose ... run --rm --no-deps api-server node dist/cli/merge-shared-keywords.js --apply          # does it
 *   ... --workspace <id>   limit to one workspace        --verbose   also print the keywords added
 *   ... --redo             look again at workspaces that were already merged (only ever ADDS keywords)
 *
 * Without --apply nothing is changed. It is safe to run twice: a workspace that was merged is skipped.
 */
import { closePool } from "@plutomis/db";
import { realDb } from "../services/business-profile/profile.service.js";
import { applyKeywordMerge, planKeywordMerge } from "../services/shared-keywords-merge.service.js";

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const verbose = args.includes("--verbose");
const redo = args.includes("--redo");
const wsFlag = args.indexOf("--workspace");
const only = wsFlag >= 0 ? args[wsFlag + 1] : undefined;

const plans = await planKeywordMerge(realDb, { workspaceId: only });
const todo = plans.filter((p) => !p.already_merged || redo);
const sources = (p: (typeof plans)[number]) => Object.entries(p.from_source).map(([k, n]) => `${k} ${n}`).join(", ") || "-";
console.log(`${plans.length} workspace(s) have a keyword list on a Feed automation row or a Trend monitor; ${plans.length - todo.length} already merged.`);
for (const p of todo) {
    const list = p.base_from === "setup" ? "setup's list moves into the profile" : p.base_from === "none" ? "no shared list yet" : "shared list kept";
    console.log(`- ${p.workspace_id}: shared ${p.before.length} (${list}), add ${p.added.length} (found in: ${sources(p)}), overflow ${p.overflow.length}, result ${p.after.length}`);
    if (verbose && p.added.length) console.log(`    adds: ${p.added.join(" | ")}`);
    if (p.overflow.length) console.log(`    DID NOT FIT (kept in shared_keyword_merge.overflow): ${p.overflow.map((o) => `${o.keyword} [${o.source}]`).join(" | ")}`);
}
const added = todo.reduce((n, p) => n + p.added.length, 0);
const overflow = todo.reduce((n, p) => n + p.overflow.length, 0);
console.log(`Total: ${added} keyword(s) to add, ${overflow} that do not fit.`);
if (!apply) {
    console.log("\nNothing changed. Run again with --apply to merge.");
    await closePool();
    process.exit(0);
}
const done = await applyKeywordMerge(realDb, todo, { redo });
console.log(`\nMerged ${done.merged} workspace(s), recorded ${done.recorded} with nothing to add, skipped ${done.skipped}.`);
await closePool();
process.exit(0);
