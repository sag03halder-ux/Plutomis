/**
 * The workspace guard proves access to the workspace in the header; these tests pin the rest of tenant isolation:
 * ids in the query/body must belong to that same workspace (otherwise one customer could pair their own header
 * with another customer's ids and read, change, or send from that customer's LinkedIn account).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const mocks = vi.hoisted(() => ({ queryOne: vi.fn(), query: vi.fn(), execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, query: mocks.query, execute: mocks.execute, getPool: vi.fn(() => ({})) }));

import { verifyWorkspaceAccess } from "../middleware/workspace-guard.js";

const MINE = "11111111-1111-4111-8111-111111111111";
const THEIRS = "22222222-2222-4222-8222-222222222222";

describe("verifyWorkspaceAccess: tenant isolation", () => {
    let app: any;
    beforeAll(async () => {
        app = Fastify();
        app.decorateRequest("auth", null);
        app.decorateRequest("workspace", null);
        app.addHook("preHandler", async (request: any) => { request.auth = { userId: "user-1" }; });
        app.addHook("preHandler", verifyWorkspaceAccess);
        app.post("/x", async (request: any) => ({ ok: true, workspace: request.workspace.id }));
        app.get("/x", async (request: any) => ({ ok: true, workspace: request.workspace.id }));
        await app.ready();
    });
    afterAll(async () => { await app?.close(); });

    beforeEach(() => {
        mocks.queryOne.mockReset();
        mocks.query.mockReset();
        // the caller can open MINE only
        mocks.queryOne.mockImplementation(async (_sql: string, params: unknown[]) => (params[0] === MINE ? { id: MINE } : null));
        mocks.query.mockImplementation(async (sql: string, params: unknown[]) => {
            // earlier Unipile ids (linkedin_account_aliases) and the rows they point at
            if (sql.includes("FROM linkedin_account_aliases")) {
                const ids = params as string[];
                return [
                    ...(ids.includes("my-old-unipile") ? [{ account_row_id: "my-row", workspace_id: MINE }] : []),
                    ...(ids.includes("their-old-unipile") ? [{ account_row_id: "their-row", workspace_id: THEIRS }] : []),
                    // an account that was moved from THEIRS to MINE: the row's workspace decides, not the one written on the alias
                    ...(ids.includes("moved-old-unipile") ? [{ account_row_id: "moved-row", workspace_id: THEIRS }] : []),
                ];
            }
            if (sql.includes("SELECT id, workspace_id FROM linkedin_accounts WHERE id IN")) {
                const ids = params as string[];
                return [
                    ...(ids.includes("my-row") ? [{ id: "my-row", workspace_id: MINE }] : []),
                    ...(ids.includes("their-row") ? [{ id: "their-row", workspace_id: THEIRS }] : []),
                    ...(ids.includes("moved-row") ? [{ id: "moved-row", workspace_id: MINE }] : []),
                ];
            }
            if (sql.includes("FROM linkedin_accounts")) {
                const ids = params as string[];
                return [
                    ...(ids.includes("my-acc") || ids.includes("my-unipile") ? [{ workspace_id: MINE }] : []),
                    ...(ids.includes("their-acc") || ids.includes("their-unipile") ? [{ workspace_id: THEIRS }] : []),
                ];
            }
            if (sql.includes("FROM lead_sheets")) return (params as string[]).includes("their-sheet") ? [{ workspace_id: THEIRS }] : (params as string[]).includes("my-sheet") ? [{ workspace_id: MINE }] : [];
            if (sql.includes("FROM campaigns")) return (params as string[]).includes("their-camp") ? [{ workspace_id: THEIRS }] : [];
            return [];
        });
    });

    const post = (body: object, ws: string = MINE) =>
        app.inject({ method: "POST", url: "/x", payload: body, headers: { "x-workspace-id": ws } });

    it("lets a request through when everything it names is in its own workspace", async () => {
        const res = await post({ workspace_id: MINE, account_id: "my-acc", lead_sheet_id: "my-sheet" });
        expect(res.statusCode).toBe(200);
    });

    it("refuses another workspace's id in the body next to the caller's own header", async () => {
        const res = await post({ workspace_id: THEIRS });
        expect(res.statusCode).toBe(403);
        expect(res.json().error.code).toBe("workspace_mismatch");
    });

    it("refuses another workspace's id in the query string", async () => {
        const res = await app.inject({ method: "GET", url: `/x?workspace_id=${THEIRS}`, headers: { "x-workspace-id": MINE } });
        expect(res.statusCode).toBe(403);
    });

    it("refuses a LinkedIn account that belongs to another workspace (by database id or Unipile id)", async () => {
        expect((await post({ account_id: "their-acc" })).statusCode).toBe(403);
        expect((await post({ account_id: "their-unipile" })).statusCode).toBe(403);
        expect((await post({ linkedin_account_id: "their-acc" })).statusCode).toBe(403);
        expect((await post({ linkedinAccountIds: ["my-acc", "their-acc"] })).statusCode).toBe(403);
    });

    it("refuses an EARLIER Unipile id (alias) of another workspace's account, and lets the caller's own old ids through", async () => {
        expect((await post({ account_id: "their-old-unipile" })).statusCode).toBe(403);
        expect((await post({ linkedinAccountIds: ["my-acc", "their-old-unipile"] })).statusCode).toBe(403);
        expect((await post({ account_id: "my-old-unipile" })).statusCode).toBe(200);
        expect((await post({ account_id: "moved-old-unipile" })).statusCode).toBe(200);
    });

    it("refuses another workspace's lead sheet or campaign", async () => {
        expect((await post({ lead_sheet_id: "their-sheet" })).statusCode).toBe(403);
        expect((await post({ campaign_id: "their-camp" })).statusCode).toBe(403);
    });

    it("leaves ids that match nothing alone (the handler says 'not found' as before)", async () => {
        expect((await post({ account_id: "nobody", lead_sheet_id: "nothing", campaign_id: "none" })).statusCode).toBe(200);
    });

    it("still refuses a workspace the caller cannot open", async () => {
        expect((await post({}, THEIRS)).statusCode).toBe(403);
    });
});
