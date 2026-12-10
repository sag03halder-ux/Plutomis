/**
 * One agent turn: stream the model's answer, run any tool calls it makes, feed
 * the results back, and repeat until it answers without calling a tool.
 *
 * `client` is an OpenAI-compatible client (injected so the loop is unit-tested
 * with a fake stream). `emit` pushes events to the browser; `persist` stores
 * each message so the conversation can be reloaded.
 */

import { agentTokenParams } from "./openai-client.js";
import { buildSystemPrompt } from "./prompt.js";
import { applyCareerFlag } from "./suite/tools-career.js";
import { careerSuiteEnabled } from "../career/flag.js";
import { TOOL_DEFS, executeTool } from "./tools.js";
import { applyRecruitFlag } from "./suite/tools-recruit.js";
import { applyAgencyFlag } from "./suite/tools-recruit-agency.js";
import { filterToolDefsForRole, SUITE_TOOLS } from "./suite/index.js";
import { focusTools } from "./tool-focus.js";
import { DIET_OFF, compactHistory, compactToolDef, isReasoningEffortRejection, type DietFlags } from "./token-diet.js";
import { deriveUiBlock } from "./ui-blocks.js";
import {
    GATED_CREATE_TOOLS, GATE_REFUSAL, RepeatGuard, REPEATS_BEFORE_ANSWER, applyFlowFlag, isSetupRequest, repeatedResult, setupFlowEnabled, setupGate,
} from "./setup-flow.js";

const TOOL_TITLE = new Map<string, string>((SUITE_TOOLS as any[]).map((t) => [t.name, t.title]));
const TOOL_EFFECT = new Map<string, string>((SUITE_TOOLS as any[]).map((t) => [t.name, t.effect]));

/** What the model reads when a result is empty: nothing found is an answer, not a dead end (setup flow only). */
export const EMPTY_NOTE = "Nothing was found. That is a complete answer: tell the person plainly, and do not call this tool again with the same arguments.";
function markEmpty(result: any): any {
    if (!result || typeof result !== "object" || Array.isArray(result) || result.ok === false) return result;
    if (!(result.count === 0 || result.total === 0)) return result;
    return { ...result, empty: true, note: result.note ? `${result.note} ${EMPTY_NOTE}` : EMPTY_NOTE };
}

/** The names of the campaigns and lead sheets of the workspace: a setup request that names one of them is not vague. */
async function existingNames(ctx: any): Promise<string[]> {
    try {
        const d = ctx.db;
        if (!d?.query) return [];
        const [campaigns, sheets] = await Promise.all([
            d.query(`SELECT name FROM campaigns WHERE workspace_id = ? ORDER BY updated_at DESC LIMIT 200`, [ctx.workspaceId]),
            d.query(`SELECT name FROM lead_sheets WHERE workspace_id = ? ORDER BY updated_at DESC LIMIT 200`, [ctx.workspaceId]),
        ]);
        return [...(campaigns ?? []), ...(sheets ?? [])].map((r: any) => String(r?.name ?? "")).filter(Boolean);
    } catch {
        return [];
    }
}

// A full setup is many reads and several drafts; 12 steps ran out before the plan was proposed.
export const MAX_STEPS = 20;
// A tool result is sent back to the model as text; cap it so one big result cannot eat the context.
const MAX_TOOL_RESULT_CHARS = 12000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** How long to wait before retrying a rate-limited call: the provider's Retry-After when it sends one, else a growing pause; never more than 20 s. */
export function retryDelayMs(err: any, attempt: number): number {
    const header = err?.headers?.get?.("retry-after") ?? err?.headers?.["retry-after"];
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds > 0) return Math.min(seconds, 20) * 1000;
    return Math.min(4000 * (attempt + 1), 20000);
}

/**
 * Starts the model call, waiting and trying again when the provider says "too many requests" (HTTP 429). Providers with small per-minute token
 * limits answer 429 in the middle of a long setup; failing there threw away everything the person had already waited for.
 */
export async function createWithRetry(create: () => Promise<any>, wait: (ms: number) => Promise<void> = sleep, retries = 3): Promise<any> {
    for (let attempt = 0; ; attempt++) {
        try {
            return await create();
        } catch (err: any) {
            if (err?.status !== 429 || attempt >= retries) throw err;
            await wait(retryDelayMs(err, attempt));
        }
    }
}

/**
 * The text of one streamed delta. OpenAI sends a string; Mistral can send a list of parts ([{ type: "text", text }, ...], and "thinking" parts that
 * are not for the person). Anything that is not text is dropped.
 */
export function deltaText(content: unknown): string {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    return content.map((part: any) => (typeof part === "string" ? part : part?.type === "text" && typeof part.text === "string" ? part.text : "")).join("");
}

/** History must start at a user message and never begin with an orphaned tool result. */
export function sanitizeHistory(messages) {
    const firstUser = messages.findIndex((m) => m.role === "user");
    return firstUser === -1 ? [] : messages.slice(firstUser);
}

/**
 * `diet` holds the token diet flags for this turn (token-diet.ts; every flag off = the request is exactly what it was before the diet existed).
 * `reasoningEffort` is sent as `reasoning_effort` when set; a provider that answers 400 naming it gets the same request once without it.
 */
export async function runAgentTurn({ client, model, history, userMessage, ctx, emit, persist, signal, maxSteps = MAX_STEPS, maxOutputTokens = 2500, promptOptions = undefined, beforeModelCall = undefined, executor = executeTool, diet = DIET_OFF as DietFlags, reasoningEffort = undefined as string | undefined }: any) {
    // the campaign setup flow (feature flag XUPY_SETUP_FLOW, off by default): with it off nothing below differs from before
    const flow = setupFlowEnabled();
    // The tool list is per request: a viewer is never offered a write tool (the pipeline enforces it again on every call).
    // and it is narrowed to the kind of work being asked: 96 tools at once made the model wander (skills and post formulas during a campaign request)
    let offered: any[] = applyFlowFlag(focusTools(filterToolDefsForRole(TOOL_DEFS as any[], ctx.role), userMessage, history, diet), flow);
    // Plutomis Recruit (RECRUITER_SUITE, per workspace, off by default): with it off the recruit tools are not offered and the list is as before
    offered = applyRecruitFlag(offered, ctx.workspaceId);
    // Recruit agency mode: its tools only for a workspace in agency mode (one settings lookup, only when an agency tool is in the list)
    offered = await applyAgencyFlag(offered, ctx.workspaceId);
    // Plutomis Career (CAREERS_SUITE, off by default): its tools only for a workspace that has the suite; with it off the list is exactly as before
    offered = applyCareerFlag(offered, filterToolDefsForRole(TOOL_DEFS as any[], ctx.role), careerSuiteEnabled(ctx.workspaceId));
    // "set up the campaign" asks which campaign and lead sheet before anything is created: the creation tools are not offered and do not run until the person answers
    // (named flowGate: the loop below has its own `gate` for the credits and daily budget hook)
    const flowGate = flow && isSetupRequest(userMessage) ? setupGate(userMessage, history, await existingNames(ctx)) : { gated: false, reason: null };
    if (flowGate.gated) offered = offered.filter((t: any) => !GATED_CREATE_TOOLS.has(String(t?.function?.name ?? t?.name ?? "")));
    // token diet: the skills block is left out when this turn cannot call load_skill, the older tool results are shortened and the schemas lose their empty-value checks
    const canLoadSkill = offered.some((t: any) => t?.function?.name === "load_skill");
    const basePromptOptions = flow ? { ...(promptOptions ?? {}), setupFlow: true } : promptOptions;
    const past = sanitizeHistory(history);
    const messages = [
        { role: "system", content: buildSystemPrompt(new Date(), undefined, diet.leanPrompt && !canLoadSkill ? { ...basePromptOptions, omitSkills: true } : basePromptOptions) },
        ...(diet.history ? compactHistory(past) : past),
        { role: "user", content: userMessage },
    ];
    const tools = diet.toolDefs ? offered.map(compactToolDef) : offered;
    // the same call twice in one turn returns the earlier result; after two repeats the model must answer
    const guard = flow ? new RepeatGuard() : null;
    let answerNow = false;
    let effort: string | undefined = reasoningEffort;

    for (let step = 0; step < maxSteps; step++) {
        // the workspace's daily model call budget (Xupy settings): counted before every call, enforced on the server
        // the hook answers true (go on), false (the daily budget is used up) or a string (stop with this message: the AI credits are used up)
        const gate: any = beforeModelCall ? await beforeModelCall() : true;
        if (!gate || typeof gate === "string") {
            const note = typeof gate === "string" ? gate : "I have used up today's model call budget for this workspace, so I stopped here. An owner or admin can raise it in Settings > Xupy, or it resets at 00:00 UTC.";
            emit("text", { delta: note });
            const assistant = { role: "assistant", content: note };
            await persist({ role: "assistant", openai: assistant, parts: [{ type: "text", text: note }] });
            emit("budget", { exhausted: true, ...(typeof gate === "string" ? { credits: true } : {}) });
            return { aborted: false, steps: step, budgetExhausted: true };
        }
        const request = () => createWithRetry(() => client.chat.completions.create({
            model,
            messages,
            tools,
            tool_choice: answerNow ? "none" : "auto",
            stream: true,
            ...agentTokenParams(model, maxOutputTokens),
            ...(effort ? { reasoning_effort: effort } : {}),
        }));
        let stream;
        try {
            stream = await request();
        } catch (err) {
            // a provider that does not take reasoning_effort with tools answers 400: ask again without it (and keep leaving it out for this turn)
            if (!effort || !isReasoningEffortRejection(err)) throw err;
            effort = undefined;
            stream = await request();
        }

        answerNow = false;
        let text = "";
        const calls = [];
        for await (const chunk of stream) {
            if (signal?.aborted) return { aborted: true };
            const delta = chunk.choices?.[0]?.delta;
            if (!delta)
                continue;
            const piece = deltaText(delta.content);
            if (piece) {
                text += piece;
                emit("text", { delta: piece });
            }
            for (const tc of delta.tool_calls ?? []) {
                // some providers omit `index`: a chunk with an id starts a new call, one without continues the last
                const at = typeof tc.index === "number" ? tc.index : tc.id ? calls.length : Math.max(calls.length - 1, 0);
                const call = (calls[at] ??= { id: "", name: "", args: "" });
                if (tc.id) call.id = tc.id;
                if (tc.function?.name) call.name += tc.function.name;
                if (tc.function?.arguments) call.args += tc.function.arguments;
            }
        }

        const toolCalls = calls.filter(Boolean);
        const assistant = {
            role: "assistant",
            content: text || null,
            ...(toolCalls.length
                ? { tool_calls: toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.args } })) }
                : {}),
        };
        messages.push(assistant);
        await persist({ role: "assistant", openai: assistant, parts: text ? [{ type: "text", text }] : [] });

        if (toolCalls.length === 0)
            return { aborted: false, steps: step + 1 };

        let awaitingAnswer = false;
        for (const call of toolCalls) {
            emit("tool_start", { id: call.id, name: call.name });
            // an identical call already made in this turn is not run again: the model gets the earlier result and a note, and no second card is drawn
            const repeat = guard?.repeat(call.name, call.args) ?? null;
            if (repeat) {
                if (repeat.repeats >= REPEATS_BEFORE_ANSWER) answerNow = true;
                const result = repeatedResult(repeat.out.result, repeat.repeats);
                emit("tool_result", { id: call.id, name: call.name, ui: null, ok: repeat.out.result?.ok !== false, repeated: true });
                const repeatMessage = { role: "tool", tool_call_id: call.id, content: JSON.stringify(result).slice(0, MAX_TOOL_RESULT_CHARS) };
                messages.push(repeatMessage);
                await persist({ role: "tool", openai: repeatMessage, parts: [] });
                continue;
            }
            let out;
            if (flowGate.gated && GATED_CREATE_TOOLS.has(call.name)) {
                out = { result: GATE_REFUSAL, ui: null };
            } else {
                try {
                    out = await executor(call.name, call.args, ctx);
                }
                catch (err) {
                    ctx.log?.error?.({ err: String(err), tool: call.name }, "[agent] tool threw");
                    out = { result: { ok: false, error: "That tool failed unexpectedly." }, ui: null };
                }
            }
            if (flow) out = { ...out, result: markEmpty(out.result) };
            // a tool with no card of its own gets a typed UI block built from its result (see ui-blocks.ts); the model never writes markup
            if (!out.ui) out = { ...out, ui: deriveUiBlock(call.name, out.result, { title: TOOL_TITLE.get(call.name), args: call.args, quiet: flow, effect: TOOL_EFFECT.get(call.name) }) };
            guard?.remember(call.name, call.args, out);
            if (out.result?.awaiting_answer === true) awaitingAnswer = true;
            emit("tool_result", { id: call.id, name: call.name, ui: out.ui, ok: out.result?.ok !== false, ...(flow && out.result?.ok === false && typeof out.result?.error === "string" ? { error: out.result.error.slice(0, 200) } : {}) });
            const content = JSON.stringify(out.result).slice(0, MAX_TOOL_RESULT_CHARS);
            const toolMessage = { role: "tool", tool_call_id: call.id, content };
            messages.push(toolMessage);
            await persist({ role: "tool", openai: toolMessage, parts: out.ui ? [{ type: "tool", name: call.name, ui: out.ui }] : [] });
        }
        // a question card is on screen: the turn ends here and the person's answer starts the next one
        if (awaitingAnswer) return { aborted: false, steps: step + 1, awaitingAnswer: true };
    }

    // The model kept calling tools. Say so rather than going silent.
    const note = "I used up my step limit on this one. Tell me which part to continue with.";
    emit("text", { delta: note });
    const assistant = { role: "assistant", content: note };
    await persist({ role: "assistant", openai: assistant, parts: [{ type: "text", text: note }] });
    return { aborted: false, steps: maxSteps, limited: true };
}
