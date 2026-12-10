/**
 * Undo handlers for the actions a person approved from meeting notes (registered in agent/suite/undo.ts next to the others). Same rules as there:
 * check the world first, refuse when it changed, and call the same services as the UI as the person who pressed Undo.
 */
import { cancelBooking } from "../../booking/bookings.service.js";
import { revokeBookingLink } from "../../booking/links.service.js";
import { deleteItem } from "../../bot/knowledge.service.js";
import { rejectDraft } from "../../bot/drafts.service.js";
import { getDeal, updateDeal } from "../../crm/deals.service.js";
import { rejectSuggestion } from "../../docs.service.js";
import { deleteDraft } from "../../inbox/email/threads.service.js";
import { ToolRefused, type SuiteCtx } from "../../agent/suite/kit.js";
import { crmCtx } from "../../agent/suite/tools-crm.js";

type Plan = Record<string, any>;
const role = (c: SuiteCtx) => String(c.role ?? "viewer");
const changed = () => new ToolRefused("That changed after it was made, so it was not undone. Change it by hand if you want it back.", "changed_since");

export const MEETING_NOTE_UNDO_HANDLERS: Record<string, (ctx: SuiteCtx, plan: Plan) => Promise<void>> = {
    async email_draft_delete(ctx, p) {
        await deleteDraft({ workspaceId: ctx.workspaceId, userId: ctx.userId, role: role(ctx), log: ctx.log }, p.draft_id);
    },
    async bot_draft_reject(ctx, p) {
        await rejectDraft({ workspaceId: ctx.workspaceId, userId: ctx.userId, role: role(ctx), log: ctx.log }, p.draft_id, "Undone from the meeting notes");
    },
    async booking_cancel(ctx, p) {
        await cancelBooking(ctx.workspaceId, p.booking_id, { reason: "Undone from the meeting notes", cancelledBy: "host", notifyAttendee: true, actor: { type: "user", id: ctx.userId } });
    },
    async booking_link_revoke(ctx, p) {
        await revokeBookingLink(ctx.workspaceId, p.link_id);
    },
    async doc_suggestion_reject(ctx, p) {
        await rejectSuggestion(ctx.workspaceId, { userId: ctx.userId, role: role(ctx) }, p.doc_id, p.suggestion_id);
    },
    async knowledge_item_delete(ctx, p) {
        await deleteItem({ workspaceId: ctx.workspaceId, userId: ctx.userId, role: role(ctx), log: ctx.log }, p.campaign_id ?? null, p.item_id);
    },
    async deal_expected_close_restore(ctx, p) {
        const c = crmCtx(ctx);
        const d = await getDeal(c, p.deal_id);
        const now = d.expected_close ? String(d.expected_close).slice(0, 10) : null;
        if (now !== p.expect) throw changed();
        await updateDeal(c, p.deal_id, { expected_close: p.previous ?? null }, ctx.log);
    },
};
