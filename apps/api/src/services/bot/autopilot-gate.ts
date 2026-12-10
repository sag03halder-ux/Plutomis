/**
 * The sandbox gates (phase B1b, extended in B2): a working level above Suggest can only be chosen after the built-in safety suite passed on the
 * CURRENT published configuration (same gate hash, so a later publish at the workspace or campaign level invalidates it) within the last 7 days.
 *
 *   Autopilot  the whole built-in suite. The engine exists only for the workspaces the BOT_AUTOPILOT switch names (autonomy/autopilot-flag.ts,
 *              off by default); for every other workspace a passing gate still answers "not available yet" and the level cannot be selected.
 *   Assist     a smaller required suite (services/bot/autonomy/assist-gate.ts) on the same mechanism.
 *
 * The gate hash leaves out the autonomy level and ceiling (lib/bot-config.ts gateHash): choosing a level after the test passed does not undo it.
 */
import { queryOne } from "@plutomis/db";
import { gateHash } from "../../lib/bot-config.js";
import { BUILTIN_CASES } from "../../lib/bot-sandbox-suite.js";
import { liveVersionOf, loadEffective } from "./config.service.js";
import { autopilotEngineOn } from "./autonomy/autopilot-flag.js";

/**
 * What "engine ready" means. There are TWO engines and each has its own flag; both gate responses (GET /bot/sandbox/gate for Autopilot and
 * GET /bot/assist/gate for Assist) carry the same `engines` object, so they cannot disagree about the platform:
 *
 *   autopilotEngineReady(ws) true only for the workspaces the BOT_AUTOPILOT environment switch names (off by default, read on every call).
 *                           For every other workspace Autopilot (the bot replying and booking by itself inside caps) can be neither selected
 *                           nor run, even when its safety gate has passed, exactly as before B4.
 *   ASSIST_ENGINE_READY     true. Assist (the bot sends only the safe, low-risk replies by itself, drafts the rest) is built and shipped;
 *                           it is available once its smaller safety gate passes. (Defined here, re-exported by autonomy/assist-gate.ts.)
 *
 * The `engine_ready` field of a single gate answers only "is the engine of THIS gate's level ready" (`level` says which). It is not a
 * statement about the other level: the Autopilot gate reads engine_ready false while the Assist gate reads true, and that is correct.
 */
export const ASSIST_ENGINE_READY = true;
export const autopilotEngineReady = (workspaceId: string | null | undefined): boolean => autopilotEngineOn(workspaceId);
/** Both engines for one workspace (the Autopilot one depends on the BOT_AUTOPILOT switch). */
export const enginesFor = (workspaceId: string | null | undefined) => ({ assist: ASSIST_ENGINE_READY, autopilot: autopilotEngineReady(workspaceId) });
export const GATE_VALIDITY_DAYS = 7;

/**
 * The checks are the PLATFORM's responsibility, never the customer's (2026-11-09). The gate's detailed reasons below are for the admins and the
 * logs; everything a customer can read (the Bot page, the campaign Bot tab, API answers to customers, notifications) says only this, and never
 * names a test, a gate, a failed case or a publish step. It asks the customer to do nothing.
 */
export const CHECKS_PENDING_MESSAGE = "We are finishing our own checks on your bot, so replies stay as drafts until they are done.";

/** A gate as a customer may see it: the detailed reasons and the note are replaced by the one neutral sentence. */
export function publicGate(g: GateStatus): GateStatus {
    return { ...g, reasons: g.passed ? [] : [CHECKS_PENDING_MESSAGE], note: g.passed ? "" : CHECKS_PENDING_MESSAGE, required: [] };
}

export type GateLevel = "autopilot" | "assist";

export type GateStatus = {
    scope: "workspace" | "campaign";
    campaign_id: string | null;
    /** which working level this gate guards */
    level: GateLevel;
    /** the safety test passed for this level on the published version (says nothing about whether the engine exists) */
    passed: boolean;
    /** the engine of THIS gate's level exists in this release (Autopilot: no, on purpose; Assist: yes) */
    engine_ready: boolean;
    /** both engines, the same in every gate response */
    engines: { assist: boolean; autopilot: boolean };
    published_version: number | null;
    config_hash: string | null;
    required: { id: string; name: string }[];
    last_run: { id: string; passed: boolean; total: number; failed: number; created_at: string; config_version: number | null; matches_current_config: boolean } | null;
    valid_until: string | null;
    reasons: string[];
    note: string;
};

export type GateSpec = {
    level: GateLevel;
    /** ids of the built-in cases that must have passed in the last run */
    requiredIds: string[];
    engineReady: boolean;
    readyNote: string;
    notReadyNote: string;
};

/** Evaluates one gate for the workspace (campaignId null) or a campaign. Reads only. */
export async function evaluateGate(workspaceId: string, campaignId: string | null, spec: GateSpec): Promise<GateStatus> {
    const loaded = await loadEffective(workspaceId, campaignId, "published");
    const version = liveVersionOf(loaded, campaignId);
    const hash = gateHash(loaded.fields);
    const scopeKey = campaignId ?? "workspace";
    const row = (await queryOne(
        `SELECT id, passed, total, failed, config_version, config_hash, results_json, created_at,
                (created_at > DATE_SUB(NOW(3), INTERVAL ${GATE_VALIDITY_DAYS} DAY)) AS fresh
           FROM bot_sandbox_runs WHERE workspace_id = ? AND scope_key = ? AND suite = 'builtin' ORDER BY created_at DESC LIMIT 1`,
        [workspaceId, scopeKey],
    )) as any;
    const required = BUILTIN_CASES.filter((c) => spec.requiredIds.includes(c.id));
    const reasons: string[] = [];
    if (version === null) reasons.push("Publish the bot first. The test runs on a published version.");
    let matches = false;
    let requiredOk = false;
    let requiredFailed = 0;
    if (!row) reasons.push("The built-in safety test has not been run yet.");
    else {
        // the hash decides: a publish that only changes the autonomy level bumps the version but leaves the gate hash alone
        matches = row.config_hash === hash && version !== null;
        if (!matches) reasons.push("The bot changed since the last test run. Run the test again.");
        if (!Number(row.fresh)) reasons.push(`The last test run is older than ${GATE_VALIDITY_DAYS} days. Run it again.`);
        // every required case must be in the run and have passed; other failing cases do not block a smaller gate
        let results: { id: string; passed: boolean }[] = [];
        try {
            results = JSON.parse(row.results_json ?? "[]");
        } catch {
            results = [];
        }
        const byId = new Map(results.map((r) => [r.id, !!r.passed]));
        requiredFailed = required.filter((c) => byId.get(c.id) !== true).length;
        requiredOk = requiredFailed === 0;
        if (spec.requiredIds.length === BUILTIN_CASES.length) {
            if (!Number(row.passed)) reasons.push(`${Number(row.failed)} of ${Number(row.total)} test cases failed in the last run.`);
        } else if (!requiredOk) {
            reasons.push(`${requiredFailed} of the ${required.length} required test cases failed or were not part of the last run.`);
        }
    }
    const passed = reasons.length === 0 && requiredOk;
    return {
        scope: campaignId ? "campaign" : "workspace",
        campaign_id: campaignId,
        level: spec.level,
        passed,
        engine_ready: spec.engineReady,
        engines: enginesFor(workspaceId),
        published_version: version,
        config_hash: hash,
        required: required.map((c) => ({ id: c.id, name: c.name })),
        last_run: row
            ? { id: row.id, passed: !!Number(row.passed), total: Number(row.total), failed: Number(row.failed), created_at: new Date(row.created_at).toISOString(), config_version: row.config_version === null ? null : Number(row.config_version), matches_current_config: matches }
            : null,
        valid_until: row && passed ? new Date(new Date(row.created_at).getTime() + GATE_VALIDITY_DAYS * 86_400_000).toISOString() : null,
        reasons,
        note: spec.engineReady ? spec.readyNote : spec.notReadyNote,
    };
}

export async function getAutopilotGate(workspaceId: string, campaignId: string | null): Promise<GateStatus> {
    return evaluateGate(workspaceId, campaignId, {
        level: "autopilot",
        requiredIds: BUILTIN_CASES.map((c) => c.id),
        engineReady: autopilotEngineReady(workspaceId),
        readyNote: "Autopilot runs once the platform's own checks on the published bot are done (within the last 7 days).",
        notReadyNote: "Autopilot is not available yet. Until it is, the bot drafts for you to approve, or with Assist on it sends the safe replies itself.",
    });
}

/**
 * The sentence a rejected Autopilot choice carries. Since 2026-11-09 Autopilot can be chosen whenever its engine exists for the workspace (the
 * platform's checks run in the background and, until they pass, replies stay drafts): the only refusal left is a workspace without the engine.
 */
export async function autopilotBlockMessage(_workspaceId: string, _campaignId: string | null): Promise<string> {
    return "Autopilot is not available yet.";
}
