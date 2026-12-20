/**
 * Shared PostHog client for AI Observability. The wrapped LLM clients in
 * src/services/ai/*.ts, src/services/bot/llm.ts, src/services/agent/openai-client.ts
 * and src/lib/profile-analysis-llm.ts pass this to @posthog/ai so $ai_generation
 * events land in one place.
 *
 * PRIVACY: prompts and answers carry customer data (email bodies, LinkedIn
 * messages, meeting transcripts). This client therefore runs in privacy mode by
 * default: PostHog gets the metadata (model, provider, tokens, latency, cost,
 * distinct id, trace id and the caller's posthogProperties) but never the
 * content. 
 *
 * Why two layers (verified against @posthog/ai 8.8.1 and posthog-node 5.50):
 *  1. The wrapper decides to redact with `client.privacy_mode || params.posthogPrivacyMode`.
 *     posthog-node's `privacyMode` constructor option is typed but never sets
 *     `privacy_mode` at runtime, so passing it does nothing. We define the
 *     `privacy_mode` property on the client ourselves.
 *  2. A `before_send` hook nulls the content properties of every `$ai_*` event
 *     right before it is queued. It does not depend on the wrapper's field names
 *     staying put, covers events built by other code paths, and also strips the
 *     message of `$ai_error` (provider errors can echo the request or the
 *     generated text, e.g. Groq "failed_generation").
 * A per-call `posthogPrivacyMode: false` cannot opt a call back in.
 *
 * Opt-in for debugging: POSTHOG_AI_CAPTURE_CONTENT=true records full content,
 * but only when NODE_ENV (trimmed, lowercased) is exactly "development" or
 * "test". It fails closed: for any other value (production, "Production",
 * "prod", unset, ...) the flag is ignored and a warning is logged once.
 *
 * Reuses the same POSTHOG_HOST / POSTHOG_PROJECT_API_KEY env vars as
 * src/plugins/posthog.ts.
 */
import { PostHog } from "posthog-node";

/** Event properties that hold prompt or answer text. */
export const AI_CONTENT_PROPERTY_KEYS = ["$ai_input", "$ai_output_choices", "$ai_input_state", "$ai_output_state"] as const;

/** Free-text fields of a `$exception` event (exception values can quote the prompt; frames can carry source lines and local variables). */
const EXCEPTION_MESSAGE_KEYS = ["$exception_message", "$exception_values"] as const;
const STACK_FRAME_TEXT_KEYS = ["context_line", "pre_context", "post_context", "vars"] as const;

/** NODE_ENV values (after trim and lowercase) in which the content opt-in is honoured. */
const CONTENT_CAPTURE_ENVS = new Set(["development", "test"]);

/** Fields of a provider error that are safe to keep (no free text). */
const SAFE_ERROR_FIELDS = ["name", "status", "statusCode", "code", "type"] as const;

type Env = Record<string, string | undefined>;

/**
 * Whether full prompt/answer content may be sent to PostHog. Default false.
 * `POSTHOG_AI_CAPTURE_CONTENT=true` turns it on only when NODE_ENV is exactly
 * "development" or "test" (trimmed, case-insensitive). Anything else, including
 * unset, is refused: it returns false and `onRefused` is called (the caller logs once).
 */
export function resolveAiCaptureContent(env: Env = process.env, onRefused?: (message: string) => void): boolean {
    if (String(env.POSTHOG_AI_CAPTURE_CONTENT ?? "").trim().toLowerCase() !== "true")
        return false;
    if (!CONTENT_CAPTURE_ENVS.has(String(env.NODE_ENV ?? "").trim().toLowerCase())) {
        onRefused?.(`POSTHOG_AI_CAPTURE_CONTENT=true is only honoured when NODE_ENV is development or test (NODE_ENV=${JSON.stringify(env.NODE_ENV ?? null)}); LLM prompts and answers are NOT sent to PostHog.`);
        return false;
    }
    return true;
}

/** Keep only the non-free-text fields of a stringified provider error. */
function redactAiError(raw: unknown): unknown {
    if (typeof raw !== "string")
        return raw;
    try {
        const parsed = JSON.parse(raw);
        const safe: Record<string, unknown> = { redacted: true };
        if (parsed && typeof parsed === "object") {
            for (const key of SAFE_ERROR_FIELDS) {
                const value = (parsed as Record<string, unknown>)[key];
                if (typeof value === "string" || typeof value === "number")
                    safe[key] = value;
            }
        }
        return JSON.stringify(safe);
    }
    catch {
        return JSON.stringify({ redacted: true });
    }
}

/** Keeps type, module, mechanism and frame locations of an exception; drops its message, source lines and local variables. */
function scrubExceptionProperties(source: Record<string, any>): Record<string, any> {
    const properties: Record<string, any> = { ...source };
    for (const key of EXCEPTION_MESSAGE_KEYS) {
        if (key in properties)
            delete properties[key];
    }
    if (Array.isArray(properties.$exception_list)) {
        properties.$exception_list = properties.$exception_list.map((ex: any) => {
            if (!ex || typeof ex !== "object")
                return ex;
            const { value: _value, ...rest } = ex;
            if (Array.isArray(rest.stacktrace?.frames)) {
                rest.stacktrace = {
                    ...rest.stacktrace,
                    frames: rest.stacktrace.frames.map((frame: any) => {
                        if (!frame || typeof frame !== "object")
                            return frame;
                        const copy = { ...frame };
                        for (const key of STACK_FRAME_TEXT_KEYS)
                            delete copy[key];
                        return copy;
                    }),
                };
            }
            return rest;
        });
    }
    return properties;
}

/**
 * Returns a copy of an event with content removed: `$ai_*` events get their content properties nulled, `$exception` events lose
 * their free text (so enabling exception autocapture on this client later cannot leak prompt text); other events pass through.
 */
export function scrubAiEvent<T extends { event?: string; properties?: Record<string, any> } | null>(event: T): T {
    if (!event || typeof event.event !== "string" || !event.properties)
        return event;
    if (event.event === "$exception")
        return { ...event, properties: scrubExceptionProperties(event.properties) };
    if (!event.event.startsWith("$ai_"))
        return event;
    const properties: Record<string, any> = { ...event.properties };
    for (const key of AI_CONTENT_PROPERTY_KEYS) {
        if (key in properties)
            properties[key] = null;
    }
    if ("$ai_error" in properties)
        properties.$ai_error = redactAiError(properties.$ai_error);
    return { ...event, properties };
}

export interface AiPostHogOptions {
    apiKey?: string;
    host?: string;
    env?: Env;
    /** Where the one-time production-refusal warning goes. Defaults to console.warn. */
    warn?: (message: string) => void;
    /** Extra posthog-node options (tests inject `fetch`, `flushAt`, ...). */
    clientOptions?: Record<string, unknown>;
}

/** Builds a PostHog client that is in privacy mode unless content capture is explicitly (and safely) enabled. */
export function createAiPostHogClient(options: AiPostHogOptions = {}): PostHog {
    const env = options.env ?? process.env;
    const warn = options.warn ?? ((m: string) => console.warn(`[posthog-ai] ${m}`));
    let warned = false;
    // Evaluated per event so the env flag is honoured as the process sees it, and the warning fires once.
    const captureContent = () => resolveAiCaptureContent(env, (m) => {
        if (!warned) {
            warned = true;
            warn(m);
        }
    });
    // Do not turn on `enableExceptionAutocapture` or `enableFullAiCapture` here without checking what it sends: the first
    // sends exception text, the second routes AI events to a full-content endpoint; before_send scrubs both, but keep it that way.
    const client = new PostHog(options.apiKey ?? "", {
        host: options.host,
        ...options.clientOptions,
        before_send: (event: any) => (captureContent() ? event : scrubAiEvent(event)),
    } as any);
    // Read by @posthog/ai (`client.privacy_mode || posthogPrivacyMode`) before it touches any input or output.
    Object.defineProperty(client, "privacy_mode", { get: () => !captureContent(), configurable: true });
    return client;
}

// Plutomis Community: PostHog is optional. With no POSTHOG_PROJECT_API_KEY the client is created disabled and sends nothing.
const posthogKey = (process.env.POSTHOG_PROJECT_API_KEY ?? "").trim();
export const posthogAI = createAiPostHogClient({
    apiKey: posthogKey || "disabled",
    host: process.env.POSTHOG_HOST || "https://us.i.posthog.com",
    clientOptions: { disabled: !posthogKey },
});
