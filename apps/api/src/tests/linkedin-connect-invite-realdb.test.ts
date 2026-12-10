/**
 * Connect links (migration 199) against a REAL MariaDB: make, look up, start, connect, refuse, expire, revoke, list.
 * Skipped unless LINKEDIN_INVITE_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with the schema and migrations (199 included).
 * Mocked: the seat rules and workspace access (their own tests cover them), and Unipile's hosted page (a fake that records the request).
 * Never point this at a real database.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const URL_ = process.env.LINKEDIN_INVITE_TEST_DATABASE_URL;
const gate = vi.hoisted(() => ({ seat: { ok: true } as any, access: true }));

vi.mock("../services/seat-assignments.service.js", () => ({
    checkConnectAllowed: vi.fn(async () => gate.seat),
    resolveWorkspaceOrgId: vi.fn(async () => "org-1"),
}));
vi.mock("../middleware/workspace-guard.js", () => ({ userCanAccessWorkspace: vi.fn(async () => gate.access), verifyWorkspaceAccess: vi.fn() }));
vi.mock("../lib/unipile.js", () => ({ getUnipileConfig: () => ({ apiKey: "k", apiUrl: "https://unipile.test" }), applyUnipileAuthDomain: (u: string) => u, unipileFetch: vi.fn() }));

describe.skipIf(!URL_)("connect links on a real database", () => {
    let S: typeof import("../services/linkedin-connect-invites.service.js");
    let db: typeof import("@plutomis/db");
    const WS = `ws-inv-${randomUUID().slice(0, 8)}`;
    const OWNER = `u-inv-${randomUUID().slice(0, 8)}`;
    const hosted: Record<string, unknown>[] = [];
    const fakeHosted = async (p: Record<string, unknown>) => { hosted.push(p); return "https://unipile.test/hosted/abc"; };
    const tokenOf = (url: string) => url.split("/connect-linkedin/")[1]!;

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        process.env.APP_URL = "https://app.example.test";
        db = await import("@plutomis/db");
        S = await import("../services/linkedin-connect-invites.service.js");
        await db.execute(`INSERT INTO workspaces (id, name, owner_user_id) VALUES (?, 'Acme Outreach', ?)`, [WS, OWNER]);
        await db.execute(`INSERT INTO \`user\` (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, 'Sam Rivera', ?, 1, NOW(), NOW())`, [OWNER, `${OWNER}@example.test`]);
    }, 60_000);
    afterAll(async () => {
        if (!db) return;
        await db.execute(`DELETE FROM linkedin_connect_invites WHERE workspace_id = ?`, [WS]);
        await db.execute(`DELETE FROM linkedin_accounts WHERE workspace_id = ?`, [WS]);
        await db.execute(`DELETE FROM workspaces WHERE id = ?`, [WS]);
        await db.execute(`DELETE FROM \`user\` WHERE id = ?`, [OWNER]);
        await db.closePool?.();
    });
    beforeEach(() => { gate.seat = { ok: true }; gate.access = true; hosted.length = 0; });

    it("make, look up, start, connect: the account lands in the workspace the link was made from, and the link is then used", async () => {
        const inv = await S.createInvite({ userId: OWNER, workspaceId: WS, label: "Priya (client)", expiresInHours: 72 });
        expect(inv.url).toMatch(/^https:\/\/app\.example\.test\/connect-linkedin\/[A-Za-z0-9_-]{32}$/);
        const token = tokenOf(inv.url);
        // only the hash is stored
        const row = await db.queryOne(`SELECT token_hash, status, workspace_id, created_by FROM linkedin_connect_invites WHERE id = ?`, [inv.id]);
        expect(row).toMatchObject({ token_hash: S.hashToken(token), status: "pending", workspace_id: WS, created_by: OWNER });
        expect(JSON.stringify(row)).not.toContain(token);

        expect(await S.publicLookup(token)).toMatchObject({ status: "pending", workspace_name: "Acme Outreach", invited_by: "Sam", label: "Priya (client)", account_name: null });

        const started = await S.startFromInvite(token, { hostedLink: fakeHosted });
        expect(started.url).toBe("https://unipile.test/hosted/abc");
        expect(hosted[0]).toMatchObject({
            type: "create", providers: ["LINKEDIN"],
            name: `${OWNER}|${WS}|invite:${inv.id}`,
            success_redirect_url: `https://app.example.test/connect-linkedin/${token}?step=done`,
            failure_redirect_url: `https://app.example.test/connect-linkedin/${token}?step=failed`,
        });
        expect(String(hosted[0]!.notify_url)).toContain("/api/v1/linkedin-accounts/callback");
        expect((await S.publicLookup(token)).status).toBe("opened");

        // the webhook connected the account (createLinkedInAccountFromUnipile wrote the row) and marks the link
        await db.execute(`INSERT INTO linkedin_accounts (id, account_id, workspace_id, provider_id, user_id, account_name, status, created_at, updated_at) VALUES (?, 'uni-acc-1', ?, 'prov-1', ?, 'Priya Nair', 'OK', NOW(3), NOW(3))`, [randomUUID(), WS, OWNER]);
        await S.markInviteConnected(String(hosted[0]!.name), "uni-acc-1");
        expect(await S.publicLookup(token)).toMatchObject({ status: "connected", account_name: "Priya Nair" });

        await expect(S.startFromInvite(token, { hostedLink: fakeHosted })).rejects.toMatchObject({ status: 410, code: "used" });
        expect(hosted).toHaveLength(1);
    });

    it("the seat rules are checked when the link is made and again when the person presses Connect", async () => {
        gate.seat = { ok: false, status: 409, code: "seat_limit_reached", message: "All seats are in use." };
        await expect(S.createInvite({ userId: OWNER, workspaceId: WS })).rejects.toMatchObject({ status: 409, code: "seat_limit_reached", message: "All seats are in use." });
        gate.seat = { ok: true };
        const inv = await S.createInvite({ userId: OWNER, workspaceId: WS });
        gate.seat = { ok: false, status: 409, code: "seat_limit_reached", message: "All seats are in use." };
        // the person who got the link learns nothing about the plan: a neutral refusal
        await expect(S.startFromInvite(tokenOf(inv.url), { hostedLink: fakeHosted })).rejects.toMatchObject({ status: 409, code: "unavailable" });
        expect(hosted).toHaveLength(0);
    });

    it("a member who left the workspace: their links stop working", async () => {
        const inv = await S.createInvite({ userId: OWNER, workspaceId: WS });
        gate.access = false;
        await expect(S.startFromInvite(tokenOf(inv.url), { hostedLink: fakeHosted })).rejects.toMatchObject({ status: 409, code: "unavailable" });
    });

    it("expired and revoked links refuse to start; revoke works once", async () => {
        const a = await S.createInvite({ userId: OWNER, workspaceId: WS, expiresInHours: 24 });
        await db.execute(`UPDATE linkedin_connect_invites SET expires_at = DATE_SUB(NOW(3), INTERVAL 1 MINUTE) WHERE id = ?`, [a.id]);
        expect((await S.publicLookup(tokenOf(a.url))).status).toBe("expired");
        await expect(S.startFromInvite(tokenOf(a.url), { hostedLink: fakeHosted })).rejects.toMatchObject({ status: 410, code: "expired" });

        const b = await S.createInvite({ userId: OWNER, workspaceId: WS });
        await S.revokeInvite({ workspaceId: WS, inviteId: b.id, userId: OWNER });
        await expect(S.startFromInvite(tokenOf(b.url), { hostedLink: fakeHosted })).rejects.toMatchObject({ status: 410, code: "revoked" });
        await expect(S.revokeInvite({ workspaceId: WS, inviteId: b.id, userId: OWNER })).rejects.toMatchObject({ code: "not_revocable" });
        // a link of another workspace is not found from this one
        await expect(S.revokeInvite({ workspaceId: "ws-other", inviteId: b.id, userId: OWNER })).rejects.toMatchObject({ status: 404 });
    });

    it("a refused connection marks the link refused with the reason the member sees", async () => {
        const inv = await S.createInvite({ userId: OWNER, workspaceId: WS, label: "Refused one" });
        await S.startFromInvite(tokenOf(inv.url), { hostedLink: fakeHosted });
        await S.markInviteRefused(String(hosted[0]!.name), "linkedin_identity_claimed");
        expect((await S.publicLookup(tokenOf(inv.url))).status).toBe("refused");
        const listed = (await S.listInvites(WS)).find((r) => r.id === inv.id)!;
        expect(listed).toMatchObject({ status: "refused", created_by_name: "Sam Rivera" });
        expect(listed.refusal_message).toMatch(/different Plutomis account/);
    });

    it("Unipile gave the account a new id during the connect: the link still shows the account's name (through the alias)", async () => {
        const inv = await S.createInvite({ userId: OWNER, workspaceId: WS, label: "Id changed" });
        await S.startFromInvite(tokenOf(inv.url), { hostedLink: fakeHosted });
        const rowId = randomUUID();
        await db.execute(`INSERT INTO linkedin_accounts (id, account_id, workspace_id, provider_id, user_id, account_name, status, created_at, updated_at) VALUES (?, 'uni-current', ?, 'prov-2', ?, 'Dev Shah', 'OK', NOW(3), NOW(3))`, [rowId, WS, OWNER]);
        await db.execute(`INSERT INTO linkedin_account_aliases (unipile_account_id, account_row_id, workspace_id) VALUES ('uni-old', ?, ?)`, [rowId, WS]);
        await S.markInviteConnected(String(hosted[0]!.name), "uni-old");
        expect(await S.publicLookup(tokenOf(inv.url))).toMatchObject({ status: "connected", account_name: "Dev Shah" });
        expect((await S.listInvites(WS)).find((r) => r.id === inv.id)).toMatchObject({ status: "connected", account_name: "Dev Shah" });
        await db.execute(`DELETE FROM linkedin_account_aliases WHERE unipile_account_id = 'uni-old'`);
    });

    it("unknown, malformed and guessed tokens are the same 404", async () => {
        for (const t of ["x", "Z".repeat(32), "../" + "a".repeat(29)]) {
            await expect(S.publicLookup(t)).rejects.toMatchObject({ status: 404, code: "not_found" });
            await expect(S.startFromInvite(t, { hostedLink: fakeHosted })).rejects.toMatchObject({ status: 404 });
        }
    });

    it("the list shows the workspace's links, newest first, with the connected account's name", async () => {
        const list = await S.listInvites(WS);
        expect(list.length).toBeGreaterThanOrEqual(5);
        expect(list.some((r) => r.status === "connected" && r.account_name === "Priya Nair")).toBe(true);
        expect(list.every((r) => !("url" in r) && !("token_hash" in r))).toBe(true);
        expect(await S.listInvites("ws-nobody")).toEqual([]);
    });
});
