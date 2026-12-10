/**
 * Raise pitch deck, pure parts (no database, no storage): the strict file check (extension AND content type AND bytes), the tokens, and the link shape.
 */
import { describe, expect, it } from "vitest";
import { DECK_TYPES, MAX_EXPIRY_DAYS, TOKEN_RE, checkDeckFile, deckLimits, DECK_MAX_MB, linkOf, linkPath, newToken, publicMeta } from "../services/funding-raise/deck.service.js";

const PDF = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\ntrailer\n%%EOF", "latin1");
const PPTX = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("....[Content_Types].xml....ppt/presentation.xml....", "latin1")]);
const DOCX = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("....[Content_Types].xml....word/document.xml....", "latin1")]);
const pdfMime = DECK_TYPES.pdf.mime;
const pptxMime = DECK_TYPES.pptx.mime;

describe("checkDeckFile", () => {
    it("accepts a pdf and a pptx whose name, content type and bytes agree", () => {
        expect(checkDeckFile("Deck.pdf", pdfMime, PDF)).toEqual({ ok: true, kind: "pdf", mime: pdfMime });
        expect(checkDeckFile("Series A.PPTX", pptxMime, PPTX)).toEqual({ ok: true, kind: "pptx", mime: pptxMime });
    });
    it("takes application/octet-stream or no content type when the extension and the bytes agree (some browsers send that for pptx)", () => {
        expect(checkDeckFile("d.pptx", "application/octet-stream", PPTX).ok).toBe(true);
        expect(checkDeckFile("d.pdf", "", PDF).ok).toBe(true);
        expect(checkDeckFile("d.pdf", null, PDF).ok).toBe(true);
        expect(checkDeckFile("d.pdf", `${pdfMime}; charset=binary`, PDF).ok).toBe(true);
    });
    it("refuses an empty file", () => {
        expect(checkDeckFile("d.pdf", pdfMime, Buffer.alloc(0))).toMatchObject({ ok: false, code: "empty" });
    });
    it("refuses every other extension, including ones the Files page accepts", () => {
        for (const name of ["d.docx", "d.ppt", "d.key", "d.png", "d.html", "d.svg", "d.exe", "d.zip", "d", "d.pdf.exe", "pdf"]) {
            expect(checkDeckFile(name, pdfMime, PDF), name).toMatchObject({ ok: false, code: "unsupported_type" });
        }
    });
    it("refuses a content type that is not the type of the extension", () => {
        expect(checkDeckFile("d.pdf", "text/html", PDF)).toMatchObject({ ok: false, code: "content_type_mismatch" });
        expect(checkDeckFile("d.pdf", pptxMime, PDF)).toMatchObject({ ok: false, code: "content_type_mismatch" });
        expect(checkDeckFile("d.pptx", "application/zip", PPTX)).toMatchObject({ ok: false, code: "content_type_mismatch" });
    });
    it("refuses bytes that are not the type: a renamed script, html, a docx renamed pptx, a pdf renamed pptx", () => {
        expect(checkDeckFile("d.pdf", pdfMime, Buffer.from("<html><script>alert(1)</script></html>"))).toMatchObject({ ok: false, code: "content_mismatch" });
        expect(checkDeckFile("d.pdf", pdfMime, Buffer.from("MZ\x90\x00 not a pdf", "latin1"))).toMatchObject({ ok: false, code: "content_mismatch" });
        expect(checkDeckFile("d.pptx", pptxMime, DOCX)).toMatchObject({ ok: false, code: "content_mismatch" });
        expect(checkDeckFile("d.pptx", pptxMime, PDF)).toMatchObject({ ok: false, code: "content_mismatch" });
        expect(checkDeckFile("d.pdf", pdfMime, PPTX)).toMatchObject({ ok: false, code: "content_mismatch" });
    });
    it("needs the PDF signature at the very start, not somewhere in the first kilobyte", () => {
        expect(checkDeckFile("d.pdf", pdfMime, Buffer.concat([Buffer.from("junk\n"), PDF]))).toMatchObject({ ok: false, code: "content_mismatch" });
    });
    it("a name with a path or control characters is judged by its real extension only", () => {
        expect(checkDeckFile("..\\..\\evil.pdf", pdfMime, PDF).ok).toBe(true);
        expect(checkDeckFile("a/b/c.exe", pdfMime, PDF)).toMatchObject({ ok: false, code: "unsupported_type" });
    });
});

describe("tokens and links", () => {
    it("a token is 43 url-safe characters (256 bits) and never repeats", () => {
        const seen = new Set<string>();
        for (let i = 0; i < 500; i++) {
            const t = newToken();
            expect(t).toMatch(TOKEN_RE);
            expect(t).toHaveLength(43);
            seen.add(t);
        }
        expect(seen.size).toBe(500);
    });
    it("TOKEN_RE refuses anything that is not a token", () => {
        for (const bad of ["", "abc", "a".repeat(42), "a".repeat(44), `${"a".repeat(42)}/`, `${"a".repeat(42)}.`, `${"a".repeat(42)}%`, `${"a".repeat(42)} `, "../".repeat(15)]) expect(TOKEN_RE.test(bad), bad).toBe(false);
    });
    it("a link is revoked before it is expired before it is active, and carries its page path", () => {
        const t = newToken();
        const base = { id: "l1", token: t, label: "Fund", target_id: null, created_at: new Date("2026-11-01T00:00:00Z"), expires_at: null, revoked_at: null, view_count: "3", last_viewed_at: null, is_expired: 0 };
        expect(linkOf(base)).toMatchObject({ status: "active", path: `/deck/${t}`, view_count: 3, expires_at: null, created_at: "2026-11-01T00:00:00.000Z" });
        expect(linkOf({ ...base, is_expired: 1 }).status).toBe("expired");
        expect(linkOf({ ...base, is_expired: 1, revoked_at: new Date() }).status).toBe("revoked");
        expect(linkOf({ ...base, revoked_at: new Date() }).status).toBe("revoked");
        expect(linkPath(t)).toBe(`/deck/${t}`);
    });
    it("the public meta names the file and what the viewer can do, and nothing else", () => {
        const file: any = { name: "Deck.pdf", size_bytes: "1234", mime: pdfMime, storage_key: "ws/a/b", workspace_id: "a" };
        expect(publicMeta({ link_id: "x", workspace_id: "a", file })).toEqual({ name: "Deck.pdf", kind: "pdf", size_bytes: 1234, previewable: true });
        expect(publicMeta({ link_id: "x", workspace_id: "a", file: { ...file, name: "Deck.pptx", mime: pptxMime } })).toEqual({ name: "Deck.pptx", kind: "pptx", size_bytes: 1234, previewable: false });
    });
    it("limits come from the Files limit", () => {
        expect(deckLimits()).toEqual({ max_upload_mb: 20, kinds: ["pdf", "pptx"] });
        expect(DECK_MAX_MB).toBe(20);
        expect(MAX_EXPIRY_DAYS).toBe(365);
    });
});
