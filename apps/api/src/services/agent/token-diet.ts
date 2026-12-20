/**
 * Pluto "token diet": ways to send the model fewer tokens per step without taking away anything it needs. All of it is OFF unless it is switched on,
 * so deploying this code changes nothing by itself: with every flag off the request sent to the model is exactly the one sent before.
 *
 * Who switches it on (resolveDietFlags, the only place that reads the environment):
 *   - AGENT_TOKEN_DIET=off (or 0, false, no, none) is a global kill switch: nothing below runs, whatever a workspace chose.
 *   - Otherwise a workspace that turned on "Efficient mode" (Settings > Pluto, copilot_settings.efficient_mode) gets the SAFE SET:
 *     work-focus, history, lean-prompt, tool-defs.
 *   - AGENT_TOKEN_DIET=all (or on, 1, true, yes) or a comma list (work-focus,history) switches those features on for every workspace. Only here can
 *     build-routing be turned on: it stays env-only until it has been checked against the live model.
 *   - AGENT_REASONING_EFFORT=none is its own env switch (see reasoningEffortFor). It is also stopped by the kill switch.
 *
 * Features:
 *   work-focus     a smaller tool set for plain task, CRM, message, meeting and note requests (tool-focus.ts)
 *   history        shorten big tool results from OLDER turns before they are sent again (compactHistory below)
 *   lean-prompt    leave out the skills block when the turn is not offered load_skill (prompt.ts)
 *   tool-defs      drop `minLength: 1` / `minItems: 1` from the tool list sent to the model (compactToolDef below)
 *   build-routing  send a build-focus turn to the larger model only when the message asks to make or change something (tool-focus.ts)
 *
 * Nothing here changes what a tool is allowed to do: roles, confirmation cards and zod validation of every argument stay on the server.
 * The pure helpers take the resolved flags as an argument and never read the environment themselves.
 */

export const DIET_FEATURES = ["work-focus", "history", "lean-prompt", "tool-defs", "build-routing"] as const;
export type DietFeature = (typeof DIET_FEATURES)[number];
/** What the per-workspace switch turns on. build-routing and the reasoning effort stay env-only until they have been evaluated against the live model. */
export const SAFE_SET: readonly DietFeature[] = ["work-focus", "history", "lean-prompt", "tool-defs"];

export type DietFlags = {
    workFocus: boolean;
    history: boolean;
    leanPrompt: boolean;
    toolDefs: boolean;
    buildRouting: boolean;
    /** send reasoning_effort "none" on everyday turns of gpt-5.x models (AGENT_REASONING_EFFORT=none) */
    reasoningNone: boolean;
};

export const DIET_OFF: Readonly<DietFlags> = Object.freeze({ workFocus: false, history: false, leanPrompt: false, toolDefs: false, buildRouting: false, reasoningNone: false });

const KILL = new Set(["off", "0", "false", "no", "none"]);
const EVERYTHING = new Set(["1", "on", "true", "yes", "all"]);
const FLAG_OF: Record<DietFeature, keyof DietFlags> = {
    "work-focus": "workFocus", history: "history", "lean-prompt": "leanPrompt", "tool-defs": "toolDefs", "build-routing": "buildRouting",
};

/** The flags for one turn. `workspaceEfficient` is the workspace's own switch (copilot_settings.efficient_mode). */
export function resolveDietFlags(workspaceEfficient: boolean, env: Record<string, string | undefined> = process.env): DietFlags {
    const raw = String(env.AGENT_TOKEN_DIET ?? "").trim().toLowerCase();
    if (KILL.has(raw)) return { ...DIET_OFF };
    const on = new Set<DietFeature>();
    if (workspaceEfficient) SAFE_SET.forEach((f) => on.add(f));
    if (EVERYTHING.has(raw)) DIET_FEATURES.forEach((f) => on.add(f));
    else for (const part of raw.split(/[\s,]+/)) if ((DIET_FEATURES as readonly string[]).includes(part)) on.add(part as DietFeature);
    const flags: DietFlags = { ...DIET_OFF };
    for (const f of on) flags[FLAG_OF[f]] = true;
    flags.reasoningNone = String(env.AGENT_REASONING_EFFORT ?? "").trim().toLowerCase() === "none";
    return flags;
}

export const anyDiet = (flags: DietFlags): boolean => Object.values(flags).some(Boolean);

// ── reasoning effort ──────────────────────────────────────────────────────────

/**
 * Live finding (OpenAI, /v1/chat/completions): low, minimal, medium and high are all REJECTED with HTTP 400 when function tools are sent; only "none" works.
 * So "none" is the only value ever sent, only to gpt-5.x models, and only when AGENT_REASONING_EFFORT=none. Whether it lowers the quality of the
 * model's tool choices is not known and must be checked live before anyone turns it on.
 */
export function reasoningEffortFor(model: string, flags: DietFlags): "none" | undefined {
    return flags.reasoningNone && /^gpt-5\.\d/.test(String(model ?? "")) ? "none" : undefined;
}

/** A provider refused reasoning_effort (HTTP 400 naming it). The loop then sends the request again without it, so a wrong setting can never break a turn. */
export function isReasoningEffortRejection(err: any): boolean {
    const status = err?.status ?? err?.response?.status;
    return status === 400 && /reasoning_effort/i.test(String(err?.message ?? err?.error?.message ?? ""));
}

// ── tool definitions ──────────────────────────────────────────────────────────

/**
 * Only `minLength: 1` and `minItems: 1` are dropped: they just forbid an empty value, which the model almost never sends and the server rejects anyway
 * (a rejected call is reported back and the model tries again). Everything that guides the model stays: names, descriptions, types, enums, `required`,
 * `maxLength`, `maxItems`, numeric bounds, `additionalProperties: false` (the suite tools reject unknown arguments) and every other minimum.
 */
const DROP_KEYS = new Set(["minLength", "minItems"]);

function compactSchema(node: any): any {
    if (Array.isArray(node)) return node.map(compactSchema);
    if (!node || typeof node !== "object") return node;
    const out: Record<string, any> = {};
    for (const [key, value] of Object.entries(node)) {
        // only the keyword with the value 1 goes. `minLength: 3` says something and stays, and so does a property that is itself NAMED minLength
        // (its value is a schema object, never the number 1)
        if (DROP_KEYS.has(key) && value === 1) continue;
        out[key] = key === "properties" && value && typeof value === "object" && !Array.isArray(value)
            ? Object.fromEntries(Object.entries(value as Record<string, any>).map(([name, schema]) => [name, compactSchema(schema)]))
            : compactSchema(value);
    }
    return out;
}

const compactCache = new WeakMap<object, any>();

/** A copy of one tool definition without the keys above. The original (and the server-side schema it came from) is never touched. */
export function compactToolDef<T>(def: T): T {
    if (!def || typeof def !== "object") return def;
    let hit = compactCache.get(def as object);
    if (!hit) compactCache.set(def as object, (hit = compactSchema(def)));
    return hit as T;
}

// ── history ───────────────────────────────────────────────────────────────────

export type CompactOptions = {
    /** results at or under this many characters are always kept whole */
    maxChars?: number;
    /** how much of a longer result is kept */
    headChars?: number;
    /** how many of the most recent user turns of the history stay whole (the message being answered now is not part of the history) */
    keepTurns?: number;
    /** the most characters of the item index added to a shortened list */
    indexChars?: number;
};

export const COMPACT_MARK = "older result shortened to save space; call the tool again for the rest";

const LABEL_KEYS = ["title", "name", "subject", "label", "headline", "full_name", "text"];

/** Closing brackets for a JSON prefix that stops after a `}`; null when it stops inside a string. */
function closersOf(s: string): string | null {
    const stack: string[] = [];
    let inString = false;
    let escaped = false;
    for (const ch of s) {
        if (inString) {
            if (escaped) escaped = false;
            else if (ch === "\\") escaped = true;
            else if (ch === '"') inString = false;
            continue;
        }
        if (ch === '"') inString = true;
        else if (ch === "{") stack.push("}");
        else if (ch === "[") stack.push("]");
        else if (ch === "}" || ch === "]") stack.pop();
    }
    return inString ? null : stack.reverse().join("");
}

/** JSON.parse that also accepts a result the loop cut at 12,000 characters: it is closed after the last complete object. */
function parseLenient(s: string): unknown {
    try {
        return JSON.parse(s);
    } catch {
        /* cut in the middle: repair below */
    }
    let cut = s.length;
    for (let i = 0; i < 25; i++) {
        cut = s.lastIndexOf("}", cut - 1);
        if (cut < 0) return undefined;
        const head = s.slice(0, cut + 1);
        const tail = closersOf(head);
        if (tail === null) continue;
        try {
            return JSON.parse(head + tail);
        } catch {
            /* try an earlier cut */
        }
    }
    return undefined;
}

const scalarId = (v: any): string | null => (typeof v?.id === "string" && v.id.length > 0 && v.id.length <= 64 ? v.id : typeof v?.id === "number" ? String(v.id) : null);

/** The longest list of records with ids inside a tool result (a list of tasks, posts, trends, deals, ...), found up to three levels down. */
function longestRecordList(node: any, depth = 0): any[] | null {
    if (depth > 3 || !node || typeof node !== "object") return null;
    let best: any[] | null = null;
    const consider = (list: any[] | null) => { if (list && (!best || list.length > best.length)) best = list; };
    if (Array.isArray(node)) {
        if (node.length >= 2 && node.filter((x) => scalarId(x)).length >= node.length / 2) consider(node);
        for (const x of node.slice(0, 3)) consider(longestRecordList(x, depth + 1));
    } else {
        for (const v of Object.values(node)) consider(longestRecordList(v, depth + 1));
    }
    return best;
}

const oneLine = (v: unknown, n: number) => String(v).replace(/\s+/g, " ").trim().slice(0, n);

/**
 * A compact index of the records in a long list result: position, id and title, in the order the model saw them. It is what lets "mark the tenth task
 * as done" still find the tenth task's id after the long text of the list was cut. Empty when the result holds no list of records.
 */
export function recordIndex(content: string, maxChars = 1500): string {
    const list = longestRecordList(parseLenient(content));
    if (!list) return "";
    const parts: string[] = [];
    let used = 0;
    for (let i = 0; i < list.length; i++) {
        const item = list[i];
        const id = scalarId(item);
        if (!id) { parts.push(`${i + 1}. (no id)`); continue; }
        const key = LABEL_KEYS.find((k) => typeof item[k] === "string" && item[k].trim());
        const part = `${i + 1}. ${id}${key ? ` ${oneLine(item[key], 60)}` : ""}`;
        if (used + part.length + 3 > maxChars) {
            parts.push(`and ${list.length - i} more`);
            break;
        }
        parts.push(part);
        used += part.length + 3;
    }
    return parts.join(" | ");
}

/**
 * Shortens big tool results from older turns. The last turn of the history is kept whole (the person is most likely still talking about it); so is
 * every user message, every assistant message and every tool CALL: only the text of a tool RESULT longer than `maxChars` is cut to its first
 * `headChars` characters and given a note, plus (for a list of records) an index of every id and title in it. The result keeps its tool_call_id, so the
 * transcript stays valid for the provider. A result is only replaced when that makes it clearly shorter. Nothing stored is changed: this only shapes
 * what is sent to the model on this request.
 */
export function compactHistory<T extends { role?: string; content?: unknown }>(messages: T[], opts: CompactOptions = {}): T[] {
    const maxChars = opts.maxChars ?? 2500;
    const headChars = opts.headChars ?? 1500;
    const keepTurns = opts.keepTurns ?? 1;
    const indexChars = opts.indexChars ?? 1500;
    const userAt: number[] = [];
    messages.forEach((m, i) => { if (m?.role === "user") userAt.push(i); });
    if (userAt.length <= keepTurns) return messages;
    // everything from this index on is "recent" and stays whole
    const boundary = userAt[userAt.length - keepTurns];
    return messages.map((m, i) => {
        if (i >= boundary || m?.role !== "tool" || typeof m.content !== "string" || m.content.length <= maxChars) return m;
        const index = recordIndex(m.content, indexChars);
        const note = `\n…[${COMPACT_MARK}; it was ${m.content.length} characters${index ? `. Every item in it, in order (position. id title): ${index}` : ""}]`;
        const content = m.content.slice(0, headChars) + note;
        return content.length <= m.content.length * 0.75 ? { ...m, content } : m;
    });
}
