/**
 * Real-database checks for the warm intro routes (feature 2 of the fundraising work).
 *
 * Skipped unless CRM_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with the schema and migrations applied AND the tables of the funds
 * feature (110: vc_funds, vc_fund_people, fundraising_targets) and the portfolio feature (111: vc_portfolio) created. This file does not create
 * them: apply those migrations to the throwaway database only. It writes rows into workspaces named fi-ws-a, fi-ws-b: never point it at a real
 * database. The model is a fake; no model is called.
 *
 * Covers: no data at all, a direct connection, portfolio founder and colleague matches (URL variants, the public id held in profile_id, a lead that
 * is not connected never matches), the order of the routes, another workspace's connections never leaking, a person who is not an investor, a
 * missing vc_portfolio or fundraising_targets table, and the draft route (credits, limits, validation, role, tenancy).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

// these routes belong to the Funding suite (suite access, migration 182): without it they answer 404, so the suite is on for every test workspace
process.env.FUNDING_SUITE = "all";

const URL_ = process.env.CRM_TEST_DATABASE_URL;

describe.skipIf(!URL_)("Warm intro on a real database", () => {
    let execute: any, queryOne: any, query: any, closePool: any, app: any, resetTableCache: any, resetDraftLimit: any, ExhaustedError: any;
    const A = "fi-ws-a";
    const B = "fi-ws-b";
    const as = (u: string, ws = A) => ({ "x-test-user": u, "x-workspace-id": ws });
    const call = (method: string, url: string, body?: any, headers = as("fi-admin")) =>
        app.inject({ method, url, headers: { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, payload: body === undefined ? undefined : JSON.stringify(body) });
    const json = (res: any) => JSON.parse(res.body);

    let llmCalls: any[] = [];
    let llmBehaviour: (o: any) => Promise<any> = async () => ({});

    const id = () => randomUUID();
    const FUND = id(), P_INV = id(), P_PARTNER = id(), P_ASSOC = id(), P_FAR = id();
    const ago = (days: number) => new Date(Date.now() - days * 86_400_000);

    const lead = async (ws: string, over: Record<string, any>) => {
        const row = { id: id(), workspace_id: ws, lead_sheet_id: "fi-sheet", profile_id: `pid-${randomUUID().slice(0, 8)}`, name: "Someone", connection_status: null, created_at: new Date(), updated_at: new Date(), ...over };
        const cols = Object.keys(row);
        await execute(`INSERT INTO leads (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`, cols.map((c) => (row as any)[c]));
        return row;
    };
    const person = async (ws: string, name: string) => {
        const pid = id();
        await execute("INSERT INTO people (id, workspace_id, full_name) VALUES (?, ?, ?)", [pid, ws, name]);
        return pid;
    };
    const target = (ws: string, leadId: string, fundPersonId: string | null = P_INV) => execute("INSERT INTO fundraising_targets (id, workspace_id, lead_id, fund_id, fund_person_id) VALUES (?, ?, ?, ?, ?)", [id(), ws, leadId, FUND, fundPersonId]);

    let invA: any, invAPerson: string, invB: any, direct: any, nonInvestorPerson: string, personB: string;
    let devLead: any, oldLead: any, partnerLead: any, assocLead: any, pendingLead: any, foreignDev: any;

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, queryOne, query, closePool } = (await import("@plutomis/db")) as any);
        ({ resetTableCache } = await import("../services/fundraising-intro/tables.js"));
        ({ resetDraftLimit } = await import("../services/fundraising-intro/intro-draft.js"));
        ({ AiCreditsExhaustedError: ExhaustedError } = await import("../services/ai-credits/meter.js"));
        for (const t of ["vc_funds", "vc_fund_people", "fundraising_targets", "vc_portfolio"]) {
            const r = await queryOne("SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?", [t]);
            if (Number(r.n) === 0) throw new Error(`Table ${t} is missing: apply the funds (110) and portfolio (111) migrations to this throwaway database first`);
        }
        await cleanup();
        for (const [ws, owner] of [[A, "fi-admin"], [B, "fi-admin-b"]]) await execute("INSERT IGNORE INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)", [ws, ws, owner]);
        for (const [ws, u, role] of [[A, "fi-admin", "admin"], [A, "fi-viewer", "viewer"], [B, "fi-admin-b", "admin"]]) await execute("INSERT IGNORE INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, ?, 'api')", [ws, u, role]);

        // curated data (global)
        await execute("INSERT INTO vc_funds (id, slug, name) VALUES (?, 'fi-orbit', 'Orbit Capital')", [FUND]);
        await execute("INSERT INTO vc_fund_people (id, fund_id, name, title, kind, decision_maker, linkedin_url, profile_id) VALUES (?, ?, 'Asha Rao', 'General Partner', 'partner', 1, 'https://www.linkedin.com/in/asha-rao/', 'asha-rao')", [P_INV, FUND]);
        await execute("INSERT INTO vc_fund_people (id, fund_id, name, title, kind, decision_maker, linkedin_url, profile_id) VALUES (?, ?, 'Partner Bee', 'Partner', 'partner', 1, NULL, 'partner-bee')", [P_PARTNER, FUND]);
        await execute("INSERT INTO vc_fund_people (id, fund_id, name, title, kind, decision_maker, linkedin_url, profile_id) VALUES (?, ?, 'Assoc Cee', 'Associate', 'associate', 0, 'https://linkedin.com/in/Assoc-Cee?trk=1', NULL)", [P_ASSOC, FUND]);
        await execute("INSERT INTO vc_fund_people (id, fund_id, name, title, kind, decision_maker, linkedin_url, profile_id) VALUES (?, ?, 'Far Away', 'Principal', 'principal', 1, 'https://www.linkedin.com/in/far-away', 'far-away')", [P_FAR, FUND]);
        const deal = (company: string, year: number, founders: any[], sector = "fintech") =>
            execute("INSERT INTO vc_portfolio (id, fund_id, company, year, sector, founders_json) VALUES (?, ?, ?, ?, ?, ?)", [id(), FUND, company, year, sector, JSON.stringify(founders)]);
        await deal("NewCo", 2025, [{ name: "Dev Patel", linkedin_url: "https://www.linkedin.com/in/dev-patel/" }]);
        await deal("OldCo", 2019, [{ name: "Olga Old", linkedin_url: "https://linkedin.com/in/OLGA-OLD?x=1" }]);
        await deal("NoCo", 2024, [{ name: "Nobody Known", linkedin_url: "https://www.linkedin.com/in/nobody-known" }, { name: "No Link" }]);

        // workspace A: investor, connections, a pending lead with a matching URL
        invAPerson = await person(A, "Asha Rao");
        invA = await lead(A, { name: "Asha Rao", profile_url: "https://www.linkedin.com/in/asha-rao", person_id: invAPerson, shared_connections_count: 4, created_at: ago(60) });
        await target(A, invA.id);
        devLead = await lead(A, { name: "Dev Patel", profile_id: "ACoAA-dev", profile_url: "https://linkedin.com/in/dev-patel", connection_status: "connected" });
        oldLead = await lead(A, { name: "Olga Old", profile_id: "ACoAA-old", profile_url: "https://www.linkedin.com/in/olga-old/", connection_status: "connected" });
        partnerLead = await lead(A, { name: "Partner Bee", profile_id: "PARTNER-BEE", profile_url: "https://www.linkedin.com/in/ACoAAmember1", connection_status: "connected" });
        assocLead = await lead(A, { name: "Assoc Cee", profile_id: "ACoAA-assoc", profile_url: "https://www.linkedin.com/in/assoc-cee?miniProfile=1", connection_status: "connected" });
        pendingLead = await lead(A, { name: "Far Away", profile_id: "ACoAA-far", profile_url: "https://www.linkedin.com/in/far-away", connection_status: "pending" });
        nonInvestorPerson = await person(A, "Just A Lead");
        await lead(A, { name: "Just A Lead", person_id: nonInvestorPerson, connection_status: "connected" });
        // workspace B: its own investor lead with no connections, and a connection of someone else's that must never be seen from A
        personB = await person(B, "Asha Rao B");
        invB = await lead(B, { name: "Asha Rao", profile_url: "https://www.linkedin.com/in/asha-rao", person_id: personB });
        await target(B, invB.id);
        foreignDev = await lead(B, { name: "Dev Patel (B)", profile_url: "https://linkedin.com/in/dev-patel", connection_status: "connected", profile_id: "ACoAA-devb" });
        await execute("UPDATE leads SET connection_status = NULL WHERE id = ?", [foreignDev.id]); // B has no connections of its own

        const Fastify = (await import("fastify")).default;
        const routes = (await import("../routes/fundraising-intro/index.js")).default;
        app = Fastify();
        app.decorate("authenticate", async (request: any, reply: any) => {
            const u = request.headers["x-test-user"];
            if (!u) return reply.code(401).send({ success: false });
            request.auth = { userId: String(u) };
        });
        await app.register(routes, { llm: async (o: any) => (llmCalls.push(o), llmBehaviour(o)) });
        await app.ready();
    });

    async function cleanup() {
        await execute("DELETE FROM fundraising_targets WHERE workspace_id IN (?, ?)", [A, B]);
        await execute("DELETE FROM leads WHERE workspace_id IN (?, ?)", [A, B]);
        await execute("DELETE FROM people WHERE workspace_id IN (?, ?)", [A, B]);
        await execute("DELETE FROM business_profiles WHERE workspace_id IN (?, ?)", [A, B]);
        await execute("DELETE FROM vc_portfolio WHERE fund_id = ?", [FUND]);
        await execute("DELETE FROM vc_fund_people WHERE fund_id = ?", [FUND]);
        await execute("DELETE FROM vc_funds WHERE id = ?", [FUND]);
    }
    afterAll(async () => {
        for (const [from, to] of [["vc_portfolio_tmp", "vc_portfolio"], ["fundraising_targets_tmp", "fundraising_targets"]]) {
            const r = await queryOne("SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?", [from]);
            if (Number(r.n) > 0) await execute(`RENAME TABLE ${from} TO ${to}`);
        }
        await cleanup();
        await execute("DELETE FROM workspace_members WHERE workspace_id IN (?, ?)", [A, B]);
        await execute("DELETE FROM workspaces WHERE id IN (?, ?)", [A, B]);
        await app?.close();
        await closePool?.();
    });
    beforeEach(() => {
        llmCalls = [];
        llmBehaviour = async () => ({ message_to_connector: "Hi Partner, would you introduce me to Asha? A no is fine.", forwardable_blurb: "I build invoicing software and would value a short call." });
        resetDraftLimit();
        resetTableCache();
    });

    const pathOf = async (leadId: string, headers = as("fi-admin")) => json(await call("GET", `/api/v1/fundraising/leads/${leadId}/intro-path`, undefined, headers));

    it("a workspace without connections gets no routes and is told to import them (nothing leaks from workspace A)", async () => {
        const r = await pathOf(invB.id, as("fi-admin-b", B));
        expect(r.success).toBe(true);
        expect(r.data).toMatchObject({ investor: true, routes: [], best: null, needs_connections: true, connections: { count: 0, latest_added_at: null } });
        expect(r.data.fund.name).toBe("Orbit Capital");
        expect(r.data.portfolio_founders.every((f: any) => f.connected === false)).toBe(true);
        expect(r.data.portfolio.founders_connected).toBe(0);
    });

    it("finds colleague and portfolio founder routes in order, matching URL variants and the public id held in profile_id", async () => {
        const r = (await pathOf(invA.id)).data;
        expect(r.routes.map((x: any) => (x.name ? `${x.kind}:${x.name}` : x.kind))).toEqual([
            "colleague:Partner Bee", // a partner at the fund, matched by profile_id = public id
            "portfolio_founder:Dev Patel", // 2025, URL without www, trailing slash on the curated side
            "portfolio_founder:Olga Old", // 2019, upper case id and a query string on the curated side, trailing slash on ours
            "colleague:Assoc Cee", // not a decision maker, a query string on both sides
            "mutual",
        ]);
        expect(r.best).toMatchObject({ kind: "colleague", name: "Partner Bee", lead_id: partnerLead.id });
        expect(r.routes.find((x: any) => x.name === "Dev Patel")).toMatchObject({ lead_id: devLead.id, company: "NewCo", year: 2025 });
        expect(r.routes.some((x: any) => x.name === "Far Away")).toBe(false); // a lead that is not connected never matches
        expect(r.routes.some((x: any) => x.lead_id === foreignDev.id)).toBe(false); // workspace B's lead never appears
        expect(r.shared_connections).toMatchObject({ count: 4, stale: true });
        expect(r.connections.count).toBe(5);
        expect(r.needs_connections).toBe(false);
        expect(r.portfolio).toMatchObject({ available: true, founders_total: 4, founders_connected: 2, top_sector: "fintech" });
        expect(r.portfolio_founders.find((f: any) => f.name === "Nobody Known").connected).toBe(false);
        expect(r.investor_person).toMatchObject({ name: "Asha Rao", title: "General Partner" });
    });

    it("a direct connection is the best route and the shared count is not offered", async () => {
        direct = await lead(A, { name: "Asha Rao", profile_url: "https://www.linkedin.com/in/asha-rao", connection_status: "connected", shared_connections_count: 9, accepted_date: ago(3) });
        await target(A, direct.id);
        const r = (await pathOf(direct.id)).data;
        expect(r.best).toMatchObject({ kind: "direct", lead_id: direct.id });
        expect(r.lead.connected).toBe(true);
        expect(r.routes.some((x: any) => x.kind === "mutual")).toBe(false);
        expect(r.routes.some((x: any) => x.lead_id === invA.id)).toBe(false);
        expect(r.routes.length).toBe(5); // direct plus the four named routes (the other Asha lead, unconnected, is not a route)
        await execute("DELETE FROM fundraising_targets WHERE lead_id = ?", [direct.id]);
        await execute("DELETE FROM leads WHERE id = ?", [direct.id]);
    });

    it("a fresh shared connection count is not marked stale", async () => {
        const fresh = await lead(A, { name: "Asha Fresh", profile_url: "https://www.linkedin.com/in/asha-fresh", shared_connections_count: 2, created_at: ago(2) });
        await target(A, fresh.id);
        const r = (await pathOf(fresh.id)).data;
        expect(r.shared_connections).toMatchObject({ count: 2, stale: false });
        await execute("DELETE FROM fundraising_targets WHERE lead_id = ?", [fresh.id]);
        await execute("DELETE FROM leads WHERE id = ?", [fresh.id]);
    });

    it("the person route resolves the investor lead, says investor:false for others, and 404s a foreign or missing person", async () => {
        const ok = json(await call("GET", `/api/v1/fundraising/people/${invAPerson}/intro-path`));
        expect(ok.data.investor).toBe(true);
        expect(ok.data.lead.id).toBe(invA.id);
        expect(ok.data.best.name).toBe("Partner Bee");
        const notInv = json(await call("GET", `/api/v1/fundraising/people/${nonInvestorPerson}/intro-path`));
        expect(notInv).toEqual({ success: true, data: { investor: false } });
        const foreign = await call("GET", `/api/v1/fundraising/people/${invAPerson}/intro-path`, undefined, as("fi-admin-b", B));
        expect(foreign.statusCode).toBe(404);
        expect((await call("GET", `/api/v1/fundraising/people/${id()}/intro-path`)).statusCode).toBe(404);
        // a viewer can read the path
        expect((await call("GET", `/api/v1/fundraising/people/${invAPerson}/intro-path`, undefined, as("fi-viewer"))).statusCode).toBe(200);
    });

    it("a lead that is not a target answers investor:false; a foreign or missing lead is the same 404", async () => {
        expect((await pathOf(pendingLead.id)).data).toEqual({ investor: false });
        expect((await call("GET", `/api/v1/fundraising/leads/${invA.id}/intro-path`, undefined, as("fi-admin-b", B))).statusCode).toBe(404);
        expect((await call("GET", `/api/v1/fundraising/leads/${id()}/intro-path`)).statusCode).toBe(404);
        expect((await call("GET", `/api/v1/fundraising/leads/${invA.id}/intro-path`, undefined, { "x-workspace-id": A })).statusCode).toBe(401);
    });

    it("tolerates a missing vc_portfolio table: no founder routes, portfolio.available false", async () => {
        await execute("RENAME TABLE vc_portfolio TO vc_portfolio_tmp");
        try {
            resetTableCache();
            const r = (await pathOf(invA.id)).data;
            expect(r.portfolio).toMatchObject({ available: false, founders_total: 0, founders_connected: 0 });
            expect(r.routes.map((x: any) => x.kind)).toEqual(["colleague", "colleague", "mutual"]);
            expect(r.portfolio_founders).toEqual([]);
        } finally {
            await execute("RENAME TABLE vc_portfolio_tmp TO vc_portfolio");
            resetTableCache();
        }
    });

    it("tolerates a missing fundraising_targets table: nobody is an investor yet", async () => {
        await execute("RENAME TABLE fundraising_targets TO fundraising_targets_tmp");
        try {
            resetTableCache();
            expect((await pathOf(invA.id)).data).toEqual({ investor: false });
            expect(json(await call("GET", `/api/v1/fundraising/people/${invAPerson}/intro-path`)).data).toEqual({ investor: false });
        } finally {
            await execute("RENAME TABLE fundraising_targets_tmp TO fundraising_targets");
            resetTableCache();
        }
    });

    describe("the draft", () => {
        const draft = (leadId: string, body: any = {}, headers = as("fi-admin")) => call("POST", `/api/v1/fundraising/leads/${leadId}/intro-draft`, body, headers);

        it("asks the best named route by default, using only the stored facts, and strips dashes", async () => {
            await execute("INSERT INTO business_profiles (workspace_id, what_we_do, offer_summary, proof_points) VALUES (?, 'We make invoicing software for freelancers.', 'Offer text', ?)", [A, JSON.stringify(["CANARY-PROOF-POINT 10x revenue"])]);
            llmBehaviour = async () => ({ message_to_connector: "Hi Partner — would you introduce me to Asha? A no is fine.", forwardable_blurb: "I build invoicing tools – for freelancers. A short call would help." });
            const res = await draft(invA.id);
            expect(res.statusCode).toBe(200);
            const d = json(res).data;
            expect(d.message_to_connector).toBe("Hi Partner, would you introduce me to Asha? A no is fine.");
            expect(d.forwardable_blurb).toBe("I build invoicing tools, for freelancers. A short call would help.");
            expect(d.connector).toMatchObject({ lead_id: partnerLead.id, name: "Partner Bee" });
            expect(d.missing_profile).toBe(false);
            expect(llmCalls).toHaveLength(1);
            const prompt = llmCalls[0].prompt as string;
            expect(prompt).toContain("We make invoicing software for freelancers.");
            expect(prompt).toContain("Asha Rao, General Partner, at Orbit Capital");
            expect(prompt).toContain("Partner Bee");
            expect(prompt).toContain("fintech");
            expect(prompt).not.toContain("CANARY");
            expect(prompt).not.toContain("Offer text"); // offer_summary only fills in when what_we_do is empty
            await execute("DELETE FROM business_profiles WHERE workspace_id = ?", [A]);
        });

        it("a chosen connector is used; a person who is not a route is a 400", async () => {
            const res = await draft(invA.id, { connector_lead_id: devLead.id });
            expect(res.statusCode).toBe(200);
            expect(json(res).data.connector).toMatchObject({ lead_id: devLead.id, name: "Dev Patel" });
            expect(llmCalls[0].prompt).toContain("NewCo");
            expect((await draft(invA.id, { connector_lead_id: pendingLead.id })).statusCode).toBe(400);
            expect((await draft(invA.id, { connector_lead_id: foreignDev.id })).statusCode).toBe(400);
            expect(llmCalls).toHaveLength(1);
        });

        it("says so when the business profile is empty", async () => {
            expect(json(await draft(invA.id)).data.missing_profile).toBe(true);
        });

        it("a lead with nobody to ask is a 400 and never reaches the model", async () => {
            const res = await draft(invB.id, {}, as("fi-admin-b", B));
            expect(res.statusCode).toBe(400);
            expect(llmCalls).toHaveLength(0);
        });

        it("validates the body, the role and the workspace", async () => {
            expect((await draft(invA.id, { connector_lead_id: 5 })).statusCode).toBe(400);
            expect((await draft(invA.id, { extra: true })).statusCode).toBe(400);
            expect((await draft(invA.id, {}, as("fi-viewer"))).statusCode).toBe(403);
            expect((await draft(invA.id, {}, as("fi-admin-b", B))).statusCode).toBe(404);
            expect((await draft(pendingLead.id)).statusCode).toBe(404); // not an investor
            expect(llmCalls).toHaveLength(0);
        });

        it("an incomplete or placeholder answer is a 503 with a plain message", async () => {
            llmBehaviour = async () => ({ message_to_connector: "Hi [Name], please intro me", forwardable_blurb: "Short call?" });
            const res = await draft(invA.id);
            expect(res.statusCode).toBe(503);
            expect(json(res).error.code).toBe("unavailable");
            llmBehaviour = async () => ({});
            expect((await draft(invA.id)).statusCode).toBe(503);
            llmBehaviour = async () => {
                throw new Error("raw provider failure with secrets");
            };
            const failed = await draft(invA.id);
            expect(failed.statusCode).toBe(503);
            expect(failed.body).not.toContain("secrets");
        });

        it("answers 402 ai_credits_exhausted when the workspace is out of credits", async () => {
            llmBehaviour = async () => {
                throw new ExhaustedError();
            };
            const res = await draft(invA.id);
            expect(res.statusCode).toBe(402);
            expect(json(res).error.code).toBe("ai_credits_exhausted");
        });

        it("is limited to 20 drafts an hour per workspace", async () => {
            for (let i = 0; i < 20; i++) expect((await draft(invA.id)).statusCode).toBe(200);
            expect((await draft(invA.id)).statusCode).toBe(429);
            // another workspace is not affected (its lead has nobody to ask, so 400, but not 429)
            expect((await draft(invB.id, {}, as("fi-admin-b", B))).statusCode).toBe(400);
        });

        it("stores nothing: no lead, message or template row changes", async () => {
            const before = await queryOne("SELECT (SELECT COUNT(*) FROM leads WHERE workspace_id = ?) AS l, (SELECT COUNT(*) FROM message_templates WHERE workspace_id = ?) AS t", [A, A]);
            await draft(invA.id);
            const after = await queryOne("SELECT (SELECT COUNT(*) FROM leads WHERE workspace_id = ?) AS l, (SELECT COUNT(*) FROM message_templates WHERE workspace_id = ?) AS t", [A, A]);
            expect(after).toEqual(before);
        });
    });
});
