/**
 * One JSON answer from the model for the Brain: a call through the meter (budget), a reply that must pass the caller's parser, and one repair
 * attempt when it does not. The model client is injected (`LlmFn` of services/bot/llm.ts), so tests use a fake and nothing here imports a provider.
 * Nothing the model returns is executed: the callers turn it into proposals and findings that a person decides on.
 * Prompts and replies are never logged.
 */
import type { ChatMsg, LlmFn } from "../bot/llm.js";
import { BudgetError, type Meter } from "./settings.service.js";

export class ModelUnavailable extends Error {
    constructor(message: string) {
        super(message);
        this.name = "ModelUnavailable";
    }
}

export async function askJson<T>(
    llm: LlmFn, meter: Meter,
    a: { system: string; user: string; parse: (reply: string) => T | null; maxTokens?: number; userId?: string | null },
): Promise<{ value: T; model: string }> {
    let convo: ChatMsg[] = [{ role: "system", content: a.system }, { role: "user", content: a.user }];
    let model = "";
    for (let attempt = 0; attempt < 2; attempt++) {
        await meter.before();
        let res;
        try {
            res = await llm({ role: "writer", messages: convo, temperature: 0.1, maxTokens: a.maxTokens ?? 3000, userId: a.userId ?? null, sessionId: null, jsonMode: true });
        } catch (err: any) {
            if (err instanceof BudgetError) throw err;
            throw new ModelUnavailable(String(err?.message ?? "The model could not be reached").slice(0, 160));
        }
        await meter.after(res.tokensIn, res.tokensOut);
        model = res.model;
        const value = a.parse(res.text);
        if (value !== null) return { value, model };
        convo = [...convo.slice(0, 2), { role: "assistant", content: res.text.slice(0, 3000) }, { role: "user", content: "That was not a valid JSON object in the required shape. Reply with the JSON object only." }];
    }
    throw new ModelUnavailable("The model did not return a valid answer");
}

export function jsonObject(reply: string): unknown | null {
    const text = String(reply ?? "");
    const a = text.indexOf("{");
    const b = text.lastIndexOf("}");
    if (a < 0 || b <= a) return null;
    try { return JSON.parse(text.slice(a, b + 1)); } catch { return null; }
}
