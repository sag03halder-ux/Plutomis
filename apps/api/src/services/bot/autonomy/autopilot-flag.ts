/**
 * The Autopilot engine switch (BOT_AUTOPILOT), per workspace. OFF by default: with it off the bot behaves exactly as before B4 (Autopilot can be
 * neither selected nor run, a stored Autopilot level behaves as Suggest).
 *
 *   unset, empty, "off", "0", "false"   off for everyone
 *   "all", "on", "1", "true", "yes"     on for every workspace
 *   "<id>,<id>"                         on only for those workspace ids (spaces around ids are ignored, case does not matter)
 *
 * Read from the process environment on every call (like FUNDING_SUITE, services/funding-suite/flag.ts), so turning it off takes effect at the next
 * check: it is also the GLOBAL Autopilot kill switch. Every automatic send re-reads it right before the send (autopilot-send.service.ts), so a
 * switch turned off stops the sends that were about to go out. Pure: no database, no clock.
 *
 * The switch only says the engine exists for the workspace. Running Autopilot also needs the level chosen, the full safety test passed on the
 * current published bot within 7 days, no pause and budget left (effective-autonomy.ts).
 */

export const BOT_AUTOPILOT_FLAG = "BOT_AUTOPILOT";

export type AutopilotSwitch = { mode: "off" } | { mode: "all" } | { mode: "workspaces"; ids: ReadonlySet<string> };

const OFF_WORDS = /^(|off|0|false|no|none)$/i;
const ALL_WORDS = /^(all|on|1|true|yes)$/i;

export function parseAutopilotSwitch(raw: unknown): AutopilotSwitch {
    const text = String(raw ?? "").trim();
    if (OFF_WORDS.test(text)) return { mode: "off" };
    if (ALL_WORDS.test(text)) return { mode: "all" };
    const ids = new Set(text.split(",").map((s) => s.trim().toLowerCase()).filter((s) => s && !OFF_WORDS.test(s)));
    return ids.size ? { mode: "workspaces", ids } : { mode: "off" };
}

/** True when the Autopilot engine is on for this workspace. A missing workspace id is never on. */
export function autopilotEngineOn(workspaceId: string | null | undefined, env: Record<string, string | undefined> = process.env): boolean {
    const id = String(workspaceId ?? "").trim().toLowerCase();
    if (!id) return false;
    const setting = parseAutopilotSwitch(env[BOT_AUTOPILOT_FLAG]);
    if (setting.mode === "all") return true;
    return setting.mode === "workspaces" && setting.ids.has(id);
}

/** The levels a config may be set to for this workspace: Autopilot joins the list while its engine switch names the workspace (the gate is checked on save). */
export function selectableLevelsFor<T extends string>(workspaceId: string, base: readonly T[], env: Record<string, string | undefined> = process.env): (T | "autopilot")[] {
    const list: (T | "autopilot")[] = [...base];
    if (autopilotEngineOn(workspaceId, env) && !list.includes("autopilot")) list.push("autopilot");
    return list;
}
