/**
 * Post images as JSON (POST /api/v1/posts/images, for the MCP connector) and the ownership check on a post's attachments.
 * Real posts routes and workspace guard; fake database (storage_objects, linkedin_accounts, scheduled_posts) and fake R2.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import { MAX_POST_IMAGE_BYTES, decodePostImage, sniffImageType } from "../lib/post-images.js";

const WS_A = "aaaaaaaa-0000-4000-8000-00000000000a";
const WS_B = "bbbbbbbb-0000-4000-8000-00000000000b";
const ACCOUNT = "11111111-0000-4000-8000-000000000001";
const POST = "22222222-0000-4000-8000-000000000002";

const state = vi.hoisted(() => ({
    objects: [] as { bucket_id: string; file_id: string; workspace_id: string }[],
    posts: [] as any[],
    r2Status: 200,
}));

vi.mock("@plutomis/db", () => ({
    getPool: vi.fn(() => ({})),
    queryOne: vi.fn(async (sql: string, p: any[]) => {
        if (sql.includes("FROM storage_objects")) return state.objects.find((o) => o.bucket_id === p[0] && o.file_id === p[1]) ?? null;
        if (sql.includes("FROM linkedin_accounts")) return p[0] === ACCOUNT ? { id: ACCOUNT, user_id: "user-1", status: "active", workspace_id: WS_A } : null;
        if (sql.includes("FROM scheduled_posts")) return state.posts.find((x) => x.id === p[0]) ?? null;
        return null;
    }),
    query: vi.fn(async () => []),
    execute: vi.fn(async (sql: string, p: any[]) => {
        if (sql.startsWith("INSERT IGNORE INTO storage_objects")) {
            if (state.objects.some((o) => o.bucket_id === p[0] && o.file_id === p[1])) return { affectedRows: 0 };
            state.objects.push({ bucket_id: p[0], file_id: p[1], workspace_id: p[2] });
            return { affectedRows: 1 };
        }
        if (sql.startsWith("DELETE FROM storage_objects")) {
            state.objects = state.objects.filter((o) => !(o.bucket_id === p[0] && o.file_id === p[1] && o.workspace_id === p[2]));
        }
        if (sql.includes("INSERT INTO scheduled_posts")) state.posts.push({ id: p[0], workspace_id: p[1], attachments: p[8], status: p[6] });
        if (sql.startsWith("UPDATE scheduled_posts")) {
            const post = state.posts.find((x) => x.id === p[p.length - 1]);
            if (post && sql.includes("attachments = ?")) post.attachments = p[sql.slice(0, sql.indexOf("attachments = ?")).split("?").length - 1];
        }
        return { affectedRows: 1 };
    }),
}));
vi.mock("../lib/workspace-role.js", async (orig) => ({
    ...(await orig<any>()),
    resolveWorkspaceAccess: vi.fn(async (_u: string, ws: string) => (ws === WS_A || ws === WS_B ? { role: "member", source: "table" } : null)),
}));
vi.mock("../lib/posthog-capture.js", () => ({ capturePostScheduled: vi.fn(), capturePostPublished: vi.fn() }));
vi.mock("../services/react-to-post.service.js", () => ({ reactToPost: vi.fn() }));
vi.mock("../services/comment-on-post.service.js", () => ({ commentOnPost: vi.fn() }));
vi.mock("../services/get-post-engagers.service.js", () => ({ getPostEngagers: vi.fn(), extractSocialIdFromPostUrl: vi.fn() }));
vi.mock("../services/auto-import-post-engagers.service.js", () => ({ autoImportPostEngagers: vi.fn() }));

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 2)]);
const GIF = Buffer.concat([Buffer.from("GIF89a", "latin1"), Buffer.alloc(32, 3)]);
const WEBP = Buffer.concat([Buffer.from("RIFF", "latin1"), Buffer.alloc(4), Buffer.from("WEBP", "latin1"), Buffer.alloc(32, 4)]);

describe("decodePostImage", () => {
    it("recognises PNG, JPEG, GIF and WebP by their first bytes, and nothing else", () => {
        expect(sniffImageType(PNG)).toBe("image/png");
        expect(sniffImageType(JPEG)).toBe("image/jpeg");
        expect(sniffImageType(GIF)).toBe("image/gif");
        expect(sniffImageType(WEBP)).toBe("image/webp");
        expect(sniffImageType(Buffer.from("%PDF-1.7 hello world"))).toBeNull();
        expect(sniffImageType(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeNull();
    });
    it("decodes base64 and data URLs, and names the object with a random prefix and the real extension", () => {
        const a = decodePostImage({ data_base64: PNG.toString("base64"), content_type: "image/png", filename: "My photo!.jpeg" });
        expect(a.buffer.equals(PNG)).toBe(true);
        expect(a.fileId).toMatch(/^[0-9a-f-]{36}-My_photo_\.png$/);
        const b = decodePostImage({ data_base64: `data:image/jpeg;base64,${JPEG.toString("base64")}`, content_type: "image/jpeg" });
        expect(b.contentType).toBe("image/jpeg");
        expect(b.fileId).toMatch(/-image\.jpg$/);
        expect(decodePostImage({ data_base64: PNG.toString("base64"), content_type: "image/png" }).fileId).not.toBe(a.fileId);
    });
    it("refuses a type that does not match the bytes, junk, and anything too large", () => {
        expect(() => decodePostImage({ data_base64: PNG.toString("base64"), content_type: "image/jpeg" })).toThrow(/not image\/jpeg/);
        expect(() => decodePostImage({ data_base64: `data:image/gif;base64,${PNG.toString("base64")}`, content_type: "image/png" })).toThrow(/does not match/);
        expect(() => decodePostImage({ data_base64: Buffer.from("%PDF-1.7 not an image at all").toString("base64"), content_type: "image/png" })).toThrow(/Only PNG/);
        expect(() => decodePostImage({ data_base64: "not base64 at all !!!!", content_type: "image/png" })).toThrow(/not valid base64/);
        const big = Buffer.concat([PNG, Buffer.alloc(MAX_POST_IMAGE_BYTES)]);
        expect(() => decodePostImage({ data_base64: big.toString("base64"), content_type: "image/png" })).toThrow(/at most 8 MB/);
    });
});

describe("POST /api/v1/posts/images and post attachments", () => {
    let app: any;
    const puts: { url: string; type: string; bytes: number }[] = [];
    const realFetch = globalThis.fetch;

    beforeAll(async () => {
        globalThis.fetch = vi.fn(async (url: any, init: any) => {
            if (String(url).includes("r2.cloudflarestorage.com")) {
                puts.push({ url: String(url), type: init?.headers?.["Content-Type"], bytes: init?.body?.length ?? 0 });
                return new Response(state.r2Status === 200 ? null : "nope", { status: state.r2Status });
            }
            return realFetch(url, init);
        }) as any;
        app = Fastify();
        app.decorateRequest("auth", null);
        app.decorateRequest("workspace", null);
        app.decorate("r2", { accountId: "acct", accessKeyId: "AK", secretAccessKey: "SK", bucketName: "bkt", publicUrl: "https://pub.example.com" });
        app.decorate("authenticate", async (request: any) => { request.auth = { userId: "user-1" }; });
        await app.register((await import("../routes/posts/index.js")).default);
        await app.ready();
    });
    afterAll(async () => { globalThis.fetch = realFetch; if (app) await app.close(); });
    beforeEach(() => {
        state.objects = [];
        state.posts = [];
        state.r2Status = 200;
        puts.length = 0;
    });

    const upload = (body: unknown, ws = WS_A) => app.inject({ method: "POST", url: "/api/v1/posts/images", headers: { "x-workspace-id": ws }, payload: body as any });
    const schedule = (ids: string[] | undefined, ws = WS_A) =>
        app.inject({ method: "POST", url: "/api/v1/posts/schedule", headers: { "x-workspace-id": ws }, payload: { linkedin_account_id: ACCOUNT, text: "Hello", status: "draft", ...(ids ? { attachment_file_ids: ids } : {}) } });

    it("stores a PNG in post-attachments under the workspace, with its real content type", async () => {
        const res = await upload({ data_base64: PNG.toString("base64"), content_type: "image/png", filename: "chart.png" });
        expect(res.statusCode).toBe(201);
        const data = res.json().data;
        expect(data).toMatchObject({ content_type: "image/png", size_bytes: PNG.length });
        expect(data.file_id).toMatch(/-chart\.png$/);
        expect(state.objects).toEqual([{ bucket_id: "post-attachments", file_id: data.file_id, workspace_id: WS_A }]);
        expect(puts).toHaveLength(1);
        expect(puts[0].url).toBe(`https://acct.r2.cloudflarestorage.com/bkt/post-attachments/${data.file_id}`);
        expect(puts[0].type).toBe("image/png");
    });
    it("refuses a body that is not a supported image, and stores nothing", async () => {
        for (const body of [
            {},
            { data_base64: PNG.toString("base64"), content_type: "image/svg+xml" },
            { data_base64: PNG.toString("base64"), content_type: "image/jpeg" },
            { data_base64: Buffer.from("%PDF-1.7 not an image at all").toString("base64"), content_type: "image/png" },
            { data_base64: PNG.toString("base64"), content_type: "image/png", extra: 1 },
        ]) {
            const res = await upload(body);
            expect(res.statusCode, JSON.stringify(body).slice(0, 60)).toBe(400);
        }
        expect(state.objects).toEqual([]);
        expect(puts).toHaveLength(0);
    });
    it("releases the claim when R2 refuses the upload", async () => {
        state.r2Status = 500;
        const res = await upload({ data_base64: PNG.toString("base64"), content_type: "image/png" });
        expect(res.statusCode).toBe(503);
        expect(state.objects).toEqual([]);
    });
    it("a post accepts images uploaded to its workspace and refuses another workspace's", async () => {
        const mine = (await upload({ data_base64: PNG.toString("base64"), content_type: "image/png" })).json().data.file_id;
        const theirs = (await upload({ data_base64: JPEG.toString("base64"), content_type: "image/jpeg" }, WS_B)).json().data.file_id;
        expect((await schedule([mine])).statusCode).toBe(201);
        const refused = await schedule([mine, theirs]);
        expect(refused.statusCode).toBe(400);
        expect(refused.json().error).toMatch(/not uploaded to this workspace/);
        expect((await schedule(["made-up-key.png"])).statusCode).toBe(400);
        expect((await schedule(Array.from({ length: 10 }, () => mine))).json().error).toMatch(/at most 9 images/);
        expect((await schedule(undefined)).statusCode).toBe(201);
    });
    it("an update keeps the images already on the post and checks only new ones", async () => {
        state.posts.push({ id: POST, workspace_id: WS_A, attachments: JSON.stringify(["old-unregistered.jpg"]), status: "draft" });
        const theirs = (await upload({ data_base64: PNG.toString("base64"), content_type: "image/png" }, WS_B)).json().data.file_id;
        const update = (ids: string[]) => app.inject({ method: "POST", url: "/api/v1/posts/update", headers: { "x-workspace-id": WS_A }, payload: { post_id: POST, attachment_file_ids: ids } });
        expect((await update(["old-unregistered.jpg"])).statusCode).toBe(200);
        expect((await update(["old-unregistered.jpg", theirs])).statusCode).toBe(400);
        expect(JSON.parse(state.posts[0].attachments)).toEqual(["old-unregistered.jpg"]);
    });
});
