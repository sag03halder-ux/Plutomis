/**
 * What one chat turn runs with: the token diet flags, which model, how many output tokens and the reasoning effort. The chat route calls this once per
 * message. With every diet flag off the answer is what the route always chose (the build model with 8,000 output tokens for the build focus,
 * otherwise the everyday model with the loop's default), so nothing changes until the diet is switched on (token-diet.ts).
 */
import { AGENT_BUILD_MAX_TOKENS, AGENT_BUILD_MODEL, AGENT_MODEL } from "./openai-client.js";
import { needsBuildModel } from "./tool-focus.js";
import { reasoningEffortFor, resolveDietFlags, type DietFlags } from "./token-diet.js";

export type TurnPlan = { diet: DietFlags; building: boolean; model: string; maxOutputTokens: number | undefined; reasoningEffort: "none" | undefined };

export function planAgentTurn(message: string, history: any[], workspaceEfficient: boolean, env: Record<string, string | undefined> = process.env): TurnPlan {
    const diet = resolveDietFlags(workspaceEfficient, env);
    const building = needsBuildModel(message, history, diet);
    const model = building ? AGENT_BUILD_MODEL : AGENT_MODEL;
    // everyday turns only: the build model keeps its own default reasoning
    return { diet, building, model, maxOutputTokens: building ? AGENT_BUILD_MAX_TOKENS : undefined, reasoningEffort: building ? undefined : reasoningEffortFor(model, diet) };
}
