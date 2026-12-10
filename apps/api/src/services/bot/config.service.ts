/**
 * Bot configuration service (stage B1a): drafts, publishing, immutable versions, restore, and the effective config.
 *
 * Rules every function here follows:
 *  - the workspace comes from the verified request; every statement is scoped by workspace_id; a campaign id that is
 *    missing or in another workspace is the same 404;
 *  - roles: viewers read only; campaign editors (member and above) set campaign values at or below the autonomy
 *    ceiling; admins edit the workspace bot; only owners raise the ceiling or change the disclosure text;
 *  - drafts are editable, Publish writes an immutable bot_config_versions row, Restore copies a version into the draft
 *    and publishes nothing; versions are only ever inserted, and every read checks the stored hash;
 *  - activity events and notifications come after the write and never fail it; the actor is never notified.
 */
import { createHash, randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import {
    ASSIST_NOTE, AUTOPILOT_GATE_NOTE, SELECTABLE_AUTONOMY_LEVELS, autonomyRank, buildSettingsPatchSchema, canonicalSettingsJson, completeWorkspaceSettings,
    crossFieldViolations, defaultWorkspaceSettings, effectiveHash, effectiveValues, emptySettings, hashSettings, resolveEffectiveConfig,
    resolveKnowledgeSet, LEGACY_GOAL_MAP, type BotSettings, type EffectiveFields, type EffectiveSource, type LegacyCampaignSettings,
    type SourceRow, SETTINGS_KEYS, CAMPAIGN_ONLY_FIELDS, WORKSPACE_ONLY_FIELDS,
} from "../../lib/bot-config.js";
import { suggestQualificationQuestions } from "../../lib/business-profile.js";
import { loadProfileTier } from "./profile-tier.js";
import { zodViolations, type Violation } from "../../lib/limits-zod.js";
import { listWorkspaceMembers } from "../../lib/workspace-role.js";
import { recordActivity } from "../activity.service.js";
import { notify } from "../notify.service.js";
import { BotError, forbidden, invalid, invalidMany, notFound } from "./errors.js";
import {
    createConfigRow, getConfigRow, requireCampaign, rowToSettings, viewOf, writeDraft,
    type BotCtx, type CampaignRow, type ConfigRef, type ConfigRow, type ConfigView,
} from "./config-store.js";
import { describeSources, loadConfigSources } from "./knowledge.service.js";
import { applyTagSources, loadTagSources } from "./tag-sources.js";
import { assertCanEdit, isAdmin, isOwner } from "./roles.js";
import { selectableLevelsFor } from "./autonomy/autopilot-flag.js";

export { assertCanEdit };
export type { BotCtx, ConfigRef, ConfigView };

const NOTE_MAX = 500;

// ---------------------------------------------------------------------------
// Roles
// ---------------------------------------------------------------------------

/** The owner-only parts of a workspace change: raising the ceiling and changing the disclosure text. */
function assertOwnerRules(ctx: BotCtx, current: BotSettings, next: BotSettings): void {
    if (isOwner(ctx)) return;
    if (next.disclosure_text !== current.disclosure_text) throw forbidden("Only the workspace owner can change the disclosure text");
    const from = current.autonomy_ceiling ?? "suggest";
    const to = next.autonomy_ceiling ?? "suggest";
    if (autonomyRank(to) > autonomyRank(from)) throw forbidden("Only the workspace owner can raise the autonomy ceiling");
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

const refOf = (campaignId: string | null): ConfigRef => (campaignId ? { scope: "campaign", campaignId } : { scope: "workspace", campaignId: null });

export async function getConfig(ctx: BotCtx, campaignId: string | null): Promise<ConfigView> {
    if (campaignId) await requireCampaign(ctx.workspaceId, campaignId);
    const ref = refOf(campaignId);
    return viewOf(await getConfigRow(ctx.workspaceId, ref), ref);
}

// ---------------------------------------------------------------------------
// Writing the draft
// ---------------------------------------------------------------------------

function patchViolations(patch: unknown): { patch: Partial<BotSettings> } {
    const parsed = buildSettingsPatchSchema().safeParse(patch ?? {});
    if (!parsed.success) throw invalidMany(zodViolations(parsed.error));
    return { patch: parsed.data as Partial<BotSettings> };
}

function mergePatch(current: BotSettings, patch: Partial<BotSettings>, scope: "workspace" | "campaign"): BotSettings {
    const next: BotSettings = { ...current };
    for (const key of Object.keys(patch) as (keyof BotSettings)[]) {
        const value = patch[key];
        if (value === undefined) continue;
        if (key === "caps" && value && current.caps) (next as any).caps = { ...current.caps, ...(value as object) };
        else if (key === "autopilot" && value && current.autopilot) (next as any).autopilot = { ...current.autopilot, ...(value as object) };
        else (next as any)[key] = value;
    }
    return scope === "workspace" ? completeWorkspaceSettings(next) : next;
}

/**
 * Off, Suggest and Assist are always selectable; Autopilot whenever its engine exists for the workspace (the BOT_AUTOPILOT switch). Since 2026-11-09
 * the safety checks are the platform's job, never the customer's: choosing a level is never refused for them. The platform runs the built-in suite
 * by itself in the background (autonomy/safety-check.service.ts), and until it passes on the live configuration the runtime keeps every reply a
 * draft (autonomy/effective-autonomy.ts). The ceiling (an owner's permission rule) still applies.
 */
async function assertLevelsSelectable(workspaceId: string, campaignId: string | null, level: string | null | undefined): Promise<void> {
    if (!level || level === "off" || level === "suggest" || level === "assist") return;
    const { autopilotBlockMessage, autopilotEngineReady } = await import("./autopilot-gate.js");
    if (autopilotEngineReady(workspaceId)) return;
    throw invalid("autonomy_level", `autonomy_level: ${await autopilotBlockMessage(workspaceId, campaignId)}`);
}

/** What a client may send back unchanged from a GET: a campaign-only field at its workspace value, a workspace-only field at its campaign value. */
const NEUTRAL_AT_WORKSPACE: Record<string, unknown> = { mode: "own", knowledge_mode: null, qualification_mode: null };
const NEUTRAL_AT_CAMPAIGN: Record<string, unknown> = { autonomy_ceiling: null };
function dropNeutral(patch: Partial<BotSettings>, neutral: Record<string, unknown>): void {
    for (const [key, value] of Object.entries(neutral)) {
        if (key in patch && (patch as any)[key] === value) delete (patch as any)[key];
    }
}

function staleError(view: ConfigView): BotError {
    return new BotError(409, "stale", "This bot was changed by someone else. Reload to see the latest version.", { data: { config: view } });
}

/** Kept for callers that still send the old acknowledgement (it is ignored: turning the disclosure on or off needs no confirmation). */
export type PutOptions = { acknowledgeDisclosureOff?: boolean };

/**
 * The disclosure switch is the user's decision (the line is off unless someone turns it on): only an owner or admin may change it, in either
 * direction, and every change is recorded (who, when). Returns true when the mode changed.
 */
function assertDisclosureChangeAllowed(ctx: BotCtx, current: BotSettings, next: BotSettings): boolean {
    if (next.disclosure_mode === current.disclosure_mode) return false;
    if (!isAdmin(ctx)) throw forbidden("Only workspace owners and admins can change whether messages say an AI helps");
    return true;
}

/** Stores who changed the disclosure mode and when, and writes an activity event. The version published later copies both. Never throws. */
async function recordDisclosureChange(ctx: BotCtx, ref: ConfigRef, rowId: string, from: string | null, to: string | null): Promise<void> {
    try {
        await execute(`UPDATE bot_configs SET disclosure_mode_by = ?, disclosure_mode_at = NOW(3) WHERE id = ? AND workspace_id = ?`, [ctx.userId, rowId, ctx.workspaceId]);
        const entity = ref.scope === "campaign" ? ({ type: "campaign", id: ref.campaignId! } as const) : ({ type: "user", id: ctx.userId } as const);
        await recordActivity(null, {
            workspace_id: ctx.workspaceId, actor_type: "user", actor_id: ctx.userId, entity, action: "updated",
            payload: { event: "bot_disclosure_mode_changed", scope: ref.scope, from, to },
            source: "bot_config", source_ref: `${rowId}:disclosure:${Date.now()}`,
        });
    } catch (err: any) {
        ctx.log?.warn?.({ err: err?.message }, "[BOT_CONFIG] disclosure change not recorded");
    }
}

export async function putWorkspaceConfig(ctx: BotCtx, rawPatch: unknown, revision?: number | null, _options: PutOptions = {}): Promise<ConfigView & { adjusted: string[] }> {
    const ref = refOf(null);
    assertCanEdit(ctx, ref);
    const { patch } = patchViolations(rawPatch);
    dropNeutral(patch, NEUTRAL_AT_WORKSPACE);
    const misplaced = CAMPAIGN_ONLY_FIELDS.filter((f) => (patch as any)[f] !== undefined);
    if (misplaced.length > 0) throw invalidMany(misplaced.map((f) => ({ field: f, message: `${f} is a campaign setting` })));
    await assertLevelsSelectable(ctx.workspaceId, null, patch.autonomy_level);

    const row = await getConfigRow(ctx.workspaceId, ref);
    if (row && revision !== undefined && revision !== null && Number(row.revision) !== revision) throw staleError(viewOf(row, ref));
    const current = row ? completeWorkspaceSettings(rowToSettings(row)) : defaultWorkspaceSettings();

    // A null at workspace level resets the field to its default (completeWorkspaceSettings fills it in).
    let next = mergePatch(current, patch, "workspace");

    // Lowering the ceiling applies at once: a working level above the new ceiling comes down with it, unless this same
    // request set the level explicitly (that conflict is reported).
    const adjusted: string[] = [];
    if (next.autonomy_ceiling && next.autonomy_level && autonomyRank(next.autonomy_level) > autonomyRank(next.autonomy_ceiling) && patch.autonomy_level === undefined) {
        next = { ...next, autonomy_level: next.autonomy_ceiling };
        adjusted.push("autonomy_level");
    }
    // The owner choosing a working level above the ceiling raises the ceiling with it (only the owner may raise it; for anyone else the
    // ceiling stays and the cross-field check below reports the conflict), so a new workspace's owner can switch on Assist or Autopilot in one step.
    if (isOwner(ctx) && patch.autonomy_level && patch.autonomy_ceiling === undefined && next.autonomy_ceiling && autonomyRank(patch.autonomy_level) > autonomyRank(next.autonomy_ceiling)) {
        next = { ...next, autonomy_ceiling: patch.autonomy_level };
        adjusted.push("autonomy_ceiling");
    }
    const problems = crossFieldViolations(next, "workspace");
    if (problems.length > 0) throw invalidMany(problems);
    assertOwnerRules(ctx, current, next);
    const disclosureChanged = assertDisclosureChangeAllowed(ctx, current, next);

    let saved: ConfigRow;
    if (!row) saved = await createConfigRow(ctx, ref, next);
    else {
        if (hashSettings(next) !== hashSettings(current) || next.disclosure_mode !== current.disclosure_mode || next.persona_mode !== current.persona_mode) await writeDraft(ctx, row, next);
        saved = (await getConfigRow(ctx.workspaceId, ref))!;
    }
    if (disclosureChanged) await recordDisclosureChange(ctx, ref, saved.id, current.disclosure_mode, next.disclosure_mode);
    return { ...viewOf((await getConfigRow(ctx.workspaceId, ref)) ?? saved, ref), adjusted };
}

export async function putCampaignConfig(ctx: BotCtx, campaignId: string, rawPatch: unknown, revision?: number | null, _options: PutOptions = {}): Promise<ConfigView> {
    const ref = refOf(campaignId);
    assertCanEdit(ctx, ref);
    await requireCampaign(ctx.workspaceId, campaignId);
    const { patch } = patchViolations(rawPatch);
    dropNeutral(patch, NEUTRAL_AT_CAMPAIGN);
    const misplaced = WORKSPACE_ONLY_FIELDS.filter((f) => (patch as any)[f] !== undefined);
    if (misplaced.length > 0) throw invalidMany(misplaced.map((f) => ({ field: f, message: `${f} is set for the whole workspace` })));
    await assertLevelsSelectable(ctx.workspaceId, campaignId, patch.autonomy_level);

    const row = await getConfigRow(ctx.workspaceId, ref);
    if (row && revision !== undefined && revision !== null && Number(row.revision) !== revision) throw staleError(viewOf(row, ref));
    const current = row ? rowToSettings(row) : emptySettings();
    let next = mergePatch(current, patch, "campaign");

    // A campaign can choose a working level at or below the workspace ceiling, never above it.
    if (patch.autonomy_level) {
        const wsRow = await getConfigRow(ctx.workspaceId, refOf(null));
        const ceiling = completeWorkspaceSettings(wsRow ? rowToSettings(wsRow) : null).autonomy_ceiling ?? "suggest";
        if (autonomyRank(patch.autonomy_level) > autonomyRank(ceiling)) {
            throw invalid("autonomy_level", `autonomy_level: cannot be above the workspace autonomy ceiling (${ceiling})`);
        }
    }
    // Switching to its own bot gives the campaign its own knowledge set unless it already chose a mode.
    if (next.mode === "own" && next.knowledge_mode === null) next = { ...next, knowledge_mode: "replace" };
    const problems = crossFieldViolations(next, "campaign");
    if (problems.length > 0) throw invalidMany(problems);
    const disclosureChanged = assertDisclosureChangeAllowed(ctx, current, next);

    let saved: ConfigRow;
    if (!row) saved = await createConfigRow(ctx, ref, next);
    else {
        if (hashSettings(next) !== hashSettings(current) || next.disclosure_mode !== current.disclosure_mode || next.persona_mode !== current.persona_mode) await writeDraft(ctx, row, next);
        saved = (await getConfigRow(ctx.workspaceId, ref))!;
    }
    if (disclosureChanged) await recordDisclosureChange(ctx, ref, saved.id, current.disclosure_mode, next.disclosure_mode);
    return viewOf((await getConfigRow(ctx.workspaceId, ref)) ?? saved, ref);
}

// ---------------------------------------------------------------------------
// Versions
// ---------------------------------------------------------------------------

export type VersionSummary = {
    version: number;
    hash: string;
    note: string | null;
    published_by: string | null;
    published_at: string | null;
    restored_from_version: number | null;
    is_current: boolean;
    /** who last changed the disclosure mode of this bot before the version was published, and when (null: never changed) */
    disclosure_mode_by: string | null;
    disclosure_mode_at: string | null;
};

const iso = (d: unknown) => (d ? new Date(d as any).toISOString() : null);

async function configRowOrThrow(ctx: BotCtx, ref: ConfigRef): Promise<ConfigRow> {
    if (ref.scope === "campaign") await requireCampaign(ctx.workspaceId, ref.campaignId!);
    const row = await getConfigRow(ctx.workspaceId, ref);
    if (!row) throw notFound("Bot configuration");
    return row;
}

function versionSummary(r: any, currentVersion: number | null): VersionSummary {
    return {
        disclosure_mode_by: r.disclosure_mode_by ?? null,
        disclosure_mode_at: iso(r.disclosure_mode_at),
        version: Number(r.version),
        hash: r.hash,
        note: r.note ?? null,
        published_by: r.published_by ?? null,
        published_at: iso(r.published_at),
        restored_from_version: r.restored_from_version === null || r.restored_from_version === undefined ? null : Number(r.restored_from_version),
        is_current: currentVersion !== null && Number(r.version) === currentVersion,
    };
}

export async function listVersions(ctx: BotCtx, campaignId: string | null): Promise<{ versions: VersionSummary[] }> {
    const ref = refOf(campaignId);
    if (campaignId) await requireCampaign(ctx.workspaceId, campaignId);
    const row = await getConfigRow(ctx.workspaceId, ref);
    if (!row) return { versions: [] };
    const rows = (await query(
        `SELECT version, hash, note, published_by, published_at, restored_from_version, disclosure_mode_by, disclosure_mode_at FROM bot_config_versions
          WHERE workspace_id = ? AND config_id = ? ORDER BY version DESC LIMIT 100`,
        [ctx.workspaceId, row.id],
    )) as any[];
    const current = row.published_version === null ? null : Number(row.published_version);
    return { versions: rows.map((r) => versionSummary(r, current)) };
}

/** A stored version with its settings. `integrity_ok` is false if the stored text no longer matches its hash. */
export async function getVersion(ctx: BotCtx, campaignId: string | null, version: number): Promise<VersionSummary & { settings: BotSettings; integrity_ok: boolean }> {
    const ref = refOf(campaignId);
    const row = await configRowOrThrow(ctx, ref);
    const r = (await queryOne<any>(
        `SELECT * FROM bot_config_versions WHERE workspace_id = ? AND config_id = ? AND version = ? LIMIT 1`,
        [ctx.workspaceId, row.id, version],
    )) as any;
    if (!r) throw notFound("Version");
    const settings = parseStoredSettings(r.settings_json);
    const integrity = createHash("sha256").update(String(r.settings_json)).digest("hex") === r.hash;
    return { ...versionSummary(r, row.published_version === null ? null : Number(row.published_version)), settings, integrity_ok: integrity };
}

function parseStoredSettings(json: unknown): BotSettings {
    const s = emptySettings();
    try {
        const parsed = typeof json === "string" ? JSON.parse(json) : json;
        for (const key of SETTINGS_KEYS) if (parsed && (parsed as any)[key] !== undefined) (s as any)[key] = (parsed as any)[key];
    } catch {
        /* an unreadable snapshot reads as empty; integrity_ok reports it */
    }
    return s;
}

export async function publishConfig(
    ctx: BotCtx,
    campaignId: string | null,
    input: { note?: string | null; restored_from_version?: number | null } = {},
): Promise<{ version: number; config: ConfigView }> {
    const ref = refOf(campaignId);
    assertCanEdit(ctx, ref);
    const note = input.note === null || input.note === undefined ? null : String(input.note).trim().slice(0, NOTE_MAX) || null;
    if (campaignId) await requireCampaign(ctx.workspaceId, campaignId);

    let row = await getConfigRow(ctx.workspaceId, ref);
    if (!row) {
        if (ref.scope === "campaign") throw new BotError(409, "no_changes", "This campaign has no bot settings of its own yet");
        row = await createConfigRow(ctx, ref, defaultWorkspaceSettings());
    }
    const settings = ref.scope === "workspace" ? completeWorkspaceSettings(rowToSettings(row)) : rowToSettings(row);
    const problems = crossFieldViolations(settings, ref.scope);
    if (problems.length > 0) throw invalidMany(problems);
    await assertLevelsSelectable(ctx.workspaceId, campaignId, settings.autonomy_level);

    const json = canonicalSettingsJson(settings);
    const hash = createHash("sha256").update(json).digest("hex");
    if (row.published_hash === hash) throw new BotError(409, "no_changes", "There are no changes to save");

    let restoredFrom: number | null = null;
    if (input.restored_from_version) {
        const exists = await queryOne<any>("SELECT version FROM bot_config_versions WHERE workspace_id = ? AND config_id = ? AND version = ?", [ctx.workspaceId, row.id, input.restored_from_version]);
        if (!exists) throw notFound("Version");
        restoredFrom = input.restored_from_version;
    }

    let version = 0;
    for (let attempt = 0; attempt < 3 && !version; attempt++) {
        const max = (await queryOne<any>("SELECT COALESCE(MAX(version), 0) AS v FROM bot_config_versions WHERE config_id = ? AND workspace_id = ?", [row.id, ctx.workspaceId])) as any;
        const candidate = Number(max?.v ?? 0) + 1;
        const res = (await execute(
            `INSERT IGNORE INTO bot_config_versions (id, workspace_id, config_id, scope, campaign_id, version, settings_json, hash, note, published_by, restored_from_version, disclosure_mode_by, disclosure_mode_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [randomUUID(), ctx.workspaceId, row.id, ref.scope, ref.campaignId, candidate, json, hash, note, ctx.userId, restoredFrom, (row as any).disclosure_mode_by ?? null, (row as any).disclosure_mode_at ?? null],
        )) as any;
        if (Number(res?.affectedRows ?? 0) > 0) version = candidate;
    }
    if (!version) throw new BotError(409, "conflict", "Someone else was saving this bot at the same time. Try again.");
    await execute(
        `UPDATE bot_configs SET status = 'published', published_version = ?, published_hash = ?, updated_by = ? WHERE id = ? AND workspace_id = ?`,
        [version, hash, ctx.userId, row.id, ctx.workspaceId],
    );

    await afterPublish(ctx, ref, row, version, note);
    // the platform's own safety check of the configuration that just went live: in the background, never charged, never shown as a test
    try {
        const { afterGoLive } = await import("./autonomy/safety-check.service.js");
        void afterGoLive(ctx.workspaceId, campaignId, ctx.log);
    } catch (err: any) {
        ctx.log?.warn?.({ err: err?.message }, "[BOT_CONFIG] safety check not queued (the hourly sweep retries)");
    }
    return { version, config: viewOf(await getConfigRow(ctx.workspaceId, ref), ref) };
}

/** Activity event and notifications. Never throws: a failure here must not undo a publish. */
async function afterPublish(ctx: BotCtx, ref: ConfigRef, row: ConfigRow, version: number, note: string | null): Promise<void> {
    try {
        const entity = ref.scope === "campaign" ? ({ type: "campaign", id: ref.campaignId! } as const) : ({ type: "user", id: ctx.userId } as const);
        await recordActivity(null, {
            workspace_id: ctx.workspaceId,
            actor_type: "user",
            actor_id: ctx.userId,
            entity,
            action: "updated",
            payload: { event: "bot_config_published", scope: ref.scope, version, note },
            source: "bot_config",
            source_ref: `${row.id}:v${version}`,
        });
    } catch (err: any) {
        ctx.log?.warn?.({ err: err?.message }, "[BOT_CONFIG] activity event failed");
    }
    try {
        const members = await listWorkspaceMembers(null, ctx.workspaceId);
        const recipients = new Set(members.filter((m) => m.role === "owner" || m.role === "admin").map((m) => m.user_id));
        let title = "Workspace bot updated";
        let url = "/bot";
        if (ref.scope === "campaign") {
            const campaign = await requireCampaign(ctx.workspaceId, ref.campaignId!);
            if (campaign.user_id && members.some((m) => m.user_id === campaign.user_id)) recipients.add(campaign.user_id);
            title = `Bot updated for ${campaign.name}`;
            url = `/campaigndetails?id=${ref.campaignId}/bot`;
        }
        recipients.delete(ctx.userId);
        for (const userId of recipients) {
            await notify(null, {
                workspace_id: ctx.workspaceId,
                user_id: userId,
                type: "bot_config_published",
                title,
                body: `The new settings are live (version ${version})${note ? `: ${note}` : ""}.`,
                entity_type: ref.scope === "campaign" ? "campaign" : null,
                entity_id: ref.scope === "campaign" ? ref.campaignId : null,
                action_url: url,
            }, ctx.log);
        }
    } catch (err: any) {
        ctx.log?.warn?.({ err: err?.message }, "[BOT_CONFIG] notifications failed");
    }
}

/** Copies a published version back into the draft. Publishes nothing and leaves the knowledge sources alone. */
export async function restoreVersion(ctx: BotCtx, campaignId: string | null, version: number): Promise<{ config: ConfigView; restored_from_version: number }> {
    const ref = refOf(campaignId);
    assertCanEdit(ctx, ref);
    const stored = await getVersion(ctx, campaignId, version);
    if (!stored.integrity_ok) throw new BotError(409, "integrity_failed", "This version no longer matches its stored hash and cannot be restored");
    const row = await configRowOrThrow(ctx, ref);
    const current = ref.scope === "workspace" ? completeWorkspaceSettings(rowToSettings(row)) : rowToSettings(row);
    let next = ref.scope === "workspace" ? completeWorkspaceSettings(stored.settings) : stored.settings;
    if (ref.scope === "workspace") assertOwnerRules(ctx, current, next);
    else if (next.autonomy_level) {
        // The ceiling may have been lowered since: a restored level above it comes down to it.
        const wsRow = await getConfigRow(ctx.workspaceId, refOf(null));
        const ceiling = completeWorkspaceSettings(wsRow ? rowToSettings(wsRow) : null).autonomy_ceiling ?? "suggest";
        if (autonomyRank(next.autonomy_level) > autonomyRank(ceiling)) next = { ...next, autonomy_level: ceiling };
    }
    if (hashSettings(next) !== hashSettings(current)) await writeDraft(ctx, row, next);
    return { config: viewOf((await getConfigRow(ctx.workspaceId, ref))!, ref), restored_from_version: version };
}

// ---------------------------------------------------------------------------
// Effective config
// ---------------------------------------------------------------------------

export function legacyOf(campaign: CampaignRow): LegacyCampaignSettings {
    const goal = campaign.ai_conversation_goal ?? null;
    return {
        live_loop_enabled: campaign.enable_ai_conversation === 1 || campaign.enable_ai_conversation === true || campaign.enable_ai_conversation === "1",
        goal,
        goal_mapped: goal ? LEGACY_GOAL_MAP[goal] ?? null : null,
        max_exchanges: campaign.ai_conversation_max_exchanges === null || campaign.ai_conversation_max_exchanges === undefined ? null : Number(campaign.ai_conversation_max_exchanges),
        instructions: campaign.ai_conversation_system_instructions ?? null,
        sop_document_id: campaign.ai_conversation_sop_document_id || null,
    };
}

export type ConfigState = "draft" | "published";

/** The settings of a row as of `use`: the draft columns, or the published snapshot (null when never published). */
async function settingsFor(workspaceId: string, row: ConfigRow | null, use: ConfigState): Promise<{ settings: BotSettings | null; published_version: number | null; status: string | null }> {
    if (!row) return { settings: null, published_version: null, status: null };
    if (use === "draft") return { settings: rowToSettings(row), published_version: row.published_version === null ? null : Number(row.published_version), status: row.status };
    if (row.published_version === null) return { settings: null, published_version: null, status: row.status };
    const v = (await queryOne<any>("SELECT settings_json FROM bot_config_versions WHERE workspace_id = ? AND config_id = ? AND version = ?", [workspaceId, row.id, row.published_version])) as any;
    return { settings: v ? parseStoredSettings(v.settings_json) : null, published_version: Number(row.published_version), status: row.status };
}

export type LoadedEffective = {
    fields: EffectiveFields;
    sources: EffectiveSource[];
    legacy: LegacyCampaignSettings | null;
    based_on: ConfigState;
    workspace: { published_version: number | null; exists: boolean };
    campaign: { published_version: number | null; exists: boolean; mode: "inherit" | "own" } | null;
    campaign_name: string | null;
};

/**
 * Resolves the effective configuration and the knowledge source set for the workspace (campaignId null) or a campaign.
 * `use` picks the draft (what the editor shows) or the published versions (what a live conversation uses). Knowledge
 * sources are live in both: they change through their own rows, not through config versions.
 */
/**
 * The published version a scope's live bot runs on. A campaign with no published bot of its own (no campaign row, or only an unpublished draft)
 * runs on the workspace's published bot, so that is its live version; the gates and the automatic safety check read it from here, and the test
 * itself still runs on the campaign's own effective configuration (its own hash). 2026-11-17: campaigns that inherited the workspace bot could
 * never pass the Autopilot gate ("Publish the bot first") and were never checked.
 */
export function liveVersionOf(loaded: { workspace: { published_version: number | null }; campaign: { published_version: number | null } | null }, campaignId: string | null): number | null {
    if (!campaignId) return loaded.workspace.published_version ?? null;
    return loaded.campaign?.published_version ?? loaded.workspace.published_version ?? null;
}

export async function loadEffective(workspaceId: string, campaignId: string | null, use: ConfigState, opts: { senderUserId?: string | null } = {}): Promise<LoadedEffective> {
    const wsRef = refOf(null);
    const wsRow = await getConfigRow(workspaceId, wsRef);
    const ws = await settingsFor(workspaceId, wsRow, use);

    let campaignRow: ConfigRow | null = null;
    let campaignSettings: BotSettings | null = null;
    let campaign: CampaignRow | null = null;
    let campInfo: LoadedEffective["campaign"] = null;
    if (campaignId) {
        campaign = await requireCampaign(workspaceId, campaignId);
        campaignRow = await getConfigRow(workspaceId, refOf(campaignId));
        const c = await settingsFor(workspaceId, campaignRow, use);
        campaignSettings = c.settings ?? emptySettings();
        campInfo = { published_version: c.published_version, exists: Boolean(campaignRow), mode: campaignSettings.mode };
    }
    const legacy = campaign ? legacyOf(campaign) : null;
    // the Business Profile tier: the sender's own voice (the workspace default without one), the ICP segments and the red lines
    const profile = await loadProfileTier(workspaceId, opts.senderUserId ?? null);
    const fields = resolveEffectiveConfig({
        workspace: ws.settings,
        campaign: campaignSettings,
        campaignHasRow: campaignId ? Boolean(campaignRow) : undefined,
        legacy,
        profile,
    });
    const wsSources: SourceRow[] = wsRow ? await loadConfigSources(workspaceId, wsRow.id) : [];
    const campSources: SourceRow[] = campaignRow ? await loadConfigSources(workspaceId, campaignRow.id) : [];
    const legacyActive = Boolean(campaignId) && (!campaignRow || campaignSettings?.mode === "own");
    const knowledgeMode = campaignId ? fields.knowledge_mode.value : "inherit";
    // Docs tagged for the reply or booking job join by themselves (origin "tags"); opt-in rows above win
    const sources = applyTagSources(
        resolveKnowledgeSet({ mode: knowledgeMode, workspace: wsSources, campaign: campSources, legacyDocumentId: legacyActive ? legacy?.sop_document_id ?? null : null }),
        await loadTagSources(workspaceId),
        { mode: knowledgeMode, workspaceRows: wsSources, campaignRows: campSources },
    );
    return {
        fields, sources, legacy, based_on: use,
        workspace: { published_version: ws.published_version, exists: Boolean(wsRow) },
        campaign: campInfo,
        campaign_name: campaign?.name ?? null,
    };
}

export async function getEffectiveConfig(ctx: BotCtx, campaignId: string | null, use: ConfigState = "draft") {
    const loaded = await loadEffective(ctx.workspaceId, campaignId, use);
    const described = await describeSources(ctx.workspaceId, loaded.sources);
    return {
        campaign_id: campaignId,
        based_on: loaded.based_on,
        workspace: loaded.workspace,
        campaign: loaded.campaign,
        fields: loaded.fields,
        values: effectiveValues(loaded.fields),
        hash: effectiveHash(loaded.fields),
        knowledge: { mode: loaded.fields.knowledge_mode, sources: described },
        // suggestions only, never saved by themselves: questions that follow from what the primary segment says a good fit is
        profile_hints: {
            suggested_qualification_questions: suggestQualificationQuestions(loaded.fields.profile.segments.value.find((g) => g.is_primary) ?? loaded.fields.profile.segments.value[0] ?? null),
        },
        legacy: loaded.legacy,
        // Autopilot is offered when its engine is on and the ceiling allows it (the gate is checked when it is chosen)
        selectable_autonomy_levels: loaded.fields.autonomy_level.ceiling === "autopilot" ? selectableLevelsFor(ctx.workspaceId, loaded.fields.autonomy_level.selectable) : loaded.fields.autonomy_level.selectable,
        autopilot_note: AUTOPILOT_GATE_NOTE,
        assist_note: ASSIST_NOTE,
    };
}

export type { Violation };
