import { describe, expect, it, vi } from "vitest";
import { findSecret, personalDataNotIn } from "../services/agent/suite/secrets.js";
import { lexicalScore, recencyScore, tokens } from "../services/agent/suite/memory.service.js";
import { runCronCleanupAgentActionsJob, CRON_CLEANUP_AGENT_ACTIONS_JOB } from "../queues/cron-cleanup-agent-actions.job.js";
import { CRON_JOB_DEFINITIONS } from "../queues/cron-definitions.js";

vi.mock("@plutomis/db", () => ({ query: vi.fn(), queryOne: vi.fn(), execute: vi.fn() }));

describe("findSecret", () => {
  it.each([
    ["-----BEGIN RSA PRIVATE KEY-----", "a private key"],
    ["key AKIAIOSFODNN7EXAMPLE", "an AWS access key"],
    ["use sk-abcdefghijklmnopqrstuvwxyz", "an API key"],
    ["token ghp_abcdefghijklmnopqrstuvwxyz0123456789", "a GitHub token"],
    ["Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123", "a bearer token"],
    ["the password is hunter2hunter2", "a password"],
    ["API key: abcd1234efgh", "a password"],
    ["postgres://admin:s3cret@db.internal:5432/app", "a connection string with a password"],
    ["card 4111 1111 1111 1111 exp 12/29", "a card number"],
    ["eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk", "a login token"],
  ])("finds %s", (text, kind) => expect(findSecret(text)).toBe(kind));
  it.each(["We never discount more than 10 percent", "Call at 4pm on 2026-11-05", "Order 1234 5678 is late", "Our password policy needs 12 characters", "Use the key account template"])("leaves %s alone", (text) => expect(findSecret(text)).toBeNull());
});

describe("personalDataNotIn", () => {
  it("flags emails, phones and LinkedIn URLs that the person did not write", () => {
    expect(personalDataNotIn("Contact jane@acme.com or +49 170 1234567", "remember to call Jane")).toEqual(["jane@acme.com", "+49 170 1234567"]);
    expect(personalDataNotIn("Profile linkedin.com/in/jane-doe", "x")).toEqual(["linkedin.com/in/jane-doe"]);
  });
  it("allows them when they are in the person's own words", () => {
    expect(personalDataNotIn("Contact jane@acme.com", "please remember: contact Jane@Acme.com for invoices")).toEqual([]);
    expect(personalDataNotIn("Call +49 170 1234567", "call +49 (170) 123 4567 after 4pm")).toEqual([]);
  });
  it("does not mistake dates and small numbers for phone numbers", () => {
    expect(personalDataNotIn("Review on 2026-11-05, 10 percent, 24 hours", "")).toEqual([]);
  });
});

describe("retrieval scoring", () => {
  it("drops stop words and plurals, and weighs the title above the body", () => {
    expect(tokens("What are the discounts for annual plans?")).toEqual(["discount", "annual", "plan"]);
    const q = tokens("annual discount");
    expect(lexicalScore(q, "Annual discount cap", "x")).toBeGreaterThan(lexicalScore(q, "Cap", "annual discount only"));
    expect(lexicalScore(q, "Support hours", "9 to 17")).toBe(0);
    expect(lexicalScore([], "a", "b")).toBe(0);
  });
  it("decays with age", () => {
    const now = Date.parse("2026-11-01T00:00:00Z");
    expect(recencyScore("2026-11-01T00:00:00Z", now)).toBeCloseTo(1, 5);
    expect(recencyScore("2026-08-03T00:00:00Z", now)).toBeLessThan(0.4);
    expect(recencyScore("not a date", now)).toBe(0);
  });
});

describe("agent action retention", () => {
  it("is scheduled daily after the chat cleanup and registered", () => {
    expect(CRON_JOB_DEFINITIONS.find((d: any) => d.jobName === CRON_CLEANUP_AGENT_ACTIONS_JOB)?.pattern).toBe("45 3 * * *");
  });
  it("deletes unanswered rows and clears the stored request of finished ones, by the 30 day window, and never touches memories", async () => {
    const sql: { sql: string; params: any[] }[] = [];
    const run = { execute: async (q: string, p: any[]) => { sql.push({ sql: q, params: p }); return { affectedRows: 2 }; } };
    const r: any = await runCronCleanupAgentActionsJob(null, { info() {} }, { now: new Date("2026-10-31T12:00:00Z"), run });
    expect(r).toMatchObject({ deleted: 2, cleared: 2, retention_days: 30 });
    expect(sql[0].sql).toContain("DELETE FROM agent_actions");
    expect(sql[0].sql).toContain("'pending','declined','expired','failed'");
    expect(sql[0].sql).toContain("kind <> 'memory_admin'");
    expect(sql[0].params[0].toISOString()).toBe("2026-10-01T12:00:00.000Z");
    expect(sql[1].sql).toContain("SET args_json = NULL");
    expect(sql.some((s) => s.sql.includes("agent_memories"))).toBe(false);
  });
});
