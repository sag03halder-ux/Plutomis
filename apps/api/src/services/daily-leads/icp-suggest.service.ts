import { GROQ_JSON_MODEL, groqChatJson } from "../ai/groq.js";
import type { Icp } from "../../lib/icp.js";

export type IcpSuggestion = Partial<Pick<Icp, "job_keywords" | "decision_maker_titles" | "industries" | "headcount_min" | "headcount_max">>;

const MIN_DESCRIPTION = 10;
const MAX_DESCRIPTION = 1000;

const words = (value: unknown, min: number, max: number, count: number): string[] => {
    if (!Array.isArray(value)) return [];
    const out: string[] = [];
    for (const v of value) {
        const text = typeof v === "string" ? v.replace(/[\r\n]+/g, " ").trim() : "";
        if (text.length >= min && text.length <= max && !out.some((o) => o.toLowerCase() === text.toLowerCase())) out.push(text);
        if (out.length >= count) break;
    }
    return out;
};
const size = (v: unknown): number | undefined => (typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 1_000_000 ? v : undefined);

/** Makes whatever the model returned fit the ICP rules, dropping what does not, so a bad answer never reaches the form. Pure. */
export function sanitizeSuggestion(raw: unknown): IcpSuggestion {
    const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const out: IcpSuggestion = {};
    const jobs = words(r.job_keywords, 2, 80, 5);
    if (jobs.length) out.job_keywords = jobs;
    const titles = words(r.decision_maker_titles, 2, 60, 12);
    if (titles.length) out.decision_maker_titles = titles;
    const industries = words(r.industries, 2, 80, 10);
    if (industries.length) out.industries = industries;
    const min = size(r.headcount_min);
    const max = size(r.headcount_max);
    if (min !== undefined && max !== undefined && min > max) return out;      // contradictory: leave the size out
    if (min !== undefined) out.headcount_min = min;
    if (max !== undefined) out.headcount_max = max;
    return out;
}

type Llm = (o: { prompt: string; maxTokens?: number; temperature?: number; model?: string }) => Promise<unknown>;

/** The model the product already uses, then one that is widely available, in case an account has no access to the first. */
const FALLBACK_MODEL = "openai/gpt-oss-20b";
export const suggestionModels = (): string[] => [...new Set([process.env.ICP_SUGGEST_MODEL, GROQ_JSON_MODEL, FALLBACK_MODEL].filter((m): m is string => !!m))];
/** A missing or rejected model is a reason to try the next one; a rate limit or an outage is not. */
const triesNextModel = (err: any) => err?.status === 404 || err?.status === 400;

/** Suggests an ICP from a plain description of what the user sells and to whom. */
export async function suggestIcp(description: unknown, llm: Llm = groqChatJson as any, models: string[] = suggestionModels()): Promise<IcpSuggestion> {
    const text = typeof description === "string" ? description.trim() : "";
    if (text.length < MIN_DESCRIPTION) throw Object.assign(new Error("Describe what you sell in a sentence or two"), { statusCode: 400 });
    if (text.length > MAX_DESCRIPTION) throw Object.assign(new Error("Keep the description under 1000 characters"), { statusCode: 400 });
    const prompt = `You help a salesperson define the ideal customer for LinkedIn outreach. They describe what they sell:\n"""${text.replace(/"""/g, "'")}"""\n\n` +
        `Return JSON only, with these keys:\n` +
        `- "job_keywords": up to 5 LinkedIn job titles that a company would be hiring for when it needs what is sold (for example "head of sales")\n` +
        `- "decision_maker_titles": up to 8 titles of the people who decide to buy\n` +
        `- "industries": up to 6 LinkedIn industry names that fit\n` +
        `- "headcount_min" and "headcount_max": the company size that fits, as whole numbers of employees\n` +
        `Use plain job titles and industry names, no explanations.`;
    let lastError: unknown = new Error("no model to ask");
    for (const model of models) {
        try {
            return sanitizeSuggestion(await llm({ prompt, maxTokens: 600, temperature: 0.3, model }));
        } catch (err) {
            lastError = err;
            if (!triesNextModel(err)) throw err;
        }
    }
    throw lastError;
}
