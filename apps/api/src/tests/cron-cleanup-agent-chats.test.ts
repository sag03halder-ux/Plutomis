import { describe, it, expect } from "vitest";
import { agentChatRetentionDays, runCronCleanupAgentChatsJob, CRON_CLEANUP_AGENT_CHATS_JOB } from "../queues/cron-cleanup-agent-chats.job.js";
import { CRON_JOB_DEFINITIONS } from "../queues/cron-definitions.js";

const log = { info: () => {} };

function fakeRun(old: string[][]) {
  const sql: { sql: string; params: any[] }[] = [];
  const queue = [...old];
  return {
    sql,
    run: {
      query: async (q: string, p: any[]) => { sql.push({ sql: q, params: p }); return (queue.shift() ?? []).map((id) => ({ id })); },
      execute: async (q: string, p: any[]) => { sql.push({ sql: q, params: p }); return { affectedRows: q.includes("agent_messages") ? 3 : 1 }; },
    },
  };
}

describe("agent chat retention", () => {
  it("defaults to 30 days, takes AGENT_CHAT_RETENTION_DAYS, and ignores junk", () => {
    expect(agentChatRetentionDays({} as any)).toBe(30);
    expect(agentChatRetentionDays({ AGENT_CHAT_RETENTION_DAYS: "7" } as any)).toBe(7);
    for (const bad of ["0", "-3", "abc", "1.5", ""]) expect(agentChatRetentionDays({ AGENT_CHAT_RETENTION_DAYS: bad } as any), bad).toBe(30);
  });
  it("is scheduled daily and registered", () => {
    const def = CRON_JOB_DEFINITIONS.find((d: any) => d.jobName === CRON_CLEANUP_AGENT_CHATS_JOB);
    expect(def?.pattern).toBe("30 3 * * *");
  });
  it("cuts off at now minus 30 days by last activity, and deletes messages before the chat", async () => {
    const { run, sql } = fakeRun([["c1", "c2"]]);
    const now = new Date("2026-10-31T12:00:00Z");
    const r: any = await runCronCleanupAgentChatsJob(null, log, { now, run });
    expect(sql[0].sql).toContain("FROM agent_conversations WHERE updated_at < ?");
    expect(sql[0].params[0].toISOString()).toBe("2026-10-01T12:00:00.000Z");
    expect(sql[1].sql).toContain("DELETE FROM agent_messages WHERE conversation_id IN (?,?)");
    expect(sql[2].sql).toContain("DELETE FROM agent_conversations WHERE id IN (?,?)");
    expect(r).toMatchObject({ conversations: 1, messages: 3, retention_days: 30 });
  });
  it("never touches agent_proposals", async () => {
    const { run, sql } = fakeRun([["c1"]]);
    await runCronCleanupAgentChatsJob(null, log, { run });
    expect(sql.some((s) => s.sql.includes("agent_proposals"))).toBe(false);
  });
  it("does nothing but the orphan sweep when no chat is old", async () => {
    const { run, sql } = fakeRun([[]]);
    const r: any = await runCronCleanupAgentChatsJob(null, log, { run });
    expect(r.conversations).toBe(0);
    expect(sql.filter((s) => s.sql.startsWith("DELETE"))).toHaveLength(1);
    expect(sql[1].sql).toContain("NOT IN (SELECT id FROM agent_conversations)");
  });
  it("works through more than one batch of 200", async () => {
    const batch1 = Array.from({ length: 200 }, (_, i) => `a${i}`);
    const { run, sql } = fakeRun([batch1, ["z1"]]);
    const r: any = await runCronCleanupAgentChatsJob(null, log, { run });
    expect(sql.filter((s) => s.sql.startsWith("SELECT"))).toHaveLength(2);
    expect(r.conversations).toBe(2);
  });
  it("honours a custom window", async () => {
    const { run, sql } = fakeRun([[]]);
    await runCronCleanupAgentChatsJob(null, log, { now: new Date("2026-10-31T00:00:00Z"), days: 7, run });
    expect(sql[0].params[0].toISOString()).toBe("2026-10-24T00:00:00.000Z");
  });
});
