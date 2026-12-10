/**
 * Hosted Whisper over the OpenAI-compatible audio transcriptions endpoint: Groq (whisper-large-v3-turbo) first, OpenAI (whisper-1)
 * as the fallback. `verbose_json` returns segments with start and end in seconds. Audio goes to the provider, nothing else does, and
 * nothing here logs audio, text or keys: errors carry the provider name and the HTTP status only.
 */
import type { RawSegment } from "../../lib/meeting-notes.js";
import { providerKeys, providerMaxBytes } from "./config.js";
import { reportModelUsage } from "../ai-credits/meter.js";

export type TranscribeInput = { bytes: Buffer; filename: string; mime: string };
export type TranscribeOutput = { segments: RawSegment[]; language: string | null; duration_s: number | null; provider: "groq" | "openai"; model: string };
export type TranscribeFn = (input: TranscribeInput) => Promise<TranscribeOutput>;

export class TranscribeError extends Error {
    retryable: boolean;
    code: string;
    constructor(code: string, message: string, retryable: boolean) {
        super(message);
        this.name = "TranscribeError";
        this.code = code;
        this.retryable = retryable;
    }
}

export const GROQ_URL = "https://api.groq.com/openai/v1";
export const OPENAI_URL = "https://api.openai.com/v1";
export const GROQ_MODEL = "whisper-large-v3-turbo";
export const OPENAI_MODEL = "whisper-1";

type Provider = { name: "groq" | "openai"; base: string; key: string; model: string };
export type TranscriberOpts = { fetch?: typeof fetch; env?: NodeJS.ProcessEnv; sleep?: (ms: number) => Promise<void>; timeoutMs?: number };

/** The response of either provider with `response_format=verbose_json`, reduced to what we use. */
export function parseVerbose(json: any): { segments: RawSegment[]; language: string | null; duration_s: number | null } {
    const duration = Number.isFinite(Number(json?.duration)) ? Number(json.duration) : null;
    let segments: RawSegment[] = [];
    if (Array.isArray(json?.segments)) {
        segments = json.segments
            .filter((s: any) => typeof s?.text === "string" && Number.isFinite(Number(s.start)) && Number.isFinite(Number(s.end)))
            .map((s: any) => ({ start: Number(s.start), end: Number(s.end), text: s.text, no_speech_prob: Number.isFinite(Number(s.no_speech_prob)) ? Number(s.no_speech_prob) : undefined, avg_logprob: Number.isFinite(Number(s.avg_logprob)) ? Number(s.avg_logprob) : undefined }));
    } else if (typeof json?.text === "string" && json.text.trim()) {
        segments = [{ start: 0, end: duration ?? 0, text: json.text }];
    }
    return { segments, language: typeof json?.language === "string" ? json.language.slice(0, 16) : null, duration_s: duration };
}

export function createWhisperTranscriber(opts: TranscriberOpts = {}): TranscribeFn {
    const doFetch = opts.fetch ?? fetch;
    const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    return async (input) => {
        if (input.bytes.length > providerMaxBytes(opts.env ?? process.env)) throw new TranscribeError("too_large", "This audio is larger than the provider accepts in one request", false);
        const env = opts.env ?? process.env;
        const keys = providerKeys(env);
        const providers: Provider[] = [];
        if (keys.groq) providers.push({ name: "groq", base: (env.GROQ_WHISPER_URL?.trim() || GROQ_URL).replace(/\/$/, ""), key: keys.groq, model: env.GROQ_WHISPER_MODEL?.trim() || GROQ_MODEL });
        if (keys.openai) providers.push({ name: "openai", base: (env.OPENAI_WHISPER_URL?.trim() || OPENAI_URL).replace(/\/$/, ""), key: keys.openai, model: env.OPENAI_WHISPER_MODEL?.trim() || OPENAI_MODEL });
        if (providers.length === 0) throw new TranscribeError("no_provider", "No transcription provider is configured", false);

        let last: TranscribeError | null = null;
        for (const p of providers) {
            for (let attempt = 0; attempt < 2; attempt++) {
                try {
                    const form = new FormData();
                    form.append("file", new Blob([new Uint8Array(input.bytes)], { type: input.mime }), input.filename);
                    form.append("model", p.model);
                    form.append("response_format", "verbose_json");
                    form.append("timestamp_granularities[]", "segment");
                    form.append("temperature", "0");
                    const res = await doFetch(`${p.base}/audio/transcriptions`, { method: "POST", headers: { authorization: `Bearer ${p.key}` }, body: form, signal: AbortSignal.timeout(opts.timeoutMs ?? 5 * 60_000) });
                    if (!res.ok) {
                        const retryable = res.status === 429 || res.status >= 500;
                        last = new TranscribeError(`${p.name}_${res.status}`, `${p.name} answered ${res.status}`, retryable);
                        if (retryable && attempt === 0) {
                            const wait = Math.min(10_000, Number(res.headers.get("retry-after")) * 1000 || 1500);
                            await sleep(wait);
                            continue;
                        }
                        break;
                    }
                    const parsed = parseVerbose(await res.json());
                    reportModelUsage({ kind: "audio", provider: p.name, model: p.model, audioSeconds: parsed.duration_s ?? 0 });
                    return { ...parsed, provider: p.name, model: p.model };
                } catch (err: any) {
                    last = new TranscribeError(`${p.name}_network`, `${p.name} could not be reached (${err?.name === "TimeoutError" ? "timeout" : "network"})`, true);
                    if (attempt === 0) await sleep(1500);
                }
            }
        }
        throw last ?? new TranscribeError("failed", "Transcription failed", true);
    };
}
