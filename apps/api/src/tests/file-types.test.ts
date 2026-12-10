import { describe, expect, it } from "vitest";
import { cleanFileName, detectFileType } from "../lib/file-types.js";

const pdf = Buffer.from("%PDF-1.4\n1 0 obj\n");
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20)]);
const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]);

describe("file type allow-list", () => {
    it("accepts the allowed types when the bytes match the extension", () => {
        expect(detectFileType("Deck.PDF", pdf)).toMatchObject({ ok: true, mime: "application/pdf", kind: "pdf" });
        expect(detectFileType("logo.png", png)).toMatchObject({ ok: true, mime: "image/png", kind: "image" });
        expect(detectFileType("brief.docx", zip)).toMatchObject({ ok: true, kind: "office" });
        expect(detectFileType("notes.md", Buffer.from("# hi"))).toMatchObject({ ok: true, mime: "text/markdown" });
        expect(detectFileType("leads.csv", Buffer.from("a,b\n1,2"))).toMatchObject({ ok: true, mime: "text/csv" });
    });
    it("refuses executables, archives, scripts, HTML and SVG by extension", () => {
        for (const n of ["a.exe", "a.zip", "a.sh", "a.html", "a.svg", "a.js", "a.php", "noext"]) {
            expect(detectFileType(n, Buffer.from("x")), n).toEqual({ ok: false, reason: "unsupported_type" });
        }
    });
    it("refuses a file whose bytes do not match its extension", () => {
        expect(detectFileType("a.pdf", zip)).toEqual({ ok: false, reason: "content_mismatch" });
        expect(detectFileType("a.png", pdf)).toEqual({ ok: false, reason: "content_mismatch" });
        expect(detectFileType("a.txt", Buffer.from([0x4d, 0x5a, 0x00, 0x01]))).toEqual({ ok: false, reason: "content_mismatch" });
    });
    it("refuses an empty file", () => {
        expect(detectFileType("a.pdf", Buffer.alloc(0))).toEqual({ ok: false, reason: "empty" });
    });
});

describe("cleanFileName", () => {
    it("drops paths, control characters and quotes", () => {
        expect(cleanFileName("../../etc/passwd")).toBe("passwd");
        expect(cleanFileName('C:\\x\\a"b.pdf')).toBe("ab.pdf");
        expect(cleanFileName("  .hidden.txt ")).toBe("hidden.txt");
        expect(cleanFileName("")).toBe("file");
    });
});
