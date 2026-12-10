/**
 * Row access for bot_configs: loading, creating, and converting between the table's columns and the settings document.
 * Every statement is scoped by workspace_id; a campaign id is always looked up inside the workspace first.
 */
import { randomUUID } from "node:crypto";
import { execute, queryOne } from "@plutomis/db";
import { completeWorkspaceSettings, defaultWorkspaceSettings, emptySettings, hashSettings, SETTINGS_KEYS, type BotSettings } from "../../lib/bot-config.js";
import { notFound } from "./errors.js";

export type BotCtx = { workspaceId: string; userId: string; role: string; log?: any };
export type ConfigScope = "workspace" | "campaign";
export type ConfigRef = { scope: ConfigScope; campaignId: string | null };

export type ConfigRow = {
    id: string;
    workspace_id: string;
    scope: ConfigScope;
    scope_key: string;
    campaign_id: string | null;
    mode: "inherit" | "own";
    status: "draft" | "published";
    published_version: number | null;
    published_hash: string | null;
    revision: number;
    created_by: string | null;
    updated_by: string | null;
    created_at: string;
    updated_at: string;
    [column: string]: unknown;
};

export type CampaignRow = {
    id: string;
    name: string;
    user_id: string | null;
    enable_ai_conversation: unknown;
    ai_conversation_goal: string | null;
    ai_conversation_max_exchanges: number | null;
    ai_conversation_system_instructions: string | null;
    ai_conversation_sop_document_id: string | null;
};

const JSON_COLUMNS: Record<string, string> = {
    languages: "languages",
    working_hours: "working_hours",
    caps: "caps_json",
    qualification_questions: "qualification_questions",
    banned_topics: "banned_topics",
    handoff_rules: "handoff_rules",
    meeting_type_ids: "meeting_type_ids",
    scheduling: "scheduling_json",
    profile_overrides: "profile_overrides_json",
    autopilot: "autopilot_json",
};

const parseJson = (value: unknown): unknown => {
    if (value === null || value === undefined || value === "") return null;
    if (typeof value !== "string") return value;
    try {
        return JSON.parse(value);
    } catch {
        return null;
    }
};

/** The settings document held by a row. Stored JSON that cannot be read becomes null (inherit / default). */
export function rowToSettings(row: ConfigRow): BotSettings {
    const s = emptySettings();
    for (const key of SETTINGS_KEYS) {
        if (key in JSON_COLUMNS) (s as any)[key] = parseJson(row[JSON_COLUMNS[key]!]);
        else if (key === "mode") s.mode = row.mode ?? "inherit";
        else (s as any)[key] = row[key] ?? null;
    }
    return s;
}

/** Column values for an INSERT or UPDATE of a settings document. */
export function settingsToColumns(s: BotSettings): Record<string, any> {
    const out: Record<string, any> = {};
    for (const key of SETTINGS_KEYS) {
        const v = (s as any)[key];
        if (key in JSON_COLUMNS) out[JSON_COLUMNS[key]!] = v === null || v === undefined ? null : JSON.stringify(v);
        else out[key] = v ?? null;
    }
    return out;
}

export const scopeKey = (ref: ConfigRef) => (ref.scope === "workspace" ? "workspace" : String(ref.campaignId));

export async function getConfigRow(workspaceId: string, ref: ConfigRef): Promise<ConfigRow | null> {
    const row = await queryOne<any>("SELECT * FROM bot_configs WHERE workspace_id = ? AND scope_key = ? LIMIT 1", [workspaceId, scopeKey(ref)]);
    return (row as ConfigRow | null) ?? null;
}

/** The campaign inside the workspace, with the legacy AI columns. A foreign and a missing id are the same 404. */
export async function requireCampaign(workspaceId: string, campaignId: string): Promise<CampaignRow> {
    const row = await queryOne<any>(
        `SELECT id, name, user_id, enable_ai_conversation, ai_conversation_goal, ai_conversation_max_exchanges,
                ai_conversation_system_instructions, ai_conversation_sop_document_id
           FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1`,
        [campaignId, workspaceId],
    );
    if (!row) throw notFound("Campaign");
    return row as CampaignRow;
}

/** Writes a new config row with the given settings and returns it. A concurrent create of the same scope returns the winner's row. */
export async function createConfigRow(ctx: BotCtx, ref: ConfigRef, settings: BotSettings): Promise<ConfigRow> {
    const id = randomUUID();
    const columns = settingsToColumns(settings);
    const names = Object.keys(columns).filter((c) => c !== "mode");
    await execute(
        `INSERT IGNORE INTO bot_configs
           (id, workspace_id, scope, scope_key, campaign_id, mode, status, revision, ${names.join(", ")}, created_by, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, 'draft', 1, ${names.map(() => "?").join(", ")}, ?, ?)`,
        [id, ctx.workspaceId, ref.scope, scopeKey(ref), ref.campaignId, settings.mode, ...names.map((n) => columns[n]), ctx.userId, ctx.userId],
    );
    const row = await getConfigRow(ctx.workspaceId, ref);
    if (!row) throw new Error("bot config row vanished after insert");
    return row;
}

/** Overwrites every settings column of the draft, bumps the revision and sets the status from the published hash. */
export async function writeDraft(ctx: BotCtx, row: ConfigRow, settings: BotSettings): Promise<void> {
    const columns = settingsToColumns(settings);
    const names = Object.keys(columns).filter((c) => c !== "mode");
    const status = row.published_hash && row.published_hash === hashSettings(settings) ? "published" : "draft";
    await execute(
        `UPDATE bot_configs SET mode = ?, status = ?, revision = revision + 1, updated_by = ?, ${names.map((n) => `${n} = ?`).join(", ")}
          WHERE id = ? AND workspace_id = ?`,
        [settings.mode, status, ctx.userId, ...names.map((n) => columns[n]), row.id, ctx.workspaceId],
    );
}

export type ConfigView = {
    id: string | null;
    exists: boolean;
    scope: ConfigScope;
    campaign_id: string | null;
    mode: "inherit" | "own";
    status: "draft" | "published";
    revision: number;
    published_version: number | null;
    has_unpublished_changes: boolean;
    settings: BotSettings;
    updated_at: string | null;
    updated_by: string | null;
};

const iso = (d: unknown) => (d ? new Date(d as any).toISOString() : null);

export function viewOf(row: ConfigRow | null, ref: ConfigRef): ConfigView {
    if (!row) {
        return {
            id: null,
            exists: false,
            scope: ref.scope,
            campaign_id: ref.campaignId,
            mode: ref.scope === "workspace" ? "own" : "inherit",
            status: "draft",
            revision: 0,
            published_version: null,
            has_unpublished_changes: false,
            settings: ref.scope === "workspace" ? defaultWorkspaceSettings() : emptySettings(),
            updated_at: null,
            updated_by: null,
        };
    }
    const raw = rowToSettings(row);
    const settings = ref.scope === "workspace" ? completeWorkspaceSettings(raw) : raw;
    return {
        id: row.id,
        exists: true,
        scope: row.scope,
        campaign_id: row.campaign_id,
        mode: row.mode,
        status: row.status,
        revision: Number(row.revision),
        published_version: row.published_version === null ? null : Number(row.published_version),
        has_unpublished_changes: row.published_hash !== hashSettings(settings),
        settings,
        updated_at: iso(row.updated_at),
        updated_by: row.updated_by,
    };
}
