/**
 * Running saved funnels and drafts (phase F4): the glue between the saved funnel store and the engine.
 *
 *   runSavedFunnel   a funnel the caller can see, at its current version or a named one. Its OWN references (rules, default scope)
 *                    that were deleted since are a 409 `funnel_reference_missing` (the funnel exists, something it points at does not);
 *                    ids the REQUEST names that are foreign or missing stay the shared 404.
 *   previewDraft     an unsaved definition from the builder: validated, every id looked up in the workspace (404 when foreign), run
 *                    with the same engine, nothing stored.
 */
import { CrmError, type CrmContext } from "../crm/common.js";
import { runDefinition, type CustomFunnelResult, type CustomRunInput } from "./custom-funnel.service.js";
import { definitionSchema, normalizeDefinition, type Definition } from "./definition.js";
import { assertRefs, loadDefinition } from "./saved.service.js";
import { resolveRefs } from "./rules.js";
import { allRules } from "./custom-chain.js";

export type SavedRunInput = CustomRunInput & { version?: number };

export async function runSavedFunnel(ctx: CrmContext, id: string, input: SavedRunInput, now = new Date()): Promise<CustomFunnelResult> {
    const { funnel, definition, version } = await loadDefinition(ctx, id, input.version);
    try {
        await assertRefs(ctx, definition);
    } catch (err) {
        if (err instanceof CrmError && err.status === 404) {
            throw new CrmError(409, "funnel_reference_missing", "A rule or the default scope of this funnel refers to a campaign, lead sheet, tag or deal stage that no longer exists. Edit the funnel to fix it.");
        }
        throw err;
    }
    const refs = await resolveRefs(ctx.workspaceId, allRules(definition));
    const { version: _v, ...rest } = input;
    void _v;
    return runDefinition(ctx, definition, refs, { id: funnel.id, name: funnel.name, version }, rest, now);
}

export async function previewDraft(ctx: CrmContext, draft: Definition, input: CustomRunInput, now = new Date()): Promise<CustomFunnelResult> {
    const definition = normalizeDefinition(definitionSchema.parse(draft));
    await assertRefs(ctx, definition);
    const refs = await resolveRefs(ctx.workspaceId, allRules(definition));
    return runDefinition(ctx, definition, refs, { id: null, name: "Draft", version: null }, input, now);
}
