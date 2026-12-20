/**
 * Pluto had no way to learn the id of the person's LinkedIn account (get_setup showed names only) and the lead sheet and campaign tools
 * only took the app's internal id, so it asked the person for an id, and then refused the LinkedIn account id they pasted.
 * A reference can now be the app's id, the LinkedIn account id or the name.
 */
import { describe, expect, it } from "vitest";
import { ownedAccounts } from "../services/agent/suite/tools-copilot-shared.js";

const rows = [
  { id: "bcd9eb54-82eb", account_id: "acct_test_0001", account_name: "Robin Lee", is_premium: 1, status: "active", daily_import_limit: 50, leads_imported_today: 0 },
  { id: "row-2", account_id: "L2", account_name: "Dana Lee", is_premium: 0, status: "active", daily_import_limit: null, leads_imported_today: null },
  { id: "row-3", account_id: "L3", account_name: "Dana Lee", is_premium: 0, status: "active", daily_import_limit: null, leads_imported_today: null },
  { id: "row-4", account_id: "L4", account_name: "Old Account", is_premium: 0, status: "disconnected", daily_import_limit: null, leads_imported_today: null },
];
const ctx: any = { workspaceId: "ws1", userId: "u1", db: { query: async (sql: string, p: any[]) => (sql.includes("FROM linkedin_accounts") && p[0] === "ws1" && p[1] === "u1" ? rows : []) } };

describe("ownedAccounts references", () => {
  it("accepts the app's id", async () => {
    expect((await ownedAccounts(ctx, ["bcd9eb54-82eb"]))[0]).toMatchObject({ id: "bcd9eb54-82eb", account_name: "Robin Lee", is_premium: true });
  });
  it("accepts the LinkedIn account id the person copies from the app and returns the app's id", async () => {
    expect((await ownedAccounts(ctx, ["acct_test_0001"]))[0].id).toBe("bcd9eb54-82eb");
  });
  it("accepts the name, whatever the case", async () => {
    expect((await ownedAccounts(ctx, ["ROBIN LEE"]))[0].id).toBe("bcd9eb54-82eb");
    expect((await ownedAccounts(ctx, ["  robin lee "]))[0].id).toBe("bcd9eb54-82eb");
  });
  it("refuses a name that belongs to two accounts instead of guessing", async () => {
    await expect(ownedAccounts(ctx, ["Dana Lee"])).rejects.toMatchObject({ message: expect.stringMatching(/Several/) });
  });
  it("does not find an unknown reference or a disconnected account", async () => {
    await expect(ownedAccounts(ctx, ["nobody"])).rejects.toBeTruthy();
    await expect(ownedAccounts(ctx, ["L4"])).rejects.toBeTruthy();
  });
  it("lists each account once when the same one is named twice", async () => {
    const out = await ownedAccounts(ctx, ["Robin Lee", "acct_test_0001", "bcd9eb54-82eb"]);
    expect(out.map((a) => a.id)).toEqual(["bcd9eb54-82eb"]);
  });
});
