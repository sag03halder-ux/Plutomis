/**
 * Agent tools for the Company Brain (migration 66): which AI jobs read a doc, and importing an SOP from text.
 *
 *   set_doc_ai_use       PROPOSE ONLY. It stores a pending action and shows a card; only the person pressing Confirm changes the
 *                        doc's role, jobs or visibility. Tagging a doc for a reply or booking job, or making it shareable, needs an
 *                        admin or owner (checked when the card is prepared and again when it runs), exactly like the screen.
 *   import_sop_from_text creates a doc through the same import path as the Import SOP dialog: role sop, read by Pluto only.
 *                        It cannot pick jobs, so nothing reaches leads by it.
 */
import { z } from "zod";
import { AI_JOBS, DOC_ROLES, JOB_INFO, LEAD_FACING_JOBS, type AiJob } from "../../../lib/doc-ai.js";
import { getAiUse, setAiUse } from "../../docs-brain/ai-use.service.js";
import { commitImport } from "../../docs-brain/import/import.service.js";
import { ImportError } from "../../docs-brain/import/convert.js";
import { asNotFound, clip, ToolRefused, type SuiteCtx, type SuiteTool } from "./kit.js";

const id = z.string().min(1).max(64);
const actor = (c: SuiteCtx) => ({ userId: c.userId, role: c.role ?? null });
const isAdmin = (c: SuiteCtx) => c.role === "owner" || c.role === "admin";

async function docs<T>(fn: () => Promise<T>): Promise<T> {
    try {
        return await fn();
    } catch (err) {
        throw asNotFound(err);
    }
}

const SET = z.object({
    doc_id: id,
    doc_role: z.enum(DOC_ROLES).nullable().optional().describe("What kind of document it is. null clears the role"),
    ai_jobs: z.array(z.enum(AI_JOBS)).max(AI_JOBS.length).optional().describe("The full list of AI jobs that may read it (replaces the current list)"),
    knowledge_visibility: z.enum(["internal", "shareable"]).optional().describe("shareable means a reply or booking job may say it to a lead"),
}).strict().refine((a) => a.doc_role !== undefined || a.ai_jobs !== undefined || a.knowledge_visibility !== undefined, { message: "Give at least one of doc_role, ai_jobs, knowledge_visibility" });

const jobsText = (jobs: readonly string[]) => (jobs.length ? jobs.map((j) => JOB_INFO[j as AiJob]?.label ?? j).join(", ") : "None");

function assertAllowed(a: z.infer<typeof SET>, before: Awaited<ReturnType<typeof getAiUse>>, ctx: SuiteCtx) {
    const added = (a.ai_jobs ?? []).filter((j) => !before.ai_jobs.includes(j));
    const leadFacing = added.some((j) => (LEAD_FACING_JOBS as readonly string[]).includes(j)) || (a.knowledge_visibility === "shareable" && before.knowledge_visibility !== "shareable");
    if (leadFacing && !isAdmin(ctx)) throw new ToolRefused("Only workspace admins and owners can let a doc reach leads. Ask an admin to tag it for replies or booking.", "forbidden");
}

export const setDocAiUseTool: SuiteTool<z.infer<typeof SET>> = {
    name: "set_doc_ai_use", title: "AI use updated", tier: "T1", effect: "internal_write", minRole: "member", confirmLabel: "Apply", pendingTitle: "Change which AI reads this doc?",
    description: "Prepare a change to which AI jobs read a doc, its role, and whether its text may be said to leads. NOTHING changes: the person sees the change on a card and presses Apply, and you cannot apply it yourself. Tell them it is waiting for their confirmation. Never tag a doc for replies or booking unless the person asked for that.",
    schema: SET,
    confirm: () => "Changing which AI jobs read a doc changes what the AI says and does, so it needs your confirmation.",
    async preflight(a, ctx) {
        const before = await docs(() => getAiUse(ctx.workspaceId, actor(ctx), a.doc_id));
        assertAllowed(a, before, ctx);
        const title = (await docs(() => import("../../docs.service.js").then((m) => m.getDoc(ctx.workspaceId, actor(ctx), a.doc_id)))).doc.title || "Untitled";
        const details: { label: string; value: string }[] = [];
        if (a.doc_role !== undefined) details.push({ label: "Role", value: `${before.doc_role ?? "None"} to ${a.doc_role ?? "None"}` });
        if (a.ai_jobs !== undefined) details.push({ label: "Read by", value: `${jobsText(before.ai_jobs)} to ${jobsText(a.ai_jobs)}` });
        if (a.knowledge_visibility !== undefined) details.push({ label: "Visibility", value: `${before.knowledge_visibility} to ${a.knowledge_visibility}` });
        return { summary: `AI use of ${clip(title, 80)}`, entity: { type: "doc", id: a.doc_id, label: title }, openUrl: `/docs/${a.doc_id}`, details };
    },
    async run(a, ctx) {
        const before = await docs(() => getAiUse(ctx.workspaceId, actor(ctx), a.doc_id));
        assertAllowed(a, before, ctx);
        const after = await docs(() => setAiUse(ctx.workspaceId, actor(ctx), a.doc_id, { doc_role: a.doc_role, ai_jobs: a.ai_jobs, knowledge_visibility: a.knowledge_visibility }, ctx.log));
        return {
            result: { ok: true, doc_id: a.doc_id, doc_role: after.doc_role, ai_jobs: after.ai_jobs, knowledge_visibility: after.knowledge_visibility, changed: after.changed },
            action: {
                summary: `AI use of the doc changed: ${jobsText(after.ai_jobs)}`, entity: { type: "doc", id: a.doc_id }, openUrl: `/docs/${a.doc_id}`,
                undo: after.changed ? { type: "doc_ai_use_restore", doc_id: a.doc_id, before: { doc_role: before.doc_role, ai_jobs: before.ai_jobs, knowledge_visibility: before.knowledge_visibility }, expect: { doc_role: after.doc_role, ai_jobs: after.ai_jobs, knowledge_visibility: after.knowledge_visibility } } : null,
            },
        };
    },
};

const IMPORT = z.object({
    title: z.string().trim().min(1).max(200),
    text: z.string().min(20).max(30000).describe("The SOP text, as markdown or plain text, exactly as the person gave it"),
}).strict();

export const importSopFromTextTool: SuiteTool<z.infer<typeof IMPORT>> = {
    name: "import_sop_from_text", title: "SOP imported", tier: "T1", effect: "internal_write", minRole: "member",
    description: "Create a doc from SOP text the person gave you, marked as an SOP and readable by Pluto only (never by reply or booking jobs). Use it only when the person asked you to save text as an SOP. It does not change any setting.",
    schema: IMPORT,
    async run(a, ctx) {
        try {
            const out = await commitImport(ctx.workspaceId, actor(ctx), { type: "paste", text: a.text }, { title: a.title, doc_role: "sop", ai_jobs: ["copilot"] }, { r2: null, log: ctx.log });
            return {
                result: { ok: true, doc_id: out.doc.id, warnings: out.warnings, note: "The doc is marked SOP and read by Pluto only. The person can choose more jobs in the doc's AI use panel." },
                action: { summary: a.title, entity: { type: "doc", id: out.doc.id, label: a.title }, openUrl: `/docs/${out.doc.id}`, undo: { type: "doc_delete", doc_id: out.doc.id }, noActivity: true },
            };
        } catch (err) {
            if (err instanceof ImportError) throw new ToolRefused(err.message, err.code);
            throw asNotFound(err);
        }
    },
};

export const BRAIN_TOOLS: SuiteTool<any>[] = [setDocAiUseTool, importSopFromTextTool];
