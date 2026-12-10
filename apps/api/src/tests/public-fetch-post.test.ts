/** postPublicJson: the guarded POST outbound webhooks use. Strict policy refuses local addresses; the loose test policy reaches a local receiver. */
import http from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { postPublicJson } from "../lib/public-fetch.js";

const LOOSE = { guard: () => true, defaultPortsOnly: false };
let server: http.Server;
let base = "";
const seen: { method?: string; body: string; headers: http.IncomingHttpHeaders }[] = [];

beforeAll(async () => {
    server = http.createServer((req, res) => {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
            seen.push({ method: req.method, body, headers: req.headers });
            if (req.url === "/redirect") { res.writeHead(302, { location: "http://127.0.0.1:1/x" }); return res.end(); }
            if (req.url === "/fail") { res.writeHead(500); return res.end("nope"); }
            if (req.url === "/slow") { return; }
            if (req.url === "/big") { res.writeHead(200); return res.end("x".repeat(100_000)); }
            res.writeHead(200, { "content-type": "application/json" });
            res.end('{"ok":true}');
        });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterAll(async () => { server.closeAllConnections?.(); await new Promise((r) => server.close(r)); });

describe("postPublicJson", () => {
    it("refuses a loopback address under the default policy and never connects", async () => {
        const before = seen.length;
        const r = await postPublicJson(`${base}/ok`, "{}");
        expect(r.ok).toBe(false);
        expect(r.status).toBeNull();
        expect(r.error).toBe("address not allowed");
        expect(seen.length).toBe(before);
    });
    it("refuses other private spellings, credentials and non-http schemes", async () => {
        for (const u of ["https://10.1.2.3/x", "https://[::ffff:127.0.0.1]/x", "https://169.254.169.254/x", "https://u:p@example.com/x", "file:///etc/passwd", "gopher://example.com"]) {
            const r = await postPublicJson(u, "{}");
            expect(r.ok, u).toBe(false);
            expect(r.status, u).toBeNull();
        }
    });
    it("POSTs the exact body with the given headers when the policy allows the address", async () => {
        const r = await postPublicJson(`${base}/ok`, '{"a":1}', { headers: { "content-type": "application/json", "x-test": "1" } }, LOOSE);
        expect(r).toMatchObject({ ok: true, status: 200, error: null, body: '{"ok":true}' });
        const last = seen[seen.length - 1];
        expect(last.method).toBe("POST");
        expect(last.body).toBe('{"a":1}');
        expect(last.headers["x-test"]).toBe("1");
        expect(last.headers["content-length"]).toBe("7");
    });
    it("reports an error status, never follows a redirect, truncates the sample and times out", async () => {
        expect(await postPublicJson(`${base}/fail`, "{}", {}, LOOSE)).toMatchObject({ ok: false, status: 500, error: "receiver answered 500", body: "nope" });
        const before = seen.length;
        expect(await postPublicJson(`${base}/redirect`, "{}", {}, LOOSE)).toMatchObject({ ok: false, status: 302, error: "redirect not followed" });
        expect(seen.length).toBe(before + 1); // the redirect target was not requested
        const big = await postPublicJson(`${base}/big`, "{}", { maxResponseBytes: 100 }, LOOSE);
        expect(big.ok).toBe(true);
        expect(big.body.length).toBeLessThanOrEqual(100);
        expect(await postPublicJson(`${base}/slow`, "{}", { timeoutMs: 300 }, LOOSE)).toMatchObject({ ok: false, status: null, error: "timeout" });
    });
});
