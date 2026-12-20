/**
 * The Pluto campaign setup flow (feature flag XUPY_SETUP_FLOW, OFF by default): everything that makes "set up the campaign" ask before it creates,
 * lets Pluto use the "Pluto follow-ups" mode with a goal per step, stops a model from repeating the same call, and draws quiet cards.
 *
 * With the flag off nothing here changes what the model is offered or what runs: the tool list, the prompt and the loop are exactly as before.
 * This file is pure (no database, no model): the loop in agent.service.ts and the routes call it.
 */

export const SETUP_FLOW_FLAG = "XUPY_SETUP_FLOW";

/** True when the flag is on in the process environment ("1", "true", "on" or "yes"). Read per request so it can be switched without a code change. */
export function setupFlowEnabled(env: Record<string, string | undefined> = process.env): boolean {
    return /^(1|true|on|yes)$/i.test(String(env[SETUP_FLOW_FLAG] ?? "").trim());
}

/** The tools that exist only with the flag on (the model is never offered them, and they do not run, with the flag off). */
export const FLOW_TOOL_NAMES = [
    "discover_setup", "ask_choice", "list_lead_sheets", "list_templates", "list_follow_up_sops", "get_campaign_definition", "list_follow_ups",
    "use_ai_for_follow_up", "edit_follow_up_goal", "use_fixed_follow_up", "edit_follow_up_text", "edit_follow_up_timing",
    "attach_lead_sheet", "detach_lead_sheet", "edit_campaign_hours", "duplicate_campaign",
] as const;
export const FLOW_TOOL_SET: ReadonlySet<string> = new Set(FLOW_TOOL_NAMES);

/** The confirm cards whose goal the person can edit before pressing Confirm (the browser sends edits.goal; the server re-validates it with the tool's own schema). */
export const GOAL_EDIT_TOOLS: ReadonlySet<string> = new Set(["use_ai_for_follow_up", "edit_follow_up_goal"]);

/** The optional AI-mode keys a follow-up may carry (model-facing schema of create_campaign_draft and update_campaign): hidden with the flag off. */
/** the sentence the setup flow adds to the follow-up `message` description; with the flag off it is removed again so the tool list is the one master sends */
export const FOLLOW_UP_FALLBACK_NOTE = ". For a step with mode ai_sop this is the FALLBACK text, sent as it is when the AI cannot write a safe message";
export const FOLLOW_UP_AI_KEYS = ["mode", "ai_goal", "sop_doc_ids", "review_before_send"] as const;
const FOLLOW_UP_TOOLS = new Set(["create_campaign_draft", "update_campaign", "plan_outreach_in_a_box"]);

const nameOf = (def: any): string => String(def?.function?.name ?? def?.name ?? "");

/**
 * The tool list for one request. With the flag on it is returned as it is. With the flag off the new tools are dropped and the AI-mode keys are
 * taken out of the follow-up schema, so the model sees exactly what it saw before this feature existed.
 */
export function applyFlowFlag<T>(defs: T[], enabled: boolean = setupFlowEnabled()): T[] {
    if (enabled) return defs;
    return defs
        .filter((d) => !FLOW_TOOL_SET.has(nameOf(d)))
        .map((d: any) => {
            if (!FOLLOW_UP_TOOLS.has(nameOf(d))) return d;
            const items = d?.function?.parameters?.properties?.follow_ups?.items;
            if (!items?.properties) return d;
            const properties = { ...items.properties };
            for (const k of FOLLOW_UP_AI_KEYS) delete properties[k];
            const messageDescription = properties.message?.description;
            if (typeof messageDescription === "string" && messageDescription.endsWith(FOLLOW_UP_FALLBACK_NOTE)) properties.message = { ...properties.message, description: messageDescription.slice(0, -FOLLOW_UP_FALLBACK_NOTE.length) };
            const required = Array.isArray(items.required) ? items.required.filter((k: string) => !(FOLLOW_UP_AI_KEYS as readonly string[]).includes(k)) : undefined;
            const nextItems = { ...items, properties, ...(required ? { required } : {}) };
            return { ...d, function: { ...d.function, parameters: { ...d.function.parameters, properties: { ...d.function.parameters.properties, follow_ups: { ...d.function.parameters.properties.follow_ups, items: nextItems } } } } };
        });
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// "Set up the campaign" must ask before it creates
// ---------------------------------------------------------------------------------------------------------------------------------------------

/** The tools that create a new campaign, lead sheet or plan. While a setup request has not been answered they are not offered and they do not run. */
export const GATED_CREATE_TOOLS: ReadonlySet<string> = new Set(["create_lead_sheet", "create_campaign_draft", "create_campaign_funnel", "plan_outreach_in_a_box", "propose_plan"]);

/** Every answer the person gives to a question card starts with this line (the server writes it from verified records, see routes/agent). */
export const ANSWER_PREFIX = "My answers:";
export const isChoiceAnswer = (text: unknown): boolean => typeof text === "string" && text.startsWith(ANSWER_PREFIX);

const SETUP_VERB = "(?:set\\s?-?up|setup|set\\s+me\\s+up|create|make|build|prepare|launch)";
const SETUP_RE = new RegExp(`\\b${SETUP_VERB}\\b[^.!?\\n]{0,50}\\b(?:campaigns?|outreach|sequences?)\\b|\\bcampaigns?\\b[^.!?\\n]{0,30}\\b(?:set\\s?-?up|setup)\\b`, "i");
const NEW_SHEET_RE = /\b(?:new|fresh|separate)\s+(?:lead\s?sheets?|lists?|leads?)\b|\bfrom scratch\b/i;
const NEW_CAMPAIGN_RE = /\b(?:new|fresh)\s+campaigns?\b|\bcampaigns?\s+(?:called|named)\b/i;

/** True when the message asks for a campaign or outreach to be set up (the words are loose on purpose: "set up the campaign", "make me a campaign for CFOs"). */
export const isSetupRequest = (text: string): boolean => SETUP_RE.test(String(text ?? ""));

const norm = (s: unknown) => String(s ?? "").toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Whether creation is held back on this turn. It is when the message is a setup request AND the person has not answered a question card in this chat yet
 * AND the message does not already name a record that exists (a campaign or lead sheet) or say plainly that both are new. This is about accuracy, not
 * security: roles, limits and confirmation cards apply to every tool as before.
 */
export function setupGate(userMessage: string, history: any[], existingNames: string[]): { gated: boolean; reason: string | null } {
    const msg = String(userMessage ?? "");
    if (!isSetupRequest(msg) || isChoiceAnswer(msg)) return { gated: false, reason: null };
    const answered = (history ?? []).some((m) => m?.role === "user" && isChoiceAnswer(m.content));
    if (answered) return { gated: false, reason: null };
    const lower = norm(msg);
    const named = existingNames.map(norm).filter((n) => n.length >= 3).find((n) => lower.includes(n));
    if (named) return { gated: false, reason: null };
    if (NEW_SHEET_RE.test(msg) && NEW_CAMPAIGN_RE.test(msg)) return { gated: false, reason: null };
    return {
        gated: true,
        reason: "The person asked you to set up a campaign but has not said which campaign or lead sheet to use. Look at what exists (discover_setup), then call ask_choice. Nothing is created until they answer.",
    };
}

export const GATE_REFUSAL = {
    ok: false,
    code: "ask_first",
    error: "Not yet. The person has not chosen which campaign and lead sheet to use. Call discover_setup (if you have not) and then ask_choice, and wait for their answer. Do not create anything before that.",
};

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The loop guard: the same call twice in one turn
// ---------------------------------------------------------------------------------------------------------------------------------------------

/** Keys sorted at every depth, so {a:1,b:2} and {b:2,a:1} are the same call. */
function canonical(v: unknown): unknown {
    if (Array.isArray(v)) return v.map(canonical);
    if (v && typeof v === "object") return Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, canonical((v as any)[k])]));
    return v;
}

export function callKey(name: string, rawArgs: unknown): string {
    let args: unknown = rawArgs;
    if (typeof rawArgs === "string") {
        const t = rawArgs.trim();
        if (!t) args = {};
        else {
            try { args = JSON.parse(t); } catch { args = t; }
        }
    }
    return `${name}:${JSON.stringify(canonical(args ?? {}))}`;
}

/** After this many identical repeats in one turn the model is told to answer and is not offered tools on the next call. */
export const REPEATS_BEFORE_ANSWER = 2;

export const REPEAT_NOTE = "You already made this exact call in this turn; this is the same result, it was not run again. Do not call it again. Use what you have.";
export const ANSWER_NOW_NOTE = "You have now repeated the same call. Stop calling tools. Answer the person now with what you already have, and say plainly what is missing.";

export class RepeatGuard {
    private seen = new Map<string, { out: any; repeats: number }>();

    /** The earlier result of an identical call (and how many times it was repeated, this one included), or null when it is new. */
    repeat(name: string, rawArgs: unknown): { out: any; repeats: number } | null {
        const hit = this.seen.get(callKey(name, rawArgs));
        if (!hit) return null;
        hit.repeats += 1;
        return { out: hit.out, repeats: hit.repeats };
    }

    remember(name: string, rawArgs: unknown, out: any) {
        this.seen.set(callKey(name, rawArgs), { out, repeats: 0 });
    }
}

/** What the model reads for a repeated call: the earlier result, a short note, and from the second repeat on an instruction to answer. */
export function repeatedResult(result: any, repeats: number): Record<string, unknown> {
    const base = result && typeof result === "object" && !Array.isArray(result) ? result : { value: result };
    return { ...base, repeated_call: true, note: repeats >= REPEATS_BEFORE_ANSWER ? `${REPEAT_NOTE} ${ANSWER_NOW_NOTE}` : REPEAT_NOTE };
}
