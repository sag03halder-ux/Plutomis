import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const captureError = vi.fn(async () => undefined);
vi.mock("../services/ops-recorder.service.js", () => ({ captureError: (...a: unknown[]) => (captureError as any)(...a) }));

import { installErrorHandler, validationFailureBody } from "../plugins/error-handler.js";

/** Runs the real handler against a stub fastify and reports what it answered and logged. */
function run(error: unknown, request: Record<string, unknown> = {}) {
  let handler: any;
  const log = { warn: vi.fn(), error: vi.fn(), info: vi.fn() };
  installErrorHandler({ setErrorHandler: (h: unknown) => (handler = h), log });
  const sent: { code?: number; body?: any } = {};
  const reply: any = { code(c: number) { sent.code = c; return reply; }, send(b: unknown) { sent.body = b; return reply; } };
  handler(error, { id: "req-1", method: "POST", url: "/api/v1/x?token=abc", routeOptions: { url: "/api/v1/x" }, ...request }, reply);
  return { sent, log };
}

const schema = z.object({ title: z.string().min(1), kind: z.enum(["a", "b"]), count: z.number().int() }).strict();
const zodError = (input: unknown) => { try { schema.parse(input); } catch (e) { return e; } throw new Error("expected a failure"); };

beforeEach(() => captureError.mockClear());

describe("global error handler: validation failures", () => {
  it("answers a ZodError with 400 and the shared violations body, not a 500", () => {
    const { sent } = run(zodError({ title: "", kind: "a", count: 1 }));
    expect(sent.code).toBe(400);
    expect(sent.body.success).toBe(false);
    expect(sent.body.error.code).toBe("invalid_request");
    expect(typeof sent.body.error.message).toBe("string");
    expect(sent.body.error.message).toContain("title");
    expect(sent.body.violations).toEqual([{ field: "title", message: expect.stringContaining("title") }]);
  });

  it("never returns zod's raw JSON dump as the message", () => {
    const { sent } = run(zodError({}));
    expect(sent.body.error.message).not.toMatch(/"code"|"path"|\[\s*\{/);
  });

  it("names at most three fields in the sentence and counts the rest; the list keeps them all", () => {
    const many = new z.ZodError(["a", "b", "c", "d", "e"].map((p) => ({ code: "custom" as const, path: [p], message: "is wrong" })));
    const { sent } = run(many);
    expect(sent.body.error.message).toBe("a: is wrong; b: is wrong; c: is wrong (and 2 more)");
    expect(sent.body.violations.map((v: any) => v.field)).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("does not echo a submitted enum value, and does not echo values of other fields", () => {
    const { sent } = run(zodError({ title: "SECRET-TITLE", kind: "SECRET-KIND", count: "SECRET-COUNT" }));
    const text = JSON.stringify(sent.body);
    expect(text).not.toContain("SECRET");
    expect(sent.body.error.message).toContain("kind: must be one of: a, b");
  });

  it("names an unknown key but not its value", () => {
    const { sent } = run(zodError({ title: "x", kind: "a", count: 1, workspace_id: "SECRET-OTHER-TENANT" }));
    expect(sent.body.violations).toEqual([{ field: "workspace_id", message: "workspace_id is not a field you can set" }]);
    expect(JSON.stringify(sent.body)).not.toContain("SECRET");
  });

  it("recognises a ZodError by shape (another copy of zod)", () => {
    const foreign = Object.assign(new Error("x"), { name: "ZodError", issues: [{ code: "custom", path: ["name"], message: "Required" }] });
    const { sent } = run(foreign);
    expect(sent.code).toBe(400);
    expect(sent.body.violations).toEqual([{ field: "name", message: "name: Required" }]);
  });

  it("logs at warn with route and field paths only, never as an error, and does not record a server fault", () => {
    const { log } = run(zodError({ title: "SECRET-TITLE", kind: "nope", count: 1.5 }));
    expect(log.error).not.toHaveBeenCalled();
    expect(captureError).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalledTimes(1);
    const [meta, message] = log.warn.mock.calls[0]!;
    expect(message).toBe("Request validation failed");
    expect(meta).toEqual({ reqId: "req-1", method: "POST", route: "/api/v1/x", fields: ["kind", "count"] });
    expect(JSON.stringify(meta)).not.toContain("SECRET");
  });

  it("maps Fastify's own schema validation errors to the same 400 body", () => {
    const err: any = Object.assign(new Error("body must have required property 'name'"), {
      statusCode: 400, validationContext: "body",
      validation: [{ instancePath: "", message: "must have required property 'name'", params: { missingProperty: "name" } }, { instancePath: "/items/0/id", message: "must be string" }],
    });
    const { sent, log } = run(err);
    expect(sent.code).toBe(400);
    expect(sent.body.violations).toEqual([
      { field: "name", message: "name: must have required property 'name'" },
      { field: "items.0.id", message: "items.0.id: must be string" },
    ]);
    expect(log.error).not.toHaveBeenCalled();
  });

  it("leaves other errors alone: a plain Error is still a logged 500, a 429 and a 402 keep their answers", () => {
    const boom = run(new Error("boom"));
    expect(boom.sent.code).toBe(500);
    expect(boom.sent.body).toEqual({ success: false, error: "boom" });
    expect(boom.log.error).toHaveBeenCalledTimes(1);
    expect(captureError).toHaveBeenCalledTimes(1);

    expect(run(Object.assign(new Error("slow down"), { statusCode: 429 })).sent).toEqual({ code: 429, body: { success: false, error: "slow down" } });
    expect(run(Object.assign(new Error("used up"), { code: "ai_credits_exhausted" })).sent.code).toBe(402);

    const notFound = run(Object.assign(new Error("Lead not found"), { statusCode: 404 }));
    expect(notFound.sent).toEqual({ code: 404, body: { success: false, error: "Lead not found" } });
    expect(notFound.log.warn).not.toHaveBeenCalled();
  });

  it("caps the violations list", () => {
    const body = validationFailureBody(Array.from({ length: 60 }, (_, i) => ({ field: `f${i}`, message: `f${i}: bad` })));
    expect(body.violations).toHaveLength(25);
    expect(body.error.message.endsWith("(and 57 more)")).toBe(true);
  });
});

describe("a real route through fastify inject", () => {
  let app: ReturnType<typeof Fastify>;
  const lines: any[] = [];

  beforeEach(async () => {
    lines.length = 0;
    app = Fastify({ logger: { level: "info", stream: { write: (l: string) => lines.push(JSON.parse(l)) } as any } });
    installErrorHandler(app);
    // The same pattern as ~190 real handlers: parse the body directly and let a failure throw.
    app.post("/api/v1/things", async (request: any, reply: any) => {
      const body = schema.parse(request.body);
      return reply.send({ success: true, data: body });
    });
    app.get("/api/v1/boom", async () => { throw new Error("db down"); });
    await app.ready();
  });
  afterEach(async () => { await app.close(); });

  it("a bad body is a 400 with the violations body and a warn line", async () => {
    const res = await app.inject({ method: "POST", url: "/api/v1/things", payload: { title: "", kind: "SECRET-KIND", count: 1 } });
    expect(res.statusCode).toBe(400);
    const json = res.json();
    expect(json.success).toBe(false);
    expect(json.error.code).toBe("invalid_request");
    expect(json.violations.map((v: any) => v.field)).toEqual(["title", "kind"]);
    expect(res.body).not.toContain("SECRET");
    const warn = lines.find((l) => l.msg === "Request validation failed");
    expect(warn.level).toBe(40);
    expect(warn.route).toBe("/api/v1/things");
    expect(warn.fields).toEqual(["title", "kind"]);
    expect(JSON.stringify(lines)).not.toContain("SECRET");
    expect(lines.some((l) => l.level >= 50)).toBe(false);
  });

  it("a missing body is a 400 naming the request, and a good body still works", async () => {
    const missing = await app.inject({ method: "POST", url: "/api/v1/things" });
    expect(missing.statusCode).toBe(400);
    const ok = await app.inject({ method: "POST", url: "/api/v1/things", payload: { title: "t", kind: "b", count: 2 } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ success: true, data: { title: "t", kind: "b", count: 2 } });
  });

  it("malformed JSON is still the framework's 400, and a real fault is still a 500", async () => {
    const bad = await app.inject({ method: "POST", url: "/api/v1/things", headers: { "content-type": "application/json" }, payload: "{nope" });
    expect(bad.statusCode).toBe(400);
    const boom = await app.inject({ method: "GET", url: "/api/v1/boom" });
    expect(boom.statusCode).toBe(500);
    expect(boom.json()).toEqual({ success: false, error: "db down" });
    expect(lines.some((l) => l.level === 50 && l.msg === "Unhandled server error")).toBe(true);
  });
});
