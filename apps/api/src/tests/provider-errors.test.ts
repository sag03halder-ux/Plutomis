import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../services/ops-recorder.service.js", () => ({ recordUnipileEvent: vi.fn(), unipileAccountFromUrl: () => null }));

const { LinkedInServiceError, plainLinkedInMessage, plainUpstreamMessage, upstreamStatus } = await import("../lib/provider-errors.js");
const { unipileFetch } = await import("../lib/unipile.js");
const { classifyUnipileError, LinkedInRateLimited } = await import("../lib/linkedin-limits.js");
const { buildDisclosure, transcriptionServiceName } = await import("../lib/meeting-notes.js");

const PROVIDER_NAMES = /unipile|groq|openai|apify|cloudflare/i;

describe("errors from the connection service are plain words", () => {
    const realFetch = globalThis.fetch;
    beforeEach(() => {
        process.env.UNIPILE_API_KEY = "k";
        process.env.UNIPILE_API_URL = "https://api1.unipile.test";
    });
    afterEach(() => {
        globalThis.fetch = realFetch;
    });

    it("no status produces a message that names the provider", () => {
        for (let status = 100; status < 600; status++) {
            expect(plainLinkedInMessage(status)).not.toMatch(PROVIDER_NAMES);
            expect(plainLinkedInMessage(status, "email")).not.toMatch(PROVIDER_NAMES);
            expect(plainLinkedInMessage(status)).toContain(`(${status})`);
        }
    });

    it("a refused call throws the plain message, keeps the raw answer in `detail`, and carries the status for control flow", async () => {
        const raw = '{"type":"errors/invalid_account","title":"Unipile could not use account uni-123"}';
        globalThis.fetch = vi.fn(async () => new Response(raw, { status: 400 })) as any;
        const err: any = await unipileFetch("/api/v1/users/someone").catch((e) => e);
        expect(err).toBeInstanceOf(LinkedInServiceError);
        expect(err.message).toBe("LinkedIn did not accept the request (400). Try again in a few minutes.");
        expect(err.message).not.toMatch(PROVIDER_NAMES);
        expect(String(err)).not.toMatch(PROVIDER_NAMES);
        expect(err.status).toBe(400);
        expect(err.detail).toBe(raw);
        expect(upstreamStatus(err)).toBe(400);
        expect(plainUpstreamMessage(err)).toBe(err.message);
    });

    it("a 429 is still recognised as a rate limit, by status, so a run still stops", async () => {
        globalThis.fetch = vi.fn(async () => new Response("slow down", { status: 429 })) as any;
        const err = await unipileFetch("/api/v1/users/someone").catch((e) => e);
        expect(classifyUnipileError(err)).toBeInstanceOf(LinkedInRateLimited);
        expect(classifyUnipileError(new LinkedInServiceError(500, "boom"))).toBeInstanceOf(LinkedInServiceError);
    });

    it("an email call says 'your email provider', not LinkedIn", async () => {
        globalThis.fetch = vi.fn(async () => new Response("no", { status: 415 })) as any;
        const err: any = await unipileFetch("/api/v1/emails", { method: "POST" }).catch((e) => e);
        expect(err.message).toBe("Your email provider did not accept the request (415). Try again in a few minutes.");
    });

    it("other errors show a general message, never their own text", () => {
        expect(plainUpstreamMessage(new Error("UNIPILE_API_KEY and UNIPILE_API_URL are required"))).toBe("LinkedIn could not be reached right now. Try again in a few minutes.");
        expect(upstreamStatus(new Error("Unipile 500"))).toBeNull();
    });
});

describe("the meeting-notes disclosure names the transcription service this installation uses", () => {
    it("both keys: Groq with OpenAI as the fallback; one key: only that one; none: a plain phrase", () => {
        expect(transcriptionServiceName({ GROQ_API_KEY: "g", OPENAI_API_KEY: "o" } as any)).toBe("Groq, or OpenAI as a fallback");
        expect(transcriptionServiceName({ GROQ_API_KEY: "g" } as any)).toBe("Groq");
        expect(transcriptionServiceName({ OPENAI_API_KEY: "o" } as any)).toBe("OpenAI");
        expect(transcriptionServiceName({} as any)).not.toMatch(/Groq|OpenAI/);
        const text = buildDisclosure({ OPENAI_API_KEY: "o" } as any).points.join(" ");
        expect(text).toContain("(OpenAI)");
        expect(text).not.toContain("Groq");
    });
});
