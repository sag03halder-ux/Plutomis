/**
 * The brief's suggested answers. An objection in the call is looked up in the workspace knowledge (FAQ, objection items, SOPs, docs) with the
 * same retrieval the bot uses; only a passage that clears its relevance threshold becomes a suggested answer and it is shown with its source.
 * Nothing clears the threshold: no answer. The model never writes an answer here, so nothing is invented.
 */
import { queryOne } from "@plutomis/db";
import type { Brief } from "../../lib/meeting-notes.js";
import { retrieveKnowledge, type RetrieveInput, type RetrieveResult } from "../bot/retrieval.service.js";

export type RetrieveFn = (input: RetrieveInput) => Promise<RetrieveResult>;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** The campaign the note's lead is in (knowledge can be scoped to a campaign), or null. */
export async function campaignOfNote(workspaceId: string, leadId: string | null): Promise<string | null> {
    if (!leadId) return null;
    const r = await queryOne<any>(`SELECT campaign_id FROM leads WHERE workspace_id = ? AND id = ?`, [workspaceId, leadId]);
    return r?.campaign_id ?? null;
}

export async function fillSuggestedAnswers(brief: Brief, ctx: { workspaceId: string; campaignId: string | null; retrieve?: RetrieveFn; log?: any }): Promise<Brief> {
    const retrieve = ctx.retrieve ?? retrieveKnowledge;
    const objections = [];
    for (const o of brief.objections) {
        let answer: Brief["objections"][number]["suggested_answer"] = null;
        try {
            const res = await retrieve({ workspaceId: ctx.workspaceId, campaignId: ctx.campaignId, query: o.text, topK: 2 });
            const top = res.unknown ? null : res.chunks[0];
            if (top && top.text.trim()) answer = { text: clip(top.text.trim(), 600), source: { type: top.source_type, id: top.source_id, title: clip(top.title, 120) }, internal: !top.quotable };
        } catch (err: any) {
            ctx.log?.warn?.({ kind: err?.name }, "[meeting-notes] knowledge lookup for an objection failed");
        }
        objections.push({ ...o, suggested_answer: answer });
    }
    return { ...brief, objections };
}
