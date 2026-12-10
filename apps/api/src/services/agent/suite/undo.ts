/**
 * Undo handlers for agent writes. Each one re-checks the world first: if the object changed after the agent's
 * write, the undo is refused instead of overwriting someone else's work. They call the same services as the UI,
 * as the person who pressed Undo.
 */
import { deleteComment, deleteTask, getTaskDetail, updateTask } from "../../tasks.service.js";
import { deleteDeal, getDeal, moveDeal } from "../../crm/deals.service.js";
import { getPerson, updatePerson } from "../../crm/people.service.js";
import { deleteDoc, restoreVersion } from "../../docs.service.js";
import { deleteMessage } from "../../comms.service.js";
import { getAiUse, setAiUse } from "../../docs-brain/ai-use.service.js";
import { archiveMemory } from "./memory.service.js";
import { ToolRefused, type SuiteCtx } from "./kit.js";
import { MEETING_NOTE_UNDO_HANDLERS } from "../../meeting-notes/actions/undo-handlers.js";
import { crmCtx } from "./tools-crm.js";
import { taskCtx } from "./tools-tasks.js";
import { memCtx } from "./tools-memory.js";
import { undoProfileRestore } from "./tools-profile.js";
import { unmarkAiCreated } from "../../copilot/ai-created.service.js";
import { realDb } from "../../business-profile/profile.service.js";
import { COPILOT_UNDO_HANDLERS } from "./tools-copilot-build.js";
import { PROACTIVE_UNDO_HANDLERS } from "./tools-proactive-steps.js";
import { BRAIN_UNDO_HANDLERS } from "../../brain-check/fixes.js";
import { PLAYBOOK_UNDO_HANDLERS } from "./tools-playbooks.js";
import { LEARNING_UNDO_HANDLERS } from "../../learning/appliers.js";
import { FLOW_UNDO_HANDLERS } from "./tools-copilot-flow.js";

type Plan = Record<string, any>;
const changedSince = () => new ToolRefused("That changed after the agent's edit, so it was not undone. Change it by hand if you want it back.", "changed_since");

export const UNDO_HANDLERS: Record<string, (ctx: SuiteCtx, plan: Plan) => Promise<void>> = {
    async task_delete(ctx, p) {
        await deleteTask(taskCtx(ctx), p.task_id);
    },
    async task_comment_delete(ctx, p) {
        await deleteComment(taskCtx(ctx), p.task_id, p.comment_id);
    },
    async task_restore(ctx, p) {
        const c = taskCtx(ctx);
        const t = (await getTaskDetail(c, p.task_id)).task as any;
        if (t.version !== p.expect_version) throw changedSince();
        const body: any = { version: t.version, ...p.set };
        if ("due_at" in p.set) body.due_at = p.set.due_at ? new Date(p.set.due_at) : null;
        await updateTask(c, p.task_id, body);
    },
    async person_restore(ctx, p) {
        const c = crmCtx(ctx);
        const now: any = await getPerson(c, p.person_id);
        for (const [k, v] of Object.entries(p.expect ?? {})) {
            const cur = k === "company_id" ? now.company?.id ?? null : now[k] ?? null;
            if (cur !== v) throw changedSince();
        }
        await updatePerson(c, p.person_id, p.set, ctx.log);
    },
    async deal_delete(ctx, p) {
        await deleteDeal(crmCtx(ctx), p.deal_id);
    },
    async deal_move_back(ctx, p) {
        const c = crmCtx(ctx);
        const d = await getDeal(c, p.deal_id);
        if (d.stage_id !== p.expect_stage_id) throw changedSince();
        await moveDeal(c, p.deal_id, { stage_id: p.from_stage_id }, ctx.log);
    },
    async doc_delete(ctx, p) {
        await deleteDoc(ctx.workspaceId, { userId: ctx.userId, role: ctx.role ?? null }, p.doc_id, ctx.log);
        await unmarkAiCreated(realDb, ctx.workspaceId, "doc", p.doc_id).catch(() => {});
    },
    async doc_restore(ctx, p) {
        await restoreVersion(ctx.workspaceId, { userId: ctx.userId, role: ctx.role ?? null }, p.doc_id, p.version_id, p.expect_version, ctx.log);
    },
    async doc_ai_use_restore(ctx, p) {
        const a = { userId: ctx.userId, role: ctx.role ?? null };
        const now = await getAiUse(ctx.workspaceId, a, p.doc_id);
        if (now.doc_role !== p.expect.doc_role || now.knowledge_visibility !== p.expect.knowledge_visibility || JSON.stringify(now.ai_jobs) !== JSON.stringify(p.expect.ai_jobs)) throw changedSince();
        await setAiUse(ctx.workspaceId, a, p.doc_id, { doc_role: p.before.doc_role, ai_jobs: p.before.ai_jobs, knowledge_visibility: p.before.knowledge_visibility }, ctx.log);
    },
    async message_delete(ctx, p) {
        await deleteMessage({ workspaceId: ctx.workspaceId, userId: ctx.userId, role: ctx.role ?? null, log: ctx.log }, p.conversation_id, p.message_id);
    },
    async memory_archive(ctx, p) {
        await archiveMemory(memCtx(ctx), p.memory_id, true);
    },
    async profile_restore(ctx, p) {
        await undoProfileRestore(ctx, p);
    },
};

Object.assign(UNDO_HANDLERS, MEETING_NOTE_UNDO_HANDLERS);
Object.assign(UNDO_HANDLERS, COPILOT_UNDO_HANDLERS);
Object.assign(UNDO_HANDLERS, BRAIN_UNDO_HANDLERS);
Object.assign(UNDO_HANDLERS, PROACTIVE_UNDO_HANDLERS);
Object.assign(UNDO_HANDLERS, PLAYBOOK_UNDO_HANDLERS);
Object.assign(UNDO_HANDLERS, LEARNING_UNDO_HANDLERS);
Object.assign(UNDO_HANDLERS, FLOW_UNDO_HANDLERS);
