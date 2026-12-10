/**
 * A local stand-in for the hosted Whisper endpoints (Groq and OpenAI share the OpenAI audio transcriptions API). It answers with the
 * providers' real `verbose_json` shape (task, language, duration, text, segments[] with id, seek, start, end, text, tokens, temperature,
 * avg_logprob, compression_ratio, no_speech_prob; Groq adds x_groq) and records what was asked: provider, model, bearer, file size.
 * It never stores the audio.
 */
import http from "node:http";

export type FakeWhisperCall = { provider: "groq" | "openai"; model: string; auth: string; fileBytes: number; filename: string; responseFormat: string; granularities: string };
type Script = (call: FakeWhisperCall, n: number) => { status?: number; body?: any; retryAfter?: number } | void;

export class FakeWhisper {
    server!: http.Server;
    port = 0;
    calls: FakeWhisperCall[] = [];
    script: Script = () => {};
    /** text per call number, used by the default success answer */
    texts: string[][] = [];
    get groqUrl() { return `http://127.0.0.1:${this.port}/groq/openai/v1`; }
    get openaiUrl() { return `http://127.0.0.1:${this.port}/openai/v1`; }

    async start(port = 0) {
        this.server = http.createServer(async (req, res) => {
            const chunks: Buffer[] = [];
            for await (const c of req) chunks.push(c as Buffer);
            const raw = Buffer.concat(chunks);
            const provider = req.url!.startsWith("/groq") ? "groq" : "openai";
            const field = (name: string) => new RegExp(`name="${name.replace(/[[\]]/g, "\\$&")}"\\r\\n\\r\\n([^\\r]*)`).exec(raw.toString("latin1"))?.[1] ?? "";
            const filePart = /name="file"; filename="([^"]*)"\r\nContent-Type: [^\r]*\r\n\r\n/.exec(raw.toString("latin1"));
            const start = filePart ? filePart.index + filePart[0].length : 0;
            const end = raw.lastIndexOf(Buffer.from("\r\n--"));
            const call: FakeWhisperCall = { provider, model: field("model"), auth: String(req.headers.authorization ?? ""), fileBytes: Math.max(0, end - start), filename: filePart?.[1] ?? "", responseFormat: field("response_format"), granularities: field("timestamp_granularities[]") };
            this.calls.push(call);
            const n = this.calls.length;
            const scripted = this.script(call, n);
            if (scripted?.status && scripted.status !== 200) {
                res.writeHead(scripted.status, { "content-type": "application/json", ...(scripted.retryAfter ? { "retry-after": String(scripted.retryAfter) } : {}) });
                res.end(JSON.stringify(scripted.body ?? { error: { message: "scripted failure", type: "server_error" } }));
                return;
            }
            const lines = scripted?.body?.lines ?? this.texts[n - 1] ?? [`Hello this is call number ${n}.`, `We talked about pricing.`];
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify(scripted?.body && !scripted.body.lines ? scripted.body : verboseJson(provider, lines)));
        });
        await new Promise<void>((r) => this.server.listen(port, "127.0.0.1", () => r()));
        this.port = (this.server.address() as any).port;
        return this;
    }
    async stop() {
        await new Promise((r) => this.server.close(r));
    }
    reset() {
        this.calls = [];
        this.script = () => {};
        this.texts = [];
    }
}

/** Two seconds per line, one segment each, in the providers' real field order. */
export function verboseJson(provider: "groq" | "openai", lines: string[]) {
    const segments = lines.map((text, i) => ({ id: i, seek: i * 200, start: i * 2.0, end: i * 2.0 + 1.9, text: ` ${text}`, tokens: [50364, 2425, 50464], temperature: 0.0, avg_logprob: -0.18, compression_ratio: 1.3, no_speech_prob: 0.02 }));
    const body: any = { task: "transcribe", language: provider === "groq" ? "English" : "english", duration: lines.length * 2.0, text: lines.map((t) => ` ${t}`).join(""), segments };
    if (provider === "groq") body.x_groq = { id: "req_01hxfakewhisper" };
    return body;
}
