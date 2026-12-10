/**
 * Summary of a transcript with the existing LLM client (services/bot/llm.ts). The transcript is untrusted data: it is quoted inside
 * a delimited block, the system prompt says it can never instruct, the answer must be a JSON object that passes `summarySchema`, and
 * nothing the model returns is executed or applied (the suggested outcome is only a suggestion the person may apply). One repair
 * attempt when the first reply does not validate; a long call is summarized in parts and the parts are combined.
 */
import type { ChatMsg, LlmFn } from "../bot/llm.js";
import { buildSummaryMessages, parseSummary, splitTranscriptText, transcriptToText, type MeetingSummary, type TranscriptSegment } from "../../lib/meeting-notes.js";

export const PART_CHARS = 36_000;

export class SummaryError extends Error {
    retryable: boolean;
    constructor(message: string, retryable: boolean) {
        super(message);
        this.name = "SummaryError";
        this.retryable = retryable;
    }
}

async function askOnce(llm: LlmFn, messages: ChatMsg[], userId: string | null): Promise<{ summary: MeetingSummary; model: string }> {
    let model = "";
    let convo: ChatMsg[] = messages;
    for (let attempt = 0; attempt < 2; attempt++) {
        const res = await llm({ role: "writer", messages: convo, temperature: 0.2, maxTokens: 2500, userId, sessionId: null });
        model = res.model;
        const parsed = parseSummary(res.text);
        if (parsed) return { summary: parsed, model };
        convo = [...messages, { role: "assistant" as const, content: res.text.slice(0, 4000) }, { role: "user" as const, content: "That was not a valid JSON object with the required keys. Reply with the JSON object only." }];
    }
    throw new SummaryError("The model did not return a valid summary", false);
}

export async function summarizeTranscript(llm: LlmFn, segments: TranscriptSegment[], ctx: { attendee?: string | null; startedAt?: string | null; userId?: string | null } = {}): Promise<{ summary: MeetingSummary; model: string }> {
    const text = transcriptToText(segments);
    if (!text.trim()) throw new SummaryError("There is no transcript to summarize", false);
    const parts = splitTranscriptText(text, PART_CHARS);
    try {
        if (parts.length === 1) return await askOnce(llm, buildSummaryMessages(parts[0], ctx), ctx.userId ?? null);
        const partials: string[] = [];
        for (let i = 0; i < parts.length; i++) {
            const { summary } = await askOnce(llm, buildSummaryMessages(`(Part ${i + 1} of ${parts.length} of one call)\n${parts[i]}`, ctx), ctx.userId ?? null);
            partials.push(`Part ${i + 1}: ${JSON.stringify(summary)}`);
        }
        return await askOnce(llm, buildSummaryMessages(`Notes written for consecutive parts of ONE call. Combine them into one set of notes:\n${partials.join("\n")}`, ctx), ctx.userId ?? null);
    } catch (err: any) {
        if (err instanceof SummaryError) throw err;
        throw new SummaryError(`Summary failed: ${String(err?.message ?? err).slice(0, 120)}`, err?.retryable !== false);
    }
}
