/**
 * Scheduled posts go out with their images. The bucket is private, so the publish job must read each image with a
 * signed GET (an unsigned GET of the S3 API host answers 400 and the images were silently dropped). A post whose image
 * cannot be read fails with a reason instead of going out without it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    query: vi.fn(),
    execute: vi.fn(async () => ({ affectedRows: 1 })),
    post: vi.fn(async () => ({ ok: true, id: "u1", social_id: "urn:li:activity:1" })),
}));
vi.mock("@plutomis/db", () => ({ query: mocks.query, execute: mocks.execute }));
vi.mock("../lib/unipile.js", () => ({ createLinkedInPost: mocks.post }));
vi.mock("../lib/cron-delay.js", () => ({ applyCronDelay: async () => {} }));

import { runCronPublishPostsJob } from "../queues/cron-publish-posts.job.js";
import { fetchR2File } from "../lib/r2-fetch.js";

const R2 = { accountId: "acct", accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret", bucketName: "bkt", publicUrl: "https://acct.r2.cloudflarestorage.com" };
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const duePost = (attachments: string | null) => ({
    id: "p1", workspace_id: "w1", linkedin_account_id: "la1", user_id: "u1", text: "Hello", external_link: null,
    scheduled_time: new Date(), status: "scheduled", attachments, unipile_account_id: "uni1", account_status: "active",
});

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
    fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
        const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
        // Like R2: an unsigned read of a private bucket is refused.
        if (!auth) return new Response("<Error><Code>InvalidArgument</Code></Error>", { status: 400 });
        if (String(_url).includes("missing")) return new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 });
        return new Response(new Uint8Array(PNG), { status: 200, headers: { "content-type": "image/png" } });
    });
    vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe("fetchR2File", () => {
    it("reads with a signed GET on the account host, bucket in the path", async () => {
        const f = await fetchR2File(R2, "post-attachments", "abc-meme.png");
        expect(f?.buffer.equals(PNG)).toBe(true);
        expect(f?.contentType).toBe("image/png");
        const [url, init] = fetchMock.mock.calls[0]!;
        expect(url).toBe("https://acct.r2.cloudflarestorage.com/bkt/post-attachments/abc-meme.png");
        expect((init.headers as Record<string, string>).Authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\//);
    });

    it("returns null when the object is not there", async () => {
        expect(await fetchR2File(R2, "post-attachments", "missing.png")).toBeNull();
    });
});

describe("publishing a scheduled post with images", () => {
    it("sends the image bytes to LinkedIn with the text", async () => {
        mocks.query.mockResolvedValueOnce([duePost('["a-meme.png"]')]);
        const out = await runCronPublishPostsJob(null, null, undefined, undefined, { fastify: { r2: R2 } });
        expect(out.published).toBe(1);
        const sent = mocks.post.mock.calls[0]![0] as any;
        expect(sent.text).toBe("Hello");
        expect(sent.attachments).toHaveLength(1);
        expect(sent.attachments[0].buffer.equals(PNG)).toBe(true);
        expect(sent.attachments[0].contentType).toBe("image/png");
    });

    it("does not publish without an image it was scheduled with: the post fails with a reason", async () => {
        mocks.query.mockResolvedValueOnce([duePost('["a-meme.png","missing.png"]')]);
        const out = await runCronPublishPostsJob(null, null, undefined, undefined, { fastify: { r2: R2 } });
        expect(mocks.post).not.toHaveBeenCalled();
        expect(out.failed).toBe(1);
        const failed = mocks.execute.mock.calls.find((c: any[]) => String(c[0]).includes("status = 'failed'"))!;
        expect(failed[1][0]).toMatch(/Could not load an image for this post, so it was not published/);
    });

    it("a post without images still goes out", async () => {
        mocks.query.mockResolvedValueOnce([duePost(null)]);
        const out = await runCronPublishPostsJob(null, null, undefined, undefined, { fastify: { r2: R2 } });
        expect(out.published).toBe(1);
        expect((mocks.post.mock.calls[0]![0] as any).attachments).toEqual([]);
    });
});
