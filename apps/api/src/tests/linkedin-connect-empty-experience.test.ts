/**
 * Connecting LinkedIn crashed with "Cannot read properties of undefined (reading 'position')" when the profile came back
 * with an empty work_experience list (new, student or sparse profiles). The account must still be created, without an occupation.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ unipileFetch: vi.fn(), query: vi.fn(), queryOne: vi.fn(), execute: vi.fn(), userCanAccessWorkspace: vi.fn() }));

vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, execute: mocks.execute, query: mocks.query }));
vi.mock("../lib/unipile.js", () => ({ unipileFetch: mocks.unipileFetch }));
vi.mock("../middleware/workspace-guard.js", () => ({ userCanAccessWorkspace: mocks.userCanAccessWorkspace }));
vi.mock("node:fs", async (orig) => {
    const real: any = await orig();
    return { ...real, promises: { ...real.promises, mkdir: vi.fn(), appendFile: vi.fn() } };
});

import { handleUnipileWebhook } from "../services/unipile-webhook.service.js";

const log: any = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const payload = { action: "create_from_callback", account_id: "uni-1", user_id: "u-1", workspace_id: "ws-1" };
const account = { name: "Ayush", connection_params: { im: { id: "prov-1", username: "Ayush Kumar", publicIdentifier: "ayush" } } };

function setProfile(profile: any) {
    mocks.unipileFetch.mockImplementation(async (url: string) => (url.includes("/users/") ? profile : account));
}
/** the INSERT's parameter list: occupation is index 13, current_company index 14 */
function inserted() {
    const call = mocks.execute.mock.calls.find((c) => String(c[0]).includes("INSERT INTO linkedin_accounts"));
    return call?.[1] as any[] | undefined;
}

describe("create_from_callback with work experience", () => {
    beforeEach(() => {
        for (const m of Object.values(mocks)) m.mockReset();
        mocks.query.mockResolvedValue([]); // no row of this account or identity yet
        mocks.queryOne.mockResolvedValue(null);
        mocks.execute.mockResolvedValue({});
        mocks.userCanAccessWorkspace.mockResolvedValue(true);
    });

    it("an empty work_experience list still connects the account, with no occupation", async () => {
        setProfile({ first_name: "Ayush", last_name: "K", work_experience: [] });
        await expect(handleUnipileWebhook(null, payload, log)).resolves.toBeTruthy();
        const row = inserted();
        expect(row).toBeTruthy();
        expect(row![13]).toBeNull();
        expect(row![14]).toBeNull();
    });

    it("a missing work_experience still connects", async () => {
        setProfile({ first_name: "Ayush" });
        await expect(handleUnipileWebhook(null, payload, log)).resolves.toBeTruthy();
        expect(inserted()![13]).toBeNull();
    });

    it("a profile with no job marked current falls back to the first job", async () => {
        setProfile({ work_experience: [{ position: "Founder", company: "Acme" }, { position: "Intern", company: "Old" }] });
        await handleUnipileWebhook(null, payload, log);
        expect(inserted()![13]).toBe("Founder");
        expect(inserted()![14]).toBe("Acme");
    });

    it("the current job wins over earlier entries", async () => {
        setProfile({ work_experience: [{ position: "Intern", company: "Old", current: false }, { position: "CEO", company: "New", current: true }] });
        await handleUnipileWebhook(null, payload, log);
        expect(inserted()![13]).toBe("CEO");
        expect(inserted()![14]).toBe("New");
    });
});

describe("create_from_callback when the account already has a row", () => {
    const placeholder = { id: "row-1", account_id: "uni-1", provider_id: "prov-1", workspace_id: "pending-workspace", user_id: "pending-user" };
    const updateCall = () => mocks.execute.mock.calls.find((c) => String(c[0]).includes("UPDATE linkedin_accounts SET\n"));

    beforeEach(() => {
        for (const m of Object.values(mocks)) m.mockReset();
        mocks.execute.mockResolvedValue({});
        // the signed-in user can open ws-1 only; "pending-workspace" is not a real workspace
        mocks.userCanAccessWorkspace.mockImplementation(async (_u: string, w: string) => w === "ws-1");
        setProfile({ first_name: "Ayush", work_experience: [{ position: "Founder", company: "Acme", current: true }] });
    });

    it("the placeholder row made by the CONNECTING notice is claimed by the user who connects", async () => {
        mocks.query.mockResolvedValue([placeholder]);
        mocks.queryOne.mockResolvedValue(null);
        await expect(handleUnipileWebhook(null, payload, log)).resolves.toBeTruthy();
        const u = updateCall();
        expect(u).toBeTruthy();
        expect(u![1]).toContain("ws-1");
        expect(u![1]).toContain("u-1");
    });

    it("an account that is live in another workspace is refused (connect never moves it) and not touched", async () => {
        mocks.query.mockResolvedValue([{ ...placeholder, workspace_id: "ws-other", user_id: "someone-else" }]);
        mocks.queryOne.mockResolvedValue(null);
        await expect(handleUnipileWebhook(null, payload, log)).rejects.toMatchObject({ code: "linkedin_in_other_workspace" });
        expect(updateCall()).toBeUndefined();
    });

    it("a user who cannot open the target workspace is still refused", async () => {
        mocks.query.mockResolvedValue([placeholder]);
        mocks.queryOne.mockResolvedValue(null);
        await expect(handleUnipileWebhook(null, { ...payload, workspace_id: "ws-nope" }, log)).rejects.toThrow("cannot use the requested workspace");
    });
});
