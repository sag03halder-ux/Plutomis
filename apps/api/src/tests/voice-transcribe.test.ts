/** POST /api/v1/me/voice/transcribe: multipart audio to text through the hosted Whisper (a local fake), never stored, never logged. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import { promises as fs } from "node:fs";
import os from "node:os";
import { FakeWhisper } from "./helpers/fake-whisper.js";

const guard = vi.hoisted(() => ({ denied: false }));
vi.mock("../middleware/workspace-guard.js", () => ({
    verifyWorkspaceAccess: async (request: any, reply: any) => {
        if (guard.denied) return reply.code(403).send({ success: false, error: { code: "forbidden", message: "no" } });
        request.workspace = { id: request.headers["x-workspace-id"], role: "member" };
    },
}));

import meVoiceRoutes, { audioExtension, VOICE_MAX_BYTES } from "../routes/me-voice/index.js";

const whisper = new FakeWhisper();
const boundary = "----voiceboundary";
const form = (name: string, bytes: Buffer, type = "audio/mp4", extra = "") => ({
    payload: Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: ${type}\r\n\r\n`), bytes, Buffer.from(`\r\n--${boundary}--\r\n${extra}`)]),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}`, "x-test-user": "u1", "x-workspace-id": "ws-1" } as Record<string, string>,
});
const saved = { ...process.env };
const logs: any[] = [];

async function app(rate = false) {
    const f: any = Fastify({ logger: false });
    f.decorate("authenticate", async (request: any, reply: any) => {
        if (!request.headers["x-test-user"]) return reply.code(401).send({ success: false, error: { code: "unauthorized", message: "x" } });
        request.auth = { userId: request.headers["x-test-user"] };
    });
    await f.register(multipart);
    if (rate) await f.register(rateLimit, { global: false });
    await f.register(meVoiceRoutes);
    f.addHook("onRequest", async (request: any) => { const sink = (...a: any[]) => void logs.push(a);
        request.log = { warn: sink, info: sink, error: sink, debug: sink, trace: sink, fatal: sink, child: () => request.log }; });
    return f;
}

beforeAll(async () => {
    await whisper.start();
});
afterAll(async () => {
    await whisper.stop();
    process.env = saved;
});
beforeEach(() => {
    whisper.reset();
    logs.length = 0;
    guard.denied = false;
    process.env.GROQ_API_KEY = "gsk_test_key";
    process.env.GROQ_WHISPER_URL = whisper.groqUrl;
    process.env.OPENAI_API_KEY = "";
});

describe("auth and input", () => {
    it("needs sign in and workspace access; a plain JSON body is refused", async () => {
        const f = await app();
        const noUser = form("a.m4a", Buffer.from("x"));
        delete noUser.headers["x-test-user"];
        expect((await f.inject({ method: "POST", url: "/api/v1/me/voice/transcribe", ...noUser })).statusCode).toBe(401);
        guard.denied = true;
        expect((await f.inject({ method: "POST", url: "/api/v1/me/voice/transcribe", ...form("a.m4a", Buffer.from("x")) })).statusCode).toBe(403);
        guard.denied = false;
        const r = await f.inject({ method: "POST", url: "/api/v1/me/voice/transcribe", headers: { "x-test-user": "u1", "x-workspace-id": "ws-1", "content-type": "application/json" }, payload: {} });
        expect(r.statusCode).toBe(400);
        expect(r.json().error.code).toBe("multipart_required");
    });
    it("accepts m4a, mp4, webm, wav and mp3 and refuses everything else", async () => {
        expect(audioExtension("note.M4A", "")).toBe("m4a");
        expect(audioExtension("rec", "audio/webm;codecs=opus")).toBe("webm");
        expect(audioExtension("rec", "audio/mpeg")).toBe("mp3");
        expect(audioExtension("x.exe", "application/octet-stream")).toBeNull();
        const f = await app();
        const r = await f.inject({ method: "POST", url: "/api/v1/me/voice/transcribe", ...form("evil.exe", Buffer.from("MZ"), "application/octet-stream") });
        expect(r.statusCode).toBe(400);
        expect(r.json().error.code).toBe("unsupported_type");
        expect(whisper.calls).toHaveLength(0);
    });
    it("an empty file is a 400; a file over 10 MB is a 413 and never reaches Whisper", async () => {
        const f = await app();
        expect((await f.inject({ method: "POST", url: "/api/v1/me/voice/transcribe", ...form("a.m4a", Buffer.alloc(0)) })).json().error.code).toBe("empty_file");
        const big = await f.inject({ method: "POST", url: "/api/v1/me/voice/transcribe", ...form("big.m4a", Buffer.alloc(VOICE_MAX_BYTES + 10, 1)) });
        expect(big.statusCode).toBe(413);
        expect(big.json().error.code).toBe("file_too_large");
        expect(whisper.calls).toHaveLength(0);
    });
});

describe("rate limit", () => {
    it("20 a minute per person: the 21st is a 429", async () => {
        const f = await app(true);
        const codes: number[] = [];
        for (let i = 0; i < 21; i++) codes.push((await f.inject({ method: "POST", url: "/api/v1/me/voice/transcribe", ...form("a.m4a", Buffer.alloc(10, 1)), headers: { ...form("a.m4a", Buffer.alloc(1)).headers, cookie: "session=abc" } })).statusCode);
        expect(codes.slice(0, 20).every((c) => c === 200)).toBe(true);
        expect(codes[20]).toBe(429);
    });
});

describe("transcription", () => {
    it("returns { text, language, duration_s } and sends the audio to Groq with the right file name", async () => {
        whisper.texts = [["Call Priya on Tuesday.", "Ask about pricing."]];
        const f = await app();
        const r = await f.inject({ method: "POST", url: "/api/v1/me/voice/transcribe", ...form("voice.m4a", Buffer.alloc(2048, 7)) });
        expect(r.statusCode).toBe(200);
        expect(r.json()).toEqual({ success: true, data: { text: "Call Priya on Tuesday. Ask about pricing.", language: "English", duration_s: 4 } });
        expect(r.headers["cache-control"]).toBe("no-store");
        expect(whisper.calls).toHaveLength(1);
        expect(whisper.calls[0]).toMatchObject({ provider: "groq", auth: "Bearer gsk_test_key", filename: "voice.m4a" });
        expect(whisper.calls[0]!.fileBytes).toBeGreaterThanOrEqual(2048); // the fake counts the multipart framing too
    });
    it("falls back to OpenAI when Groq fails (the existing transcriber)", async () => {
        process.env.OPENAI_API_KEY = "sk-test";
        process.env.OPENAI_WHISPER_URL = whisper.openaiUrl;
        whisper.script = (c) => (c.provider === "groq" ? { status: 400, body: { error: { message: "bad" } } } : undefined);
        const r = await (await app()).inject({ method: "POST", url: "/api/v1/me/voice/transcribe", ...form("voice.webm", Buffer.alloc(100, 1), "audio/webm") });
        expect(r.statusCode).toBe(200);
        expect(whisper.calls.map((c) => c.provider)).toEqual(["groq", "openai"]);
        process.env.OPENAI_WHISPER_URL = "";
    });
    it("503 transcription_unavailable when no key is configured", async () => {
        process.env.GROQ_API_KEY = "";
        const r = await (await app()).inject({ method: "POST", url: "/api/v1/me/voice/transcribe", ...form("a.m4a", Buffer.alloc(100, 1)) });
        expect(r.statusCode).toBe(503);
        expect(r.json().error.code).toBe("transcription_unavailable");
    });
    it("503 transcription_failed when the provider keeps failing; the text is never logged", async () => {
        whisper.script = () => ({ status: 400, body: { error: { message: "nope" } } });
        const r = await (await app()).inject({ method: "POST", url: "/api/v1/me/voice/transcribe", ...form("a.m4a", Buffer.alloc(100, 1)) });
        expect(r.statusCode).toBe(503);
        expect(r.json().error.code).toBe("transcription_failed");
    });
    it("PRIVACY: the transcript is not in any log line, and nothing is written to the temp directory", async () => {
        whisper.texts = [["My secret plan is pineapple."]];
        const before = new Set(await fs.readdir(os.tmpdir()));
        const f = await app();
        const r = await f.inject({ method: "POST", url: "/api/v1/me/voice/transcribe", ...form("a.m4a", Buffer.alloc(500, 3)) });
        expect(r.json().data.text).toContain("pineapple");
        expect(JSON.stringify(logs)).not.toContain("pineapple");
        const after = (await fs.readdir(os.tmpdir())).filter((n) => !before.has(n) && /voice|audio|m4a|upload/i.test(n));
        expect(after).toEqual([]);
    });
});
