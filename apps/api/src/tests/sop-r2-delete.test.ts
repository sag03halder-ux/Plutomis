/** The real R2 delete used by the SOP flows: an object that is already gone (404) counts as removed, a refusal does not. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { deleteR2Object } from "../services/sop/r2-storage.js";

const r2 = { accountId: "acct", accessKeyId: "AK", secretAccessKey: "SK", bucketName: "bkt" } as any;
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

describe("deleteR2Object", () => {
    it.each([[204, true], [200, true], [404, true], [403, false], [500, false]])("status %i gives %s", async (status, expected) => {
        globalThis.fetch = vi.fn(async () => new Response(null, { status })) as any;
        await expect(deleteR2Object(r2, "sop", "doc-1")).resolves.toBe(expected);
    });
});
