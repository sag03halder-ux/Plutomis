/** Who may do what with the bot (decision D38): viewers read, campaign editors edit campaigns, admins edit the workspace bot, owners own the ceiling and the disclosure. */
import { forbidden } from "./errors.js";
import type { BotCtx, ConfigRef } from "./config-store.js";

export const isOwner = (ctx: BotCtx) => ctx.role === "owner";
export const isAdmin = (ctx: BotCtx) => ctx.role === "owner" || ctx.role === "admin";
export const canEditCampaign = (ctx: BotCtx) => ctx.role === "owner" || ctx.role === "admin" || ctx.role === "member";

/** Throws 403 unless the caller may edit this level of the bot (its settings, its knowledge sources and its items). */
export function assertCanEdit(ctx: BotCtx, ref: ConfigRef): void {
    if (ref.scope === "workspace") {
        if (!isAdmin(ctx)) throw forbidden("Only workspace admins and owners can change the workspace bot");
    } else if (!canEditCampaign(ctx)) {
        throw forbidden("Viewers cannot change a campaign bot");
    }
}
