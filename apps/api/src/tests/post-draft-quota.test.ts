import { describe, it, expect, vi, beforeEach } from "vitest";

// AI post drafts count in their own table (migration 197), not in the lead analysis tracker. The database is faked here; the real-DB test
// (post-draft-quota-realdb.test.ts) proves the atomic limit on MariaDB.

const db = vi.hoisted(() => ({ calls: [] as { sql: string; params: any[] }[], drafts: 0 }));
vi.mock("@plutomis/db", () => ({
  execute: async (sql: string, params: any[]) => {
    db.calls.push({ sql, params });
    if (/^UPDATE post_draft_daily_usage SET drafts = drafts \+ 1/.test(sql)) {
      if (db.drafts < params[2]) { db.drafts++; return { affectedRows: 1 }; }
      return { affectedRows: 0 };
    }
    if (/^UPDATE post_draft_daily_usage SET drafts = drafts - 1/.test(sql)) {
      if (db.drafts > 0) { db.drafts--; return { affectedRows: 1 }; }
      return { affectedRows: 0 };
    }
    return { affectedRows: 1 };
  },
  queryOne: async (sql: string, params: any[]) => {
    db.calls.push({ sql, params });
    return /FROM post_draft_daily_usage/.test(sql) ? { drafts: db.drafts } : null;
  },
  query: async () => [],
}));

import { checkDraftQuota } from "../services/trends/generate-post.service.js";
import { postDraftDayKey, postDraftLimitMessage } from "../lib/post-draft-usage.js";

const log = { warn: vi.fn(), info: vi.fn(), error: vi.fn() };

describe("checkDraftQuota (own daily counter)", () => {
  beforeEach(() => { db.calls.length = 0; db.drafts = 0; log.warn.mockClear(); });

  it("never reads or writes the lead analysis tracker", async () => {
    const q = await checkDraftQuota({}, "ws1", log);
    expect(q.ok).toBe(true);
    await q.spend();
    await q.release();
    expect(db.calls.length).toBeGreaterThan(0);
    for (const c of db.calls) expect(c.sql).not.toMatch(/ml_processing_tracker/);
  });

  it("takes the slot with one conditional UPDATE for today's UTC date against the 200 default", async () => {
    await checkDraftQuota({}, "ws1", log);
    const upd = db.calls.find((c) => /drafts = drafts \+ 1/.test(c.sql))!;
    expect(upd.sql).toMatch(/AND drafts < \?/);
    expect(upd.params).toEqual(["ws1", postDraftDayKey(), 200]);
    expect(db.drafts).toBe(1);
  });

  it("spend keeps the slot; release after spend changes nothing", async () => {
    const q = await checkDraftQuota({}, "ws1", log);
    await q.spend();
    await q.release();
    expect(db.drafts).toBe(1);
  });

  it("release without spend gives the slot back, once", async () => {
    const q = await checkDraftQuota({}, "ws1", log);
    await q.release();
    await q.release();
    expect(db.drafts).toBe(0);
  });

  it("refuses at the limit with a clear message and the numbers in the log", async () => {
    db.drafts = 200;
    const q = await checkDraftQuota({}, "ws1", log);
    expect(q).toMatchObject({ ok: false, used: 200, quota: 200 });
    expect(q.message).toBe(postDraftLimitMessage(200));
    expect(q.message).toBe("This workspace has used its 200 AI post drafts for today. The limit resets at midnight UTC.");
    expect(log.warn).toHaveBeenCalledWith({ workspace_id: "ws1", used: 200, quota: 200 }, "[generatePost] quota exceeded");
    expect(db.drafts).toBe(200);
  });
});
