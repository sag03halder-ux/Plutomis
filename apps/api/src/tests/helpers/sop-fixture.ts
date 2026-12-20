/**
 * Shared seed data for the real-database tests of the "Pluto follow-ups" follow-ups: a workspace with an admin, a member and a viewer, a
 * second workspace, one LinkedIn account, one SOP doc marked for the follow_ups job, and small builders for campaigns, leads and the fake model reply.
 * Only for throwaway databases (the tests that use it are skipped without their *_TEST_DATABASE_URL).
 */
import { randomUUID } from "node:crypto";

export const SOP_MD = "# Follow-up rules\nKeep it short and warm. Offer a free 15 minute pipeline review. Never promise results.";
export const GOOD = (first = "Jordan") => `Hi ${first}, as Head of Sales at Northwind you likely juggle a lot of pipeline. Would a free 15 minute pipeline review help?`;
export const GOOD_EMAIL_SUBJECT = "A pipeline review for Northwind";
export const GOOD_EMAIL_BODY = "Hi Jordan,\n\nAs Head of Sales at Northwind you likely juggle a lot of pipeline. Would a free 15 minute pipeline review help?\n\nPriya";
/** two different facts about the lead: the data holds more than one, so a reply that cites only one would be asked once more for a second (see the soft check in lib/sop-follow-up.ts) */
export const TWO_FACTS = [{ source: "lead", quote: "Head of Sales at Northwind" }, { source: "lead", quote: "outbound teams" }];
export const llmOk = (message = GOOD(), facts: any[] = TWO_FACTS, subject?: string) => ({
    text: JSON.stringify({ ...(subject !== undefined ? { subject } : {}), message, facts_used: facts }), tokensIn: 100, tokensOut: 40, model: "fake-writer",
});

export type Fixture = ReturnType<typeof sopFixture>;

export function sopFixture(prefix: string, db: { execute: any; query: any; queryOne: any }) {
    const { execute, query, queryOne } = db;
    const RUN = randomUUID().slice(0, 8);
    const f = {
        RUN, WS: `${prefix}-ws-a`, WS2: `${prefix}-ws-b`, ACC: randomUUID(), DOC: randomUUID(), DOC2: randomUUID(), SHEET: `sheet-${prefix}-${RUN}`, n: 0,
        users: { admin: `u-${prefix}-admin`, member: `u-${prefix}-member`, viewer: `u-${prefix}-viewer`, other: `u-${prefix}-other` },
        async seed() {
            for (const [id, owner] of [[f.WS, f.users.admin], [f.WS2, f.users.other]]) await execute(`INSERT IGNORE INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [id, id, owner]);
            for (const [ws, u, role] of [[f.WS, f.users.admin, "admin"], [f.WS, f.users.viewer, "viewer"], [f.WS, f.users.member, "member"], [f.WS2, f.users.other, "admin"]]) {
                await execute(`INSERT IGNORE INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, ?, 'api')`, [ws, u, role]);
            }
            await execute(
                `INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, first_name, last_name, headline, occupation, current_company, location, status)
                 VALUES (?, ?, ?, ?, ?, 'Priya Shah', 'Priya', 'Shah', 'Founder at Acme', 'Founder', 'Acme', 'Pune', 'active')`,
                [f.ACC, f.WS, `uni-${RUN}`, `prov-${RUN}`, f.users.admin],
            );
            for (const [id, title, md] of [[f.DOC, "Follow-up SOP", SOP_MD], [f.DOC2, "Unrelated notes", "Our secret lunch menu."]]) {
                await execute(`INSERT INTO docs (id, workspace_id, title, content_json, content_md, content_hash, created_by, visibility, agent_visible, version) VALUES (?, ?, ?, '{}', ?, ?, ?, 'workspace', 1, 4)`, [id, f.WS, title, md, randomUUID().slice(0, 16), f.users.admin]);
            }
            await f.tagDoc(true);
        },
        tagDoc: (on: boolean) => (on ? execute(`INSERT IGNORE INTO doc_ai_jobs (workspace_id, doc_id, job) VALUES (?, ?, 'follow_ups')`, [f.WS, f.DOC]) : execute(`DELETE FROM doc_ai_jobs WHERE workspace_id = ? AND doc_id = ?`, [f.WS, f.DOC])),
        async campaign(over: Record<string, any> = {}) {
            const id = randomUUID();
            const row = { id, workspace_id: f.WS, name: `Campaign ${++f.n}`, status: "active", linkedin_account_id: f.ACC, lead_sheet_id: f.SHEET, follow_up_messages: "[]", ...over };
            await execute(`INSERT INTO campaigns (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`, Object.values(row).map((v) => (v && typeof v === "object" ? JSON.stringify(v) : v)));
            return id as string;
        },
        async lead(campaignId: string, over: Record<string, any> = {}) {
            f.n++;
            const row = {
                id: randomUUID(), workspace_id: f.WS, campaign_id: campaignId, lead_sheet_id: f.SHEET, profile_id: `p-${RUN}-${f.n}`, name: "Jordan Lee", first_name: "Jordan", last_name: "Lee",
                headline: "Head of Sales at Northwind", occupation: "Head of Sales", current_company: "Northwind", location: "Austin", status: "accepted", process_step: "follow_up_message",
                assigned_account_id: f.ACC, accepted_date: new Date(Date.now() - 10 * 86400000), created_at: new Date(), updated_at: new Date(), ...over,
            };
            await execute(`INSERT INTO leads (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`, Object.values(row));
            return row.id as string;
        },
        rows: (leadId: string, channel = "linkedin") => query(`SELECT * FROM follow_up_ai_messages WHERE lead_id = ? AND channel = ? ORDER BY step_index`, [leadId, channel]),
        H: (user: string, ws: string, auth = `t-${randomUUID()}`) => ({ "x-test-user": user, "x-workspace-id": ws, authorization: auth }),
        async cleanup() {
            for (const t of ["follow_up_ai_messages", "lead_profile_extras", "outbound_message_log", "leads", "campaigns", "email_accounts", "linkedin_accounts", "docs", "doc_ai_jobs", "doc_job_usage", "email_replies"]) {
                await execute(`DELETE FROM ${t} WHERE workspace_id IN (?, ?)`, [f.WS, f.WS2]).catch(() => undefined);
            }
            await execute(`DELETE FROM linkedin_api_usage WHERE account_id LIKE ?`, [`%uni-${RUN}%`]).catch(() => undefined);
            await execute(`DELETE FROM workspace_members WHERE workspace_id IN (?, ?)`, [f.WS, f.WS2]);
            await execute(`DELETE FROM workspaces WHERE id IN (?, ?)`, [f.WS, f.WS2]);
        },
        /** a Fastify app with the real workspace guard, the follow-up routes and the rate limiter */
        async app() {
            const Fastify = (await import("fastify")).default;
            const rateLimit = (await import("@fastify/rate-limit")).default;
            const app = Fastify({ logger: false });
            app.decorateRequest("auth", null);
            app.decorate("authenticate", async (request: any, reply: any) => {
                const u = request.headers["x-test-user"];
                if (!u) return reply.code(401).send({ success: false, error: { code: "unauthorized", message: "no" } });
                request.auth = { userId: String(u) };
            });
            await app.register(rateLimit, { global: false });
            await app.register((await import("../../routes/follow-ups/index.js")).default);
            await app.ready();
            return app;
        },
    };
    return f;
}

/**
 * Wrapper around the real database layer (the follow-up claim now runs as real SQL on MariaDB), plus a switch that makes every
 * statement on the audit table fail the way a missing table does (`globalThis.__sopBreakAudit = true`): tests run in parallel against one database,
 * so a test must never rename or drop a shared table to simulate "migration not applied".
 */
export const claimStandIn = async (importOriginal: () => Promise<any>) => {
    const real: any = await importOriginal();
    const gate = (sql: string) => {
        if ((globalThis as any).__sopBreakAudit && /follow_up_ai_messages/.test(String(sql))) {
            throw Object.assign(new Error("Table 'k3.follow_up_ai_messages' doesn't exist"), { code: "ER_NO_SUCH_TABLE", errno: 1146 });
        }
    };
    return {
        ...real,
        query: async (sql: string, params?: any[]) => (gate(sql), real.query(sql, params)),
        queryOne: async (sql: string, params?: any[]) => (gate(sql), real.queryOne(sql, params)),
        execute: async (sql: string, params: any[] = []) => {
            gate(sql);
            return real.execute(sql, params);
        },
    };
};
