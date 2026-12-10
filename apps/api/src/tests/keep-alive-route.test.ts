import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { withKeepAlive } from "../lib/keep-alive-route.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let app: ReturnType<typeof Fastify>;
const opts = { afterMs: 40, everyMs: 15 };

async function build(handler: (req: any, reply: any) => Promise<unknown>) {
  app = Fastify({ logger: false });
  app.post("/x", withKeepAlive(handler, opts));
  await app.ready();
  return app.inject({ method: "POST", url: "/x", payload: {} });
}
afterEach(async () => { await app?.close(); });

describe("a route that can take minutes", () => {
  it("answers exactly as before when it finishes quickly: its own status and body", async () => {
    const res = await build(async (_req, reply) => reply.code(201).send({ success: true, data: { ok: 1 } }));
    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ success: true, data: { ok: 1 } });
  });

  it("also takes a returned payload, like the plain handlers do", async () => {
    const res = await build(async () => ({ success: true, data: [1, 2] }));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ success: true, data: [1, 2] });
  });

  it("keeps the connection alive with spaces while a slow handler works, then sends the result as valid JSON", async () => {
    const res = await build(async (_req, reply) => { await sleep(160); return reply.code(201).send({ success: true, data: { late: true } }); });
    expect(res.statusCode).toBe(200);
    expect(res.body.startsWith(" ")).toBe(true); // at least one keep-alive space came first
    expect(res.body.match(/^ +/)![0].length).toBeGreaterThanOrEqual(2);
    expect(JSON.parse(res.body)).toEqual({ success: true, data: { late: true } });
  });

  it("a slow failure arrives as success false with its error, so the app shows it as an error", async () => {
    const res = await build(async (_req, reply) => { await sleep(120); return reply.code(503).send({ success: false, error: { code: "model_unavailable", message: "The model could not be reached." } }); });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ success: false, error: { code: "model_unavailable", message: "The model could not be reached." } });
  });

  it("marks an error body that has no success field as a failure", async () => {
    const res = await build(async (_req, reply) => { await sleep(120); return reply.code(400).send({ error: { message: "bad" } }); });
    expect(JSON.parse(res.body)).toEqual({ success: false, error: { message: "bad" } });
  });

  it("a handler that crashes after the response started answers success false instead of hanging", async () => {
    const res = await build(async () => { await sleep(120); throw new Error("boom"); });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({ success: false, error: { code: "internal_error" } });
  });

  it("a handler that crashes quickly is left to the server's own error handling (a 500)", async () => {
    const res = await build(async () => { throw new Error("quick boom"); });
    expect(res.statusCode).toBe(500);
  });
});
