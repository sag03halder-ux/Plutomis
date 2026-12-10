/**
 * Knowledge from document tags (Company Brain P1a, migration 66).
 *
 * A Doc tagged for the reply or booking job joins the workspace bot's knowledge by itself, with origin "tags". These sit next to
 * the opt-in sources of B1a, which keep working unchanged and win when both exist for the same doc (an explicit row decides
 * the classification and can switch the doc off).
 *
 * Rules:
 *  - only live docs that are visible to the workspace, not archived and not hidden from AI;
 *  - classification comes from the doc's knowledge_visibility (internal by default: guides behaviour, never quoted to a lead);
 *  - a campaign can leave a tagged doc out: a campaign source row for the doc with enabled = false, in any knowledge mode except
 *    replace (replace never used workspace sources); restrict mode needs an enabled campaign row, as for any workspace source.
 */
import { query } from "@plutomis/db";
import type { Classification, EffectiveSource, KnowledgeMode, SourceRow } from "../../lib/bot-config.js";
import { BOT_JOBS } from "../../lib/doc-ai.js";

export type TagSource = { source_id: string; classification: Classification; title: string; jobs: string[] };

export async function loadTagSources(workspaceId: string): Promise<TagSource[]> {
    const jobs = [...BOT_JOBS];
    const rows = (await query(
        `SELECT d.id, d.title, d.knowledge_visibility, GROUP_CONCAT(j.job ORDER BY j.job) AS jobs
           FROM docs d JOIN doc_ai_jobs j ON j.workspace_id = d.workspace_id AND j.doc_id = d.id AND j.job IN (${jobs.map(() => "?").join(",")})
          WHERE d.workspace_id = ? AND d.deleted_at IS NULL AND d.archived_at IS NULL AND d.visibility = 'workspace' AND d.agent_visible = 1
          GROUP BY d.id, d.title, d.knowledge_visibility ORDER BY d.updated_at DESC LIMIT 200`,
        [...jobs, workspaceId],
    )) as any[];
    return rows.map((r) => ({
        source_id: String(r.id), title: String(r.title || "Untitled"),
        classification: r.knowledge_visibility === "shareable" ? ("shareable" as const) : ("internal" as const),
        jobs: String(r.jobs ?? "").split(",").filter(Boolean),
    }));
}

const key = (s: { source_type: string; source_id: string }) => `${s.source_type}:${s.source_id}`;

/** Pure: adds the tagged docs to an already resolved source set. */
export function applyTagSources(
    resolved: EffectiveSource[],
    tags: TagSource[],
    input: { mode: KnowledgeMode; workspaceRows: SourceRow[]; campaignRows: SourceRow[] },
): EffectiveSource[] {
    if (input.mode === "replace") return resolved;
    const have = new Set(resolved.map(key));
    const wsRows = new Map(input.workspaceRows.map((r) => [key(r), r]));
    const campRows = new Map(input.campaignRows.map((r) => [key(r), r]));
    const out = [...resolved];
    for (const t of tags) {
        const k = `doc:${t.source_id}`;
        if (have.has(k)) continue;
        if (wsRows.has(k)) continue; // an explicit workspace row decides (including switching the doc off)
        const c = campRows.get(k);
        if (c && !c.enabled) continue; // this campaign left the doc out
        if (input.mode === "restrict" && !(c && c.enabled)) continue;
        // a campaign row may only make the class stricter, never looser
        const classification: Classification = t.classification === "shareable" && (c?.classification ?? "shareable") === "shareable" ? "shareable" : "internal";
        out.push({ source_type: "doc", source_id: t.source_id, classification, classified: true, origin: "tags" });
    }
    return out;
}

/** For the Knowledge tab: every doc that joins by tags, and whether this campaign leaves it out. */
export async function listTagSourcesForConfig(workspaceId: string, campaignId: string | null) {
    const { getConfigRow, requireCampaign } = await import("./config-store.js");
    const { loadConfigSources } = await import("./knowledge.service.js");
    if (campaignId) await requireCampaign(workspaceId, campaignId);
    const tags = await loadTagSources(workspaceId);
    const ws = await getConfigRow(workspaceId, { scope: "workspace", campaignId: null });
    const wsRows = ws ? await loadConfigSources(workspaceId, ws.id) : [];
    const camp = campaignId ? await getConfigRow(workspaceId, { scope: "campaign", campaignId }) : null;
    const campRows = camp ? await loadConfigSources(workspaceId, camp.id) : [];
    return tags.map((t) => {
        const w = wsRows.find((r) => r.source_type === "doc" && r.source_id === t.source_id);
        const c = campRows.find((r) => r.source_type === "doc" && r.source_id === t.source_id);
        return {
            doc_id: t.source_id, title: t.title, classification: t.classification, jobs: t.jobs,
            // an explicit workspace row decides for the whole workspace; a disabled campaign row leaves it out of that campaign
            attached_explicitly: Boolean(w),
            excluded: Boolean(c && !c.enabled) || Boolean(w && !w.enabled),
            campaign_row_enabled: c ? c.enabled : null,
        };
    });
}
