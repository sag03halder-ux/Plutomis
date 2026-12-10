/**
 * The real LinkedIn accounts routes: the browser-redirect GET on /api/v1/linkedin-accounts/callback shares its path with the Unipile
 * notify_url, which carries ?secret=. Whatever reaches that GET, no log line may carry the query values.
 */
import { describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

vi.mock("@plutomis/db", () => ({
    query: vi.fn(async () => []),
    queryOne: vi.fn(async () => null),
    execute: vi.fn(async () => ({ affectedRows: 0 })),
    getPool: vi.fn(),
    transaction: vi.fn(),
}));

import { logSafeReqSerializer } from "../lib/log-safe-url.js";
import linkedinAccountsRoutes from "../routes/linkedin-accounts/index.js";

const SECRET = "s3cr3t-value-that-must-not-leak";

describe("LinkedIn GET callback logging", () => {
    it("logs status and ids but never the raw query (the notify_url secret)", async () => {
        const lines: string[] = [];
        const app = Fastify({ logger: { level: "info", serializers: { req: logSafeReqSerializer }, stream: { write: (s: string) => { lines.push(s); } } } as any });
        app.decorate("authenticate", async () => {});
        await app.register(linkedinAccountsRoutes);
        await app.ready();
        const res = await app.inject({ method: "GET", url: `/api/v1/linkedin-accounts/callback?secret=${SECRET}&status=failure&user_id=u1&workspace_id=w1` });
        expect(res.statusCode).toBe(302);
        const all = lines.join("");
        expect(all).not.toContain(SECRET);
        const entry = lines.map((l) => JSON.parse(l)).find((l) => l.event === "unipile_callback_get");
        expect(entry).toBeTruthy();
        expect(entry.status).toBe("failure");
        expect(entry.userId).toBe("u1");
        expect(entry.path).toContain("secret=[redacted]");
        await app.close();
    });
});
