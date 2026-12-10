/** The template library: six lifecycle playbooks. Enabling one copies it into the workspace as a DRAFT the user edits and switches on. Admins and owners. */
import { PLAYBOOK_TEMPLATES, templateByKey, type TemplateDef } from "../../lib/playbook-templates.js";
import { TRIGGER_INFO, describeAction, describeDelay, ruleInputSchema, type RuleInput } from "../../lib/playbooks.js";
import { PlaybookError, notFound, requireAdmin, type PbCtx } from "./common.js";
import { createPlaybookFromInput } from "./store.service.js";
import { query } from "@plutomis/db";

const toRule = (r: TemplateDef["rules"][number]): RuleInput => ruleInputSchema.parse({ ...r, autonomy: "suggest", enabled: true });

export async function listTemplates(ctx: PbCtx) {
    const used = (await query(`SELECT template_key, COUNT(*) AS n FROM playbooks WHERE workspace_id = ? AND source = 'template' AND template_key IS NOT NULL GROUP BY template_key`, [ctx.workspaceId])) as any[];
    const count = new Map(used.map((u) => [String(u.template_key), Number(u.n)]));
    return PLAYBOOK_TEMPLATES.map((t) => ({
        key: t.key, name: t.name, summary: t.summary, when: t.when, enabled_count: count.get(t.key) ?? 0,
        rules: t.rules.map((r) => {
            const rule = toRule(r);
            return { title: rule.title, trigger_label: TRIGGER_INFO[rule.trigger].label, timing: describeDelay(rule.trigger, rule.delay_minutes), actions: rule.actions.map(describeAction) };
        }),
    }));
}

export async function enableTemplate(ctx: PbCtx, key: string, name?: string) {
    requireAdmin(ctx, "add playbooks from the library");
    const t = templateByKey(key);
    if (!t) throw notFound("Template");
    if (name !== undefined && (name.trim().length === 0 || name.length > 120)) throw new PlaybookError(400, "invalid_request", "Give the playbook a name of up to 120 characters", { violations: [{ field: "name", message: "Give the playbook a name of up to 120 characters" }] });
    return createPlaybookFromInput(ctx, { name: name?.trim() || t.name, description: t.summary, scope: { type: "workspace" }, rules: t.rules.map(toRule) }, { source: "template", template_key: t.key });
}
