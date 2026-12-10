/**
 * The unified inbox list, views, counts, pagination and state against a REAL MariaDB.
 *
 * Skipped unless INBOX_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with the schema and migrations up to 93 applied (the scratch
 * database of the migration proof). Real services and routes run; only the model and Unipile are faked. Never point it at a real database.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Fastify from "fastify";

const URL_ = process.env.INBOX_TEST_DATABASE_URL;
const WS1 = "ws-inbox-1", WS2 = "ws-inbox-2";
const OWNER = "u-inbox-owner", MEMBER = "u-inbox-member", VIEWER = "u-inbox-viewer", OWNER2 = "u-inbox-owner2";

describe.skipIf(!URL_)("unified inbox on a real database", () => {
    let execute: any, query: any, queryOne: any, closePool: any;
    let app: any;
    const uid = () => randomUUID();
    const ago = (min: number) => new Date(Date.now() - min * 60_000);
    const ids: Record<string, string> = {};

    async function wipe() {
        const ws = [WS1, WS2];
        const mark = ws.map(() => "?").join(",");
        for (const t of ["inbox_conversation_state", "inbox_conversation_preview", "inbox_conversation_summary", "email_thread_user_state", "email_messages", "email_threads", "email_inbox_accounts", "email_accounts", "bot_drafts", "bot_turns", "bookings", "lead_scores", "leads", "campaigns", "workspace_members"]) {
            await execute(`DELETE FROM ${t} WHERE workspace_id IN (${mark})`, ws).catch(() => undefined);
        }
        await execute(`DELETE FROM workspaces WHERE id IN (${mark})`, ws);
    }

    async function lead(ws: string, name: string, over: Record<string, any> = {}) {
        const id = uid();
        await execute(
            `INSERT INTO leads (id, workspace_id, lead_sheet_id, profile_id, name, first_name, status, chat_id, priority_tier, campaign_id, response_date, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 'replied', ?, ?, ?, ?, NOW(3), NOW(3))`,
            [id, ws, `sheet-${ws}`, `prof-${id.slice(0, 8)}`, name, name.split(" ")[0], over.chat ?? `chat-${id.slice(0, 8)}`, over.tier ?? "normal", over.campaign ?? null, over.response ?? null],
        );
        return id;
    }
    async function preview(ws: string, chat: string, leadId: string, text: string, from: string, minutesAgo: number) {
        await execute(`INSERT INTO inbox_conversation_preview (workspace_id, conversation_key, lead_id, last_text, last_at, last_from) VALUES (?, ?, ?, ?, ?, ?)`, [ws, `li:${chat}`, leadId, text, ago(minutesAgo), from]);
    }
    const chatOf = async (leadId: string) => ((await queryOne(`SELECT chat_id FROM leads WHERE id = ?`, [leadId])) as any).chat_id as string;

    const api = (u: string, method: string, url: string, body?: any, ws = WS1) =>
        app.inject({ method, url, headers: { "x-test-user": u, "x-workspace-id": ws }, ...(body !== undefined ? { payload: body } : {}) });
    const list = async (u: string, qs: string, ws = WS1) => (await api(u, "GET", `/api/v1/inbox/conversations?${qs}`, undefined, ws)).json();

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        await wipe();
        await execute(`INSERT INTO workspaces (id, name, owner_user_id) VALUES (?, 'WS1', ?), (?, 'WS2', ?)`, [WS1, OWNER, WS2, OWNER2]);
        await execute(`INSERT INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, 'member', 'api'), (?, ?, 'viewer', 'api')`, [WS1, MEMBER, WS1, VIEWER]);

        // LinkedIn: hot + meeting intent (top), plain reply, we replied (waiting), and a pending bot draft
        const campaign = uid();
        await execute(`INSERT INTO campaigns (id, workspace_id, user_id, name, status, created_at, updated_at) VALUES (?, ?, ?, 'Spring', 'active', NOW(3), NOW(3))`, [campaign, WS1, OWNER]).catch(async () => {
            await execute(`INSERT INTO campaigns (id, workspace_id, name, status) VALUES (?, ?, 'Spring', 'active')`, [campaign, WS1]);
        });
        ids.campaign = campaign;
        ids.meeting = await lead(WS1, "Mia Meeting", { campaign });
        ids.hot = await lead(WS1, "Hank Hot", { tier: "high" });
        ids.plain = await lead(WS1, "Pat Plain");
        ids.ours = await lead(WS1, "Olga Ours");
        ids.draft = await lead(WS1, "Dina Draft");
        ids.foreign = await lead(WS2, "Fred Foreign");
        await preview(WS1, await chatOf(ids.meeting), ids.meeting, "Can we talk Thursday?", "them", 30);
        await preview(WS1, await chatOf(ids.hot), ids.hot, "Interesting, tell me more", "them", 50);
        await preview(WS1, await chatOf(ids.plain), ids.plain, "Thanks", "them", 90);
        await preview(WS1, await chatOf(ids.ours), ids.ours, "Sent you the deck", "us", 20);
        await preview(WS1, await chatOf(ids.draft), ids.draft, "What does it cost?", "them", 10);
        await preview(WS2, await chatOf(ids.foreign), ids.foreign, "hello from another workspace", "them", 5);
        await execute(`INSERT INTO bot_turns (id, workspace_id, lead_id, campaign_id, intent, decision, created_at) VALUES (?, ?, ?, ?, 'meeting', 'queued', ?)`, [uid(), WS1, ids.meeting, campaign, ago(29)]);
        await execute(`INSERT INTO bot_drafts (id, workspace_id, lead_id, status, draft_text) VALUES (?, ?, ?, 'pending', 'Our plans start at 99')`, [uid(), WS1, ids.draft]);

        // Email: one thread of ours-last, one theirs-last, in an account the member owns; another account only the owner may open
        const acct = uid(), hidden = uid();
        for (const [id, owner, addr] of [[acct, MEMBER, "box@mine.test"], [hidden, OWNER, "private@mine.test"]]) {
            await execute(
                `INSERT INTO email_accounts (id, workspace_id, user_id, name, provider, email_address, smtp_host, smtp_port, smtp_user, status, daily_limit, sent_today, created_at, updated_at)
                 VALUES (?, ?, ?, 'Box', 'smtp', ?, 'smtp.mine.test', 587, ?, 'active', 50, 0, NOW(3), NOW(3))`,
                [id, WS1, owner, addr, addr],
            );
        }
        const thread = async (account: string, subject: string, inboundMin: number | null, outboundMin: number | null) => {
            const id = uid();
            const last = ago(Math.min(inboundMin ?? 9999, outboundMin ?? 9999));
            await execute(
                `INSERT INTO email_threads (id, workspace_id, email_account_id, thread_key, subject, snippet, participants_json, message_count, last_message_at, last_inbound_at, last_outbound_at, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, 2, ?, ?, ?, NOW(3), NOW(3))`,
                [id, WS1, account, `k-${id}`, subject, `snippet of ${subject}`, JSON.stringify([{ address: "pat@them.test", name: "Pat Them" }, { address: "box@mine.test", name: "Me" }]), last, inboundMin === null ? null : ago(inboundMin), outboundMin === null ? null : ago(outboundMin)],
            );
            return id;
        };
        ids.emailIn = await thread(acct, "Pricing question", 15, 200);
        ids.emailOut = await thread(acct, "Following up", 300, 40);
        ids.emailHidden = await thread(hidden, "Secret", 5, null);

        app = Fastify();
        app.decorate("authenticate", async (request: any, reply: any) => {
            const u = request.headers["x-test-user"];
            if (!u) return reply.code(401).send({ error: "unauthenticated" });
            request.auth = { userId: String(u) };
        });
        app.decorate("db", null);
        await app.register((await import("../routes/inbox/index.js")).default);
        await app.ready();
    });
    afterAll(async () => {
        if (!URL_) return;
        await wipe();
        if (app) await app.close();
        await closePool?.();
    });

    it("merges LinkedIn and email, newest-priority first in Needs reply, never another workspace or a hidden mailbox", async () => {
        const body = await list(OWNER, "view=needs_reply");
        expect(body.success).toBe(true);
        const names = body.items.map((i: any) => i.lead.name);
        expect(names).toContain("Mia Meeting");
        expect(names).not.toContain("Fred Foreign");
        expect(names).not.toContain("Olga Ours");
        // priority: meeting intent first, then the hot lead, then the rest oldest first
        expect(names[0]).toBe("Mia Meeting");
        expect(names[1]).toBe("Hank Hot");
        expect(body.items[0].intent).toMatchObject({ label: "wants_meeting" });
        expect(body.items[0].last_message).toMatchObject({ text: "Can we talk Thursday?", from: "them" });
        expect(body.items.some((i: any) => i.id === `em:${ids.emailHidden}`)).toBe(true); // owners see every mailbox
        const asMember = await list(MEMBER, "view=all");
        expect(asMember.items.some((i: any) => i.id === `em:${ids.emailHidden}`)).toBe(false);
        expect(asMember.items.some((i: any) => i.id === `em:${ids.emailIn}`)).toBe(true);
    });

    it("counts every view and the counts follow the filters", async () => {
        const all = await list(OWNER, "view=all");
        expect(all.counts).toMatchObject({ needs_reply: 6, bot_drafts: 1, waiting: 2, snoozed: 0, done: 0, all: 8 });
        const linkedin = await list(OWNER, "view=needs_reply&channel=linkedin");
        expect(linkedin.items.every((i: any) => i.channel === "linkedin")).toBe(true);
        expect(linkedin.counts.all).toBe(5);
        const campaign = await list(OWNER, `view=all&campaign_id=${ids.campaign}`);
        expect(campaign.items).toHaveLength(1);
        const hot = await list(OWNER, "view=all&hot=1");
        expect(hot.items.map((i: any) => i.lead.name)).toEqual(["Hank Hot"]);
        const q = await list(OWNER, "view=all&q=cost");
        expect(q.items.map((i: any) => i.lead.name)).toEqual(["Dina Draft"]);
    });

    it("shows the bot draft in its view and a plain row has no intent", async () => {
        const drafts = await list(OWNER, "view=bot_drafts");
        expect(drafts.items.map((i: any) => i.lead.name)).toEqual(["Dina Draft"]);
        expect(drafts.items[0].bot_draft_id).toBeTruthy();
        const waiting = await list(OWNER, "view=waiting");
        expect(waiting.items.map((i: any) => i.lead.name).sort()).toEqual(["Olga Ours", "Pat Them"].sort());
        const plain = (await list(OWNER, "view=all")).items.find((i: any) => i.lead.name === "Pat Plain");
        expect(plain.intent).toBeNull();
    });

    it("paginates with a cursor, 50 per page at most, no row twice and none missed", async () => {
        const seen: string[] = [];
        let cursor: string | null = null;
        let pages = 0;
        do {
            const body: any = await list(OWNER, `view=all&limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
            seen.push(...body.items.map((i: any) => i.id));
            cursor = body.next_cursor;
            pages++;
        } while (cursor && pages < 10);
        expect(new Set(seen).size).toBe(seen.length);
        expect(seen).toHaveLength(8);
        const priority: string[] = [];
        let c2: string | null = null;
        do {
            const body: any = await list(OWNER, `view=needs_reply&limit=2${c2 ? `&cursor=${encodeURIComponent(c2)}` : ""}`);
            priority.push(...body.items.map((i: any) => i.id));
            c2 = body.next_cursor;
        } while (c2);
        const once: any = await list(OWNER, "view=needs_reply");
        expect(priority).toEqual(once.items.map((i: any) => i.id));
        expect((await api(OWNER, "GET", "/api/v1/inbox/conversations?limit=51")).statusCode).toBe(400);
        expect((await api(OWNER, "GET", "/api/v1/inbox/conversations?cursor=garbage")).statusCode).toBe(400);
    });

    it("state is per person: archive hides it for me only, snooze returns it later, a newer reply resurfaces an archived chat", async () => {
        const chat = await chatOf(ids.plain);
        const key = `li:${chat}`;
        let res = await api(OWNER, "PATCH", `/api/v1/inbox/conversations/${encodeURIComponent(key)}/state`, { archived: true });
        expect(res.statusCode).toBe(200);
        expect((await list(OWNER, "view=needs_reply")).items.some((i: any) => i.id === key)).toBe(false);
        expect((await list(OWNER, "view=done")).items.map((i: any) => i.id)).toEqual([key]);
        expect((await list(MEMBER, "view=needs_reply")).items.some((i: any) => i.id === key)).toBe(true);
        // they write again: the archived chat is back in Needs reply
        await execute(`UPDATE inbox_conversation_preview SET last_at = ?, last_text = 'One more thing' WHERE workspace_id = ? AND conversation_key = ?`, [new Date(), WS1, key]);
        expect((await list(OWNER, "view=needs_reply")).items.some((i: any) => i.id === key)).toBe(true);

        const until = new Date(Date.now() + 3600_000).toISOString();
        res = await api(OWNER, "PATCH", `/api/v1/inbox/conversations/${encodeURIComponent(key)}/state`, { snoozed_until: until });
        expect(res.statusCode).toBe(200);
        const snoozed = await list(OWNER, "view=snoozed");
        expect(snoozed.items.map((i: any) => i.id)).toEqual([key]);
        expect(snoozed.items[0].snoozed_until).toBe(until);
        await api(OWNER, "PATCH", `/api/v1/inbox/conversations/${encodeURIComponent(key)}/state`, { snoozed_until: null });
        expect((await list(OWNER, "view=snoozed")).items).toHaveLength(0);
    });

    it("read state lives on the server: opening marks read, a newer reply is unread again, mark unread sticks", async () => {
        const chat = await chatOf(ids.hot);
        const key = `li:${chat}`;
        const unread = async () => (await list(MEMBER, "view=all")).items.find((i: any) => i.id === key).unread;
        expect(await unread()).toBe(true); // recent reply, no mark yet
        await api(MEMBER, "PATCH", `/api/v1/inbox/conversations/${encodeURIComponent(key)}/state`, { read: true });
        expect(await unread()).toBe(false);
        await api(MEMBER, "PATCH", `/api/v1/inbox/conversations/${encodeURIComponent(key)}/state`, { read: false });
        expect(await unread()).toBe(true);
        await api(MEMBER, "PATCH", `/api/v1/inbox/conversations/${encodeURIComponent(key)}/state`, { read: true });
        await new Promise((r) => setTimeout(r, 20));
        await execute(`UPDATE inbox_conversation_preview SET last_at = ? WHERE workspace_id = ? AND conversation_key = ?`, [new Date(), WS1, key]);
        expect(await unread()).toBe(true);
    });

    it("assignment is shared by the workspace and only to a member; a foreign or hidden id is a 404", async () => {
        const key = `li:${await chatOf(ids.draft)}`;
        const bad = await api(OWNER, "PATCH", `/api/v1/inbox/conversations/${encodeURIComponent(key)}/state`, { assigned_to: "someone-else" });
        expect(bad.statusCode).toBe(400);
        const ok = await api(OWNER, "PATCH", `/api/v1/inbox/conversations/${encodeURIComponent(key)}/state`, { assigned_to: MEMBER });
        expect(ok.statusCode).toBe(200);
        const seenByMember = (await list(MEMBER, "view=all&assigned=me")).items;
        expect(seenByMember.map((i: any) => i.id)).toEqual([key]);
        expect(seenByMember[0].assigned_to).toMatchObject({ id: MEMBER });
        expect((await api(VIEWER, "PATCH", `/api/v1/inbox/conversations/${encodeURIComponent(key)}/state`, { assigned_to: null })).statusCode).toBe(403);
        const foreign = `li:${await chatOf(ids.foreign)}`;
        expect((await api(OWNER, "PATCH", `/api/v1/inbox/conversations/${encodeURIComponent(foreign)}/state`, { archived: true })).statusCode).toBe(404);
        expect((await api(MEMBER, "PATCH", `/api/v1/inbox/conversations/${encodeURIComponent(`em:${ids.emailHidden}`)}/state`, { archived: true })).statusCode).toBe(404);
    });

    it("email state goes through the email inbox tables and bulk skips what the caller may not touch", async () => {
        const inKey = `em:${ids.emailIn}`;
        const res = await api(MEMBER, "POST", "/api/v1/inbox/conversations/state", { ids: [inKey, `em:${ids.emailHidden}`, "li:no-such-chat", "garbage"], archived: true });
        expect(res.statusCode).toBe(200);
        expect(res.json().updated).toEqual([inKey]);
        expect(res.json().skipped.sort()).toEqual([`em:${ids.emailHidden}`, "garbage", "li:no-such-chat"].sort());
        const row = (await queryOne(`SELECT archived_at FROM email_thread_user_state WHERE workspace_id = ? AND user_id = ? AND thread_id = ?`, [WS1, MEMBER, ids.emailIn])) as any;
        expect(row.archived_at).toBeTruthy();
        expect((await list(MEMBER, "view=done")).items.map((i: any) => i.id)).toEqual([inKey]);
        const tooMany = await api(MEMBER, "POST", "/api/v1/inbox/conversations/state", { ids: Array.from({ length: 201 }, (_, i) => `li:c${i}`), read: true });
        expect(tooMany.statusCode).toBe(400);
    });
});
