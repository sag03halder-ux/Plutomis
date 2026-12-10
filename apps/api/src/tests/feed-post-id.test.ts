/**
 * The post id a feed comment is sent to (lib/feed-post-parser.ts postIdFromUrn / firstPostUrn).
 *
 * 2026-11-19: a post whose urn was compound ("(...urn:li:activity:A, ... urn:li:activity:B)") got the id "B)" (the text after the last ":"),
 * the Unipile lookup with that id failed, and the comment was sent to "7528971909057810432)": Unipile answered 422 and nothing was posted.
 * The id is now the FIRST post reference (the one the post link uses), digits only, and a failed lookup falls back to the typed reference.
 */
import { describe, expect, it } from "vitest";
import { firstPostUrn, parseVoyagerFeedElement, postIdFromUrn } from "../lib/feed-post-parser.js";

const A = "7528974316881928193";
const B = "7528971909057810432";
const COMPOUND = `urn:li:fsd_update:(urn:li:activity:${A},MAIN_FEED,EMPTY,DEFAULT,urn:li:activity:${B})`;

describe("postIdFromUrn", () => {
    it("takes the first post reference of a compound urn, never the tail with its bracket", () => {
        expect(postIdFromUrn(COMPOUND)).toBe(A);
        expect(postIdFromUrn(`urn:li:aggregate:(urn:li:ugcPost:${A},urn:li:activity:${B})`)).toBe(A);
    });
    it("reads plain urns and bare numbers as before", () => {
        expect(postIdFromUrn(`urn:li:activity:${A}`)).toBe(A);
        expect(postIdFromUrn(`urn:li:ugcPost:${B}`)).toBe(B);
        expect(postIdFromUrn(`urn:li:share:${A}`)).toBe(A);
        expect(postIdFromUrn(A)).toBe(A);
    });
    it("is digits only, whatever the input", () => {
        expect(postIdFromUrn(`urn:li:something:(x,${B})`)).toBe(B);
        expect(postIdFromUrn("urn:li:fsd_update:(no numbers here)")).toBe("");
        expect(postIdFromUrn(null)).toBe("");
        for (const urn of [COMPOUND, `urn:li:something:(x,${B})`, `urn:li:activity:${A}`]) expect(postIdFromUrn(urn)).toMatch(/^\d+$/);
    });
});

describe("firstPostUrn", () => {
    it("is the first typed post reference among the inputs, in order", () => {
        expect(firstPostUrn(COMPOUND)).toBe(`urn:li:activity:${A}`);
        expect(firstPostUrn("", undefined, `urn:li:ugcPost:${B}`, COMPOUND)).toBe(`urn:li:ugcPost:${B}`);
        expect(firstPostUrn("nothing", 42)).toBeNull();
    });
});

describe("parseVoyagerFeedElement with a compound urn", () => {
    it("gives the post id of the first reference and keeps the urn", () => {
        const post: any = parseVoyagerFeedElement({ update: { metadata: { backendUrn: COMPOUND }, socialDetail: {}, actor: { name: { text: "John Scheschuk, MBA" } }, commentary: { text: { text: "As we enter the Thanksgiving season" } } } });
        expect(post.post_id).toBe(A);
        expect(post.urn).toBe(COMPOUND);
        expect(firstPostUrn(post.ugc_post_urn, post.social_id, post.urn)).toBe(`urn:li:activity:${A}`);
    });
});

describe("the feed run sends the comment to a clean id", () => {
    it("falls back to the typed reference, never a bare number cut from a compound urn", async () => {
        const { readFileSync } = await import("node:fs");
        const { join, dirname } = await import("node:path");
        const { fileURLToPath } = await import("node:url");
        const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "services", "feed-auto-account.service.ts"), "utf8");
        expect(src).toMatch(/let socialId = firstPostUrn\(bestPost\.ugc_post_urn, bestPost\.social_id, bestPost\.urn\) \|\| numericPostId;/);
    });
});
