import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Fastify from "fastify";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import compression, { pickEncoding } from "../plugins/compression.js";
import { buildLeadListQuery, LEAD_LIST_COLUMNS } from "../lib/lead-list-query.js";

describe("pickEncoding", () => {
    it("prefers brotli, then gzip, else nothing", () => {
        expect(pickEncoding("gzip, deflate, br, zstd")).toBe("br");
        expect(pickEncoding("gzip, deflate")).toBe("gzip");
        expect(pickEncoding("identity")).toBeNull();
        expect(pickEncoding(undefined)).toBeNull();
    });
});

describe("response compression", () => {
    let app: any;
    const big = { rows: Array.from({ length: 200 }, (_, i) => ({ id: i, text: "Led acquisition programs across paid and organic channels. ".repeat(4) })) };
    beforeAll(async () => {
        app = Fastify();
        await app.register(compression);
        app.get("/big", async () => big);
        app.get("/small", async () => ({ ok: true }));
        // handlers that call reply.send() without returning it exist throughout the codebase (e.g. the campaigns routes);
        // an async compression hook made Fastify send twice and crash the process with ERR_HTTP_HEADERS_SENT
        app.get("/no-return", async (_req: any, reply: any) => { reply.send(big); });
        app.get("/text", async (_req: any, reply: any) => reply.type("text/plain").send("x".repeat(5000)));
        app.get("/bin", async (_req: any, reply: any) => reply.type("image/png").send(Buffer.alloc(5000)));
        await app.ready();
    });
    afterAll(async () => { await app?.close(); });
    const get = (url: string, enc?: string) => app.inject({ method: "GET", url, headers: enc ? { "accept-encoding": enc } : {} });

    it("compresses a large JSON response with brotli and it decodes to the same data", async () => {
        const res = await get("/big", "gzip, br");
        expect(res.headers["content-encoding"]).toBe("br");
        expect(res.headers.vary).toContain("Accept-Encoding");
        const raw = JSON.stringify(big);
        expect(res.rawPayload.length).toBeLessThan(raw.length / 5);
        expect(JSON.parse(brotliDecompressSync(res.rawPayload).toString())).toEqual(big);
    });

    it("survives handlers that send without returning (the pattern that crashed the first version)", async () => {
        const res = await get("/no-return", "gzip, br");
        expect(res.statusCode).toBe(200);
        expect(res.headers["content-encoding"]).toBe("br");
        expect(JSON.parse(brotliDecompressSync(res.rawPayload).toString())).toEqual(big);
        // and the server is still alive for the next request
        expect((await get("/small")).statusCode).toBe(200);
    });

    it("falls back to gzip", async () => {
        const res = await get("/big", "gzip");
        expect(res.headers["content-encoding"]).toBe("gzip");
        expect(JSON.parse(gunzipSync(res.rawPayload).toString())).toEqual(big);
    });

    it("sends plain bytes when the client accepts nothing, and for small or binary bodies", async () => {
        const plain = await get("/big");
        expect(plain.headers["content-encoding"]).toBeUndefined();
        expect(JSON.parse(plain.payload)).toEqual(big);
        expect((await get("/small", "gzip, br")).headers["content-encoding"]).toBeUndefined();
        expect((await get("/bin", "gzip, br")).headers["content-encoding"]).toBeUndefined();
        expect((await get("/text", "gzip")).headers["content-encoding"]).toBe("gzip");
    });
});

describe("slim lead list", () => {
    it("selects only list columns for view=list (no experience / skills / education blobs)", () => {
        const slim = buildLeadListQuery({ view: "list", lead_sheet_id: "s" }, "w").listSql;
        expect(slim).toContain("l.name");
        expect(slim).toContain("l.status");
        expect(slim).not.toContain("l.*");
        expect(LEAD_LIST_COLUMNS).not.toMatch(/experience|skills|education|flow_execution_state|invitation_shared_secret|conversation_state/);
        // a list still needs these
        for (const c of ["id", "name", "headline", "status", "created_at", "updated_at", "sent_date", "accepted_date", "response_date", "chat_id", "notes"]) {
            expect(LEAD_LIST_COLUMNS).toContain(`l.${c}`);
        }
    });

    it("still returns the full row for everyone else", () => {
        expect(buildLeadListQuery({ lead_sheet_id: "s" }, "w").listSql).toContain("SELECT l.*");
    });
});
