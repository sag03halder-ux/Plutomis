/**
 * "Pluto follow-ups" follow-ups on a real database (migration 103), through the REAL send service, the real SOP reader (docs marked for the
 * follow_ups job), the real gates and the real audit table. Only the model and Unipile are faked.
 *
 * Skipped unless SOP_FOLLOWUP_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with the schema and migrations applied (baseline 28, then
 * 29 to 103). It writes rows into workspaces sop-ws-a and sop-ws-b: never point it at a real database.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const URL_ = process.env.SOP_FOLLOWUP_TEST_DATABASE_URL;

const mocks = vi.hoisted(() => ({ llm: vi.fn(), increment: vi.fn(), profile: vi.fn(), posts: vi.fn() }));
// The follow-up claim now runs as real SQL on MariaDB (the helper only adds the audit-table switch).
vi.mock("@plutomis/db", async (importOriginal) => (await import("./helpers/sop-fixture.js")).claimStandIn(importOriginal as any));
vi.mock("../services/bot/llm.js", async (importOriginal) => ({ ...((await importOriginal()) as any), groqLlm: (req: any) => mocks.llm(req) }));
vi.mock("../lib/unipile.js", () => ({ unipileFetch: (...a: any[]) => mocks.posts(...a), fetchLinkedInProfile: (...a: any[]) => mocks.profile(...a), getUnipileConfig: () => ({ apiKey: "k", apiUrl: "http://unipile.test" }) }));
vi.mock("../services/increment-campaign-metric.service.js", () => ({ incrementCampaignMetric: mocks.increment }));
vi.mock("../services/lib/unipile-account-resolver.js", () => ({ resolveUnipileAccountId: async () => ({ unipileAccountId: "uni-sop", row: { id: "x" } }) }));

describe.skipIf(!URL_)("SOP follow-ups on a real database", () => {
    let execute: any, query: any, queryOne: any, closePool: any, sendFollowUpMessage: any, resolveFollowUpText: any, app: any;
    const WS = "sop-ws-a";
    const WS2 = "sop-ws-b";
    const RUN = randomUUID().slice(0, 8);
    const ACC = randomUUID();
    const CAMP = randomUUID();
    const CAMP2 = randomUUID();
    const DOC = randomUUID();
    const DOC2 = randomUUID();
    const SHEET = `sheet-${RUN}`;
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const sent: string[] = [];
    let n = 0;
    const lid = () => randomUUID();
    /** the limiter keys on the Authorization header (the guard has not run yet when it counts), so each test caller gets its own */
    const H = (user: string, ws: string, auth = `t-${randomUUID()}`) => ({ "x-test-user": user, "x-workspace-id": ws, authorization: auth });

    const STEPS = [
        { mode: "ai_sop", message: "Hi {{first_name}}, did you see my note? Happy to share details.", delay: 1, ai_goal: "Ask if they saw my note" },
        { message: "Plain second follow-up", delay: 2 },
    ];
    const SOP_MD = "# Follow-up rules\nKeep it short and warm. Offer a free 15 minute pipeline review. Never promise results.";
    const GOOD = (first = "Jordan") => `Hi ${first}, as Head of Sales at Northwind you likely juggle a lot of pipeline. Would a free 15 minute pipeline review help?`;
    const TWO_FACTS = [{ source: "lead", quote: "Head of Sales at Northwind" }, { source: "lead", quote: "outbound teams that book meetings with logistics buyers" }];
    const llmOk = (message = GOOD(), facts: any[] = TWO_FACTS) => ({ text: JSON.stringify({ message, facts_used: facts }), tokensIn: 100, tokensOut: 40, model: "fake-writer" });

    async function addLead(over: Record<string, any> = {}) {
        n++;
        const row = {
            id: lid(), workspace_id: WS, campaign_id: CAMP, lead_sheet_id: SHEET, profile_id: `p-${RUN}-${n}`, name: "Jordan Lee", first_name: "Jordan", last_name: "Lee",
            headline: "Head of Sales at Northwind", occupation: "Head of Sales", current_company: "Northwind", location: "Austin", status: "accepted", process_step: "follow_up_message",
            assigned_account_id: ACC, created_at: new Date(), updated_at: new Date(), ...over,
        };
        await execute(`INSERT INTO leads (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`, Object.values(row));
        return row.id as string;
    }
    const send = (leadId: string, index = 0, over: Record<string, any> = {}) =>
        sendFollowUpMessage(null, { lead_id: leadId, account_id: ACC, message: STEPS[index]!.message, message_index: index, campaign_id: CAMP, sop_mode: true, ...over }, log);
    const rows = (leadId: string) => query(`SELECT * FROM follow_up_ai_messages WHERE lead_id = ? ORDER BY step_index`, [leadId]);
    const tagDoc = (on: boolean) => (on ? execute(`INSERT IGNORE INTO doc_ai_jobs (workspace_id, doc_id, job) VALUES (?, ?, 'follow_ups')`, [WS, DOC]) : execute(`DELETE FROM doc_ai_jobs WHERE workspace_id = ? AND doc_id = ?`, [WS, DOC]));

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        ({ sendFollowUpMessage } = await import("../services/send-follow-up-message.service.js"));
        ({ resolveFollowUpText } = await import("../services/follow-ups/sop-follow-up.service.js"));
        for (const [id, owner] of [[WS, "u-sop-admin"], [WS2, "u-sop-other"]]) await execute(`INSERT IGNORE INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [id, id, owner]);
        for (const [ws, u, role] of [[WS, "u-sop-admin", "admin"], [WS, "u-sop-viewer", "viewer"], [WS, "u-sop-member", "member"], [WS2, "u-sop-other", "admin"]]) {
            await execute(`INSERT IGNORE INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, ?, 'api')`, [ws, u, role]);
        }
        await execute(`INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, first_name, last_name, headline, occupation, current_company, location, status) VALUES (?, ?, ?, ?, ?, 'Priya Shah', 'Priya', 'Shah', 'Founder at Acme', 'Founder', 'Acme', 'Pune', 'active')`, [ACC, WS, `uni-${RUN}`, `prov-${RUN}`, "u-sop-admin"]);
        await execute(`INSERT INTO campaigns (id, workspace_id, name, status, follow_up_messages, linkedin_account_id, lead_sheet_id) VALUES (?, ?, 'SOP campaign', 'active', ?, ?, ?)`, [CAMP, WS, JSON.stringify(STEPS), ACC, SHEET]);
        await execute(`INSERT INTO campaigns (id, workspace_id, name, status, follow_up_messages) VALUES (?, ?, 'Foreign campaign', 'draft', '[]')`, [CAMP2, WS2]);
        for (const [id, title, md] of [[DOC, "Follow-up SOP", SOP_MD], [DOC2, "Unrelated notes", "Our secret lunch menu."]]) {
            await execute(`INSERT INTO docs (id, workspace_id, title, content_json, content_md, content_hash, created_by, visibility, agent_visible, version) VALUES (?, ?, ?, '{}', ?, ?, 'u-sop-admin', 'workspace', 1, 4)`, [id, WS, title, md, randomUUID().slice(0, 16)]);
        }
        await tagDoc(true);
        mocks.increment.mockResolvedValue({ success: true });
        vi.stubGlobal("fetch", async (_url: string, init: any) => {
            sent.push(String(init?.body?.get?.("text") ?? ""));
            return { ok: true, status: 200, text: async () => JSON.stringify({ chat_id: "chat-sop", id: `m-${sent.length}` }), json: async () => ({}) };
        });

        const Fastify = (await import("fastify")).default;
        const rateLimit = (await import("@fastify/rate-limit")).default;
        app = Fastify({ logger: false });
        app.decorateRequest("auth", null);
        app.decorate("authenticate", async (request: any, reply: any) => {
            const u = request.headers["x-test-user"];
            if (!u) return reply.code(401).send({ success: false, error: { code: "unauthorized", message: "no" } });
            request.auth = { userId: String(u) };
        });
        await app.register(rateLimit, { global: false });
        await app.register((await import("../routes/follow-ups/index.js")).default);
        await app.ready();
    });
    afterAll(async () => {
        for (const t of ["follow_up_ai_messages", "outbound_message_log", "leads", "campaigns", "linkedin_accounts", "docs", "doc_ai_jobs", "doc_job_usage"]) {
            await execute(`DELETE FROM ${t} WHERE workspace_id IN (?, ?)`, [WS, WS2]).catch(() => undefined);
        }
        await execute(`DELETE FROM workspace_members WHERE workspace_id IN (?, ?)`, [WS, WS2]);
        await execute(`DELETE FROM workspaces WHERE id IN (?, ?)`, [WS, WS2]);
        await app?.close();
        vi.unstubAllGlobals();
        await closePool?.();
    });
    beforeEach(async () => {
        sent.length = 0;
        mocks.llm.mockReset();
        mocks.llm.mockResolvedValue(llmOk());
        mocks.profile.mockReset();
        mocks.posts.mockReset();
        mocks.profile.mockResolvedValue({ summary: "I build outbound teams that book meetings with logistics buyers.", public_identifier: "jordan-lee" });
        mocks.posts.mockResolvedValue({ items: [] });
        await tagDoc(true);
    });

    it("writes the message for the lead, sends exactly that text, and records the audit row, the docs and the usage", async () => {
        const lead = await addLead();
        const r = await send(lead);
        expect(r.success).toBe(true);
        expect(sent).toEqual([GOOD()]);
        expect(mocks.llm).toHaveBeenCalledTimes(1);
        const prompt = JSON.stringify(mocks.llm.mock.calls[0]![0].messages);
        expect(prompt).toContain("Offer a free 15 minute pipeline review"); // the SOP
        expect(prompt).toContain("Founder at Acme"); // the sender
        expect(prompt).toContain("Head of Sales at Northwind"); // the lead
        expect(prompt).not.toContain("secret lunch menu"); // a doc not marked for follow-ups is never read
        expect(prompt).toContain("I build outbound teams that book meetings with logistics buyers"); // the lead's About, read lazily
        const [row] = await rows(lead);
        expect(row).toMatchObject({ mode: "ai", step_index: 0, channel: "linkedin", campaign_id: CAMP, workspace_id: WS, model: "fake-writer", fallback_reason: null, final_text: GOOD() });
        expect(row.sent_at).toBeTruthy();
        expect(JSON.parse(row.doc_refs)).toEqual([{ id: DOC, title: "Follow-up SOP", version: 4 }]);
        expect(JSON.parse(row.facts_used)).toEqual(TWO_FACTS);
        const usage = await queryOne(`SELECT * FROM doc_job_usage WHERE workspace_id = ? AND doc_id = ? AND job = 'follow_ups'`, [WS, DOC]);
        expect(usage?.last_version).toBe(4);
        expect((await queryOne(`SELECT sent_follow_up_indexes s FROM leads WHERE id = ?`, [lead])).s).toBe("[0]");
    });

    it("a retry of the same follow-up reuses the stored text: no second model call, no second row, the same words", async () => {
        const lead = await addLead();
        await send(lead);
        mocks.llm.mockResolvedValue(llmOk("Hi Jordan, a different Head of Sales at Northwind note about a free 15 minute call, anyway."));
        await execute(`UPDATE leads SET sent_follow_up_indexes = '[]' WHERE id = ?`, [lead]); // the claim was released, the job runs again
        const again = await send(lead);
        expect(again.success).toBe(true);
        expect(sent).toEqual([GOOD(), GOOD()]);
        expect(mocks.llm).toHaveBeenCalledTimes(1);
        expect(await rows(lead)).toHaveLength(1);
    });

    it("two sends racing for the same step: ONE asks the model, the other waits, and there is one row and one text", async () => {
        const lead = await addLead();
        const l = await queryOne(`SELECT * FROM leads WHERE id = ?`, [lead]);
        const acct = await queryOne(`SELECT * FROM linkedin_accounts WHERE id = ?`, [ACC]);
        mocks.llm.mockImplementation(async () => {
            await new Promise((r) => setTimeout(r, 150));
            return llmOk();
        });
        const input = { workspaceId: WS, campaignId: CAMP, lead: l, account: acct, stepIndex: 0, stepTotal: 2, stepRaw: STEPS[0], templateText: "Hi Jordan, did you see my note?" };
        const [a, b] = await Promise.all([resolveFollowUpText(input), resolveFollowUpText(input)]);
        expect([a.kind, b.kind].sort()).toEqual(["send", "wait"]);
        expect(mocks.llm).toHaveBeenCalledTimes(1);
        expect(await rows(lead)).toHaveLength(1);
        const again = await resolveFollowUpText(input);
        expect(again).toMatchObject({ kind: "send", reused: true, text: GOOD() });
    });

    it("a plain step and a manual send are never rewritten", async () => {
        const lead = await addLead();
        await send(lead, 1);
        await send(lead, 0, { sop_mode: undefined, message: "Exactly what the person typed" });
        expect(sent).toEqual(["Plain second follow-up", "Exactly what the person typed"]);
        expect(mocks.llm).not.toHaveBeenCalled();
        expect(await rows(lead)).toHaveLength(0);
    });

    it("no document marked for follow-ups: the template is sent, the reason is recorded, the model is not asked", async () => {
        await tagDoc(false);
        const lead = await addLead();
        await send(lead);
        expect(sent).toEqual(["Hi Jordan, did you see my note? Happy to share details."]);
        expect(mocks.llm).not.toHaveBeenCalled();
        const [row] = await rows(lead);
        expect(row).toMatchObject({ mode: "fallback", fallback_reason: "no_sop", final_text: sent[0] });
        expect(row.fallback_detail).toMatch(/marked for follow-ups/);
    });

    it("a lead with nothing but a name gets the template (no_lead_facts)", async () => {
        const lead = await addLead({ headline: null, occupation: null, current_company: null, location: null });
        mocks.profile.mockResolvedValue({ summary: "" }); // LinkedIn has no About text for them either
        await send(lead);
        expect(sent[0]).toMatch(/^Hi Jordan, did you see my note/);
        expect(mocks.llm).not.toHaveBeenCalled();
        expect((await rows(lead))[0]).toMatchObject({ mode: "fallback", fallback_reason: "no_lead_facts" });
    });

    it("an unset key and an unreadable answer are FINAL: each sends the template (a temporary model error is retried instead, see the retry tests)", async () => {
        for (const [setup, reason] of [
            [() => mocks.llm.mockRejectedValue(new Error("GROQ_API_KEY is not set")), "model_unavailable"],
            [() => mocks.llm.mockResolvedValue({ text: "I cannot help", tokensIn: 1, tokensOut: 1, model: "m" }), "bad_reply"],
        ] as const) {
            sent.length = 0;
            setup();
            const lead = await addLead();
            expect((await send(lead)).success).toBe(true);
            expect(sent[0]).toMatch(/^Hi Jordan, did you see my note/);
            expect((await rows(lead))[0]).toMatchObject({ mode: "fallback", fallback_reason: reason });
        }
    });

    it("a message that fails a gate is repaired once, and when it still fails the template goes out (an invented number)", async () => {
        mocks.llm.mockResolvedValue(llmOk("Hi Jordan, as Head of Sales at Northwind you will like how we lifted reply rates by 83 percent. Free 15 minute call?"));
        const lead = await addLead();
        await send(lead);
        expect(mocks.llm).toHaveBeenCalledTimes(2);
        expect(JSON.stringify(mocks.llm.mock.calls[1]![0].messages)).toContain("rejected");
        expect(sent[0]).toMatch(/^Hi Jordan, did you see my note/);
        expect((await rows(lead))[0]).toMatchObject({ mode: "fallback", fallback_reason: "ungrounded_number" });
    });

    it("the repair attempt can succeed", async () => {
        mocks.llm.mockResolvedValueOnce(llmOk("Hi Marcus, as Head of Sales at Northwind a free 15 minute pipeline review may help.")).mockResolvedValueOnce(llmOk());
        const lead = await addLead();
        await send(lead);
        expect(sent).toEqual([GOOD()]);
        expect((await rows(lead))[0]).toMatchObject({ mode: "ai", tokens_in: 200, tokens_out: 80 });
    });

    it("when the audit table cannot be used (migration 103 not applied) the template is sent and no AI text goes out", async () => {
        (globalThis as any).__sopBreakAudit = true;
        try {
            const lead = await addLead();
            expect((await send(lead)).success).toBe(true);
            expect(sent[0]).toMatch(/^Hi Jordan, did you see my note/);
            expect(mocks.llm).not.toHaveBeenCalled();
        } finally {
            (globalThis as any).__sopBreakAudit = false;
        }
    });

    it("the preview writes a sample without sending or storing anything, and shows the facts it used", async () => {
        const lead = await addLead();
        const before = await query(`SELECT COUNT(*) c FROM follow_up_ai_messages WHERE workspace_id = ?`, [WS]);
        const res = await app.inject({
            method: "POST", url: "/api/v1/follow-ups/ai-preview", headers: H("u-sop-member", WS),
            payload: { campaign_id: CAMP, lead_id: lead, step_index: 0, step: { message: "Hi {{first_name}}, did you see my note?", ai_goal: "Ask if they saw my note" } },
        });
        expect(res.statusCode).toBe(200);
        const data = res.json().data;
        expect(data).toMatchObject({ source: "ai", text: GOOD(), sender_name: "Priya Shah", lead: { id: lead, name: "Jordan Lee" } });
        expect(data.facts).toEqual(TWO_FACTS);
        expect(data.docs).toEqual([{ id: DOC, title: "Follow-up SOP", version: 4 }]);
        expect(data.fallback_text).toBe("Hi Jordan, did you see my note?");
        expect(sent).toHaveLength(0);
        expect(await query(`SELECT COUNT(*) c FROM follow_up_ai_messages WHERE workspace_id = ?`, [WS])).toEqual(before);
    });

    it("the preview says why it fell back (no SOP) and shows the template", async () => {
        await tagDoc(false);
        const lead = await addLead();
        const res = await app.inject({ method: "POST", url: "/api/v1/follow-ups/ai-preview", headers: H("u-sop-admin", WS), payload: { campaign_id: CAMP, lead_id: lead, step_index: 0, step: { message: "Hi {{first_name}}, template" } } });
        expect(res.json().data).toMatchObject({ source: "fallback", reason: "no_sop", text: "Hi Jordan, template" });
    });

    it("preview and screens: a viewer cannot preview, a foreign campaign or lead is a 404, a stranger is refused", async () => {
        const lead = await addLead();
        const post = (user: string, ws: string, body: any) => app.inject({ method: "POST", url: "/api/v1/follow-ups/ai-preview", headers: H(user, ws), payload: body });
        const ok = { campaign_id: CAMP, lead_id: lead, step_index: 0, step: { message: "x" } };
        expect((await post("u-sop-viewer", WS, ok)).statusCode).toBe(403);
        expect((await post("u-sop-other", WS2, ok)).statusCode).toBe(404);
        expect((await post("u-sop-admin", WS, { ...ok, campaign_id: CAMP2 })).statusCode).toBe(404);
        expect((await post("u-sop-admin", WS, { ...ok, lead_id: randomUUID() })).statusCode).toBe(404);
        expect((await post("u-sop-admin", WS, { ...ok, extra: 1 })).statusCode).toBe(400);
        expect((await post("u-sop-stranger", WS, ok)).statusCode).toBeGreaterThanOrEqual(401);
        expect(mocks.llm).not.toHaveBeenCalled();

        const docs = await app.inject({ method: "GET", url: "/api/v1/follow-ups/sop-docs", headers: { "x-test-user": "u-sop-viewer", "x-workspace-id": WS } });
        expect(docs.json().data.docs.map((d: any) => d.title)).toEqual(["Follow-up SOP"]);
        const leads = await app.inject({ method: "GET", url: `/api/v1/follow-ups/sample-leads?campaign_id=${CAMP}&q=Jord`, headers: { "x-test-user": "u-sop-viewer", "x-workspace-id": WS } });
        expect(leads.json().data.leads.length).toBeGreaterThan(0);
        expect(leads.json().data.leads[0]).toMatchObject({ name: "Jordan Lee", headline: "Head of Sales at Northwind", company: "Northwind" });
        const foreign = await app.inject({ method: "GET", url: `/api/v1/follow-ups/sample-leads?campaign_id=${CAMP2}`, headers: H("u-sop-admin", WS) });
        expect(foreign.statusCode).toBe(404);
        const foreignDocs = await app.inject({ method: "GET", url: "/api/v1/follow-ups/sop-docs", headers: { "x-test-user": "u-sop-other", "x-workspace-id": WS2 } });
        expect(foreignDocs.json().data.docs).toEqual([]);
    });

    it("the preview is rate limited (10 a minute per person)", async () => {
        const lead = await addLead();
        const codes: number[] = [];
        const headers = H("u-sop-member", WS, "t-rate-limit-person");
        for (let i = 0; i < 12; i++) {
            const res = await app.inject({ method: "POST", url: "/api/v1/follow-ups/ai-preview", headers, payload: { campaign_id: CAMP, lead_id: lead, step_index: 0, step: { message: "x" } } });
            codes.push(res.statusCode);
        }
        expect(codes.slice(0, 10).every((c) => c === 200)).toBe(true);
        expect(codes.slice(10)).toEqual([429, 429]);
    });
});
