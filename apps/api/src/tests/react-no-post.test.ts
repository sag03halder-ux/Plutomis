/**
 * A lead with no LinkedIn post of their own: the reaction step is DONE (post_reacted = 1), so the endorsement can follow and the lead stops
 * blocking the campaign. It used to stay "not reacted", stayed the most overdue lead, and was tried again on every tick.
 * A failed post lookup still throws, so a temporary error is retried and the lead is not marked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    execute: vi.fn(async (..._a: any[]) => ({ affectedRows: 1 })),
    queryOne: vi.fn(async (..._a: any[]) => ({ id: "lead-1", status: "accepted" })),
    unipileFetch: vi.fn(),
}));
vi.mock("@plutomis/db", () => ({ execute: mocks.execute, queryOne: mocks.queryOne, query: vi.fn(async () => []) }));
vi.mock("../lib/unipile.js", () => ({ unipileFetch: (...a: any[]) => mocks.unipileFetch(...a), getUnipileConfig: () => ({ apiKey: "k", apiUrl: "http://unipile.test" }) }));
vi.mock("../services/lib/unipile-account-resolver.js", () => ({ resolveUnipileAccountId: async () => ({ unipileAccountId: "uni-1", row: { id: "acc-1" } }) }));

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const input = { lead_id: "lead-1", profile_id: "ACoPerson", account_id: "acc-1" };
const reactedUpdates = () => mocks.execute.mock.calls.filter((c: any[]) => /SET post_reacted/.test(String(c[0])));

describe("reactToPost with no post to react to", () => {
    beforeEach(() => {
        mocks.execute.mockClear();
        mocks.unipileFetch.mockReset();
    });

    it("marks the reaction step done when the person has no post of their own", async () => {
        const { reactToPost } = await import("../services/react-to-post.service.js");
        // only a repost and someone else's post: nothing of their own
        mocks.unipileFetch.mockResolvedValueOnce({ items: [{ author: { id: "ACoPerson" }, is_repost: true, id: "p1" }, { author: { id: "ACoOther" }, id: "p2" }] });
        const out: any = await reactToPost(null, input, log);
        expect(out).toMatchObject({ success: true, action_taken: false, lead_id: "lead-1" });
        expect(reactedUpdates()).toHaveLength(1);
        expect(reactedUpdates()[0][1][0]).toBe(true);
        expect(reactedUpdates()[0][1][2]).toBe("lead-1");
        // no reaction was attempted
        expect(mocks.unipileFetch).toHaveBeenCalledTimes(1);
    });

    it("does not mark the lead when the post lookup fails (a temporary error is retried)", async () => {
        const { reactToPost } = await import("../services/react-to-post.service.js");
        mocks.unipileFetch.mockRejectedValueOnce(Object.assign(new Error("Unipile 503"), { statusCode: 503 }));
        await expect(reactToPost(null, input, log)).rejects.toThrow("Unipile 503");
        expect(reactedUpdates()).toHaveLength(0);
    });

    it("reacts and marks the lead when they have a post", async () => {
        const { reactToPost } = await import("../services/react-to-post.service.js");
        mocks.unipileFetch
            .mockResolvedValueOnce({ items: [{ author: { id: "ACoPerson" }, social_id: "urn:li:activity:1", text: "hello" }] })
            .mockResolvedValueOnce({ object: "ReactionAdded" });
        const out: any = await reactToPost(null, input, log);
        expect(out).toMatchObject({ success: true, action_taken: true });
        expect(reactedUpdates()[0][1][0]).toBe(true);
    });
});
