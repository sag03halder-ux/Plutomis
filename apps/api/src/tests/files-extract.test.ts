/**
 * Text extraction with real fixtures built in the test: a PDF with a text stream, a DOCX / PPTX / XLSX (ZIPs of XML
 * written with node:zlib), plain text, CSV and Markdown. Then the queue job against a fake database: chunks stored,
 * search row written, status moved, and a file deleted mid-flight is left out of the index.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import zlib from "node:zlib";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ execute: vi.fn(), queryOne: vi.fn(), query: vi.fn() }));
vi.mock("@plutomis/db", () => ({ execute: db.execute, queryOne: db.queryOne, query: db.query, getPool: vi.fn(() => ({})) }));

import { extractFileText, listZipEntries, readZipEntry } from "../services/files/extract.js";
import { runFileExtract } from "../services/files/extract-job.js";

// ---- fixtures ---------------------------------------------------------------------------------------------------
function crc32(buf: Buffer): number {
    let c = ~0;
    for (const b of buf) {
        c ^= b;
        for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return ~c >>> 0;
}
/** A ZIP with deflated entries. */
export function makeZip(entries: Record<string, string>, method: 0 | 8 = 8): Buffer {
    const locals: Buffer[] = [];
    const central: Buffer[] = [];
    let offset = 0;
    for (const [name, text] of Object.entries(entries)) {
        const raw = Buffer.from(text, "utf8");
        const data = method === 8 ? zlib.deflateRawSync(raw) : raw;
        const nameBuf = Buffer.from(name);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(method, 8);
        local.writeUInt32LE(crc32(raw), 14);
        local.writeUInt32LE(data.length, 18);
        local.writeUInt32LE(raw.length, 22);
        local.writeUInt16LE(nameBuf.length, 26);
        locals.push(local, nameBuf, data);
        const c = Buffer.alloc(46);
        c.writeUInt32LE(0x02014b50, 0);
        c.writeUInt16LE(20, 4);
        c.writeUInt16LE(20, 6);
        c.writeUInt16LE(method, 10);
        c.writeUInt32LE(crc32(raw), 16);
        c.writeUInt32LE(data.length, 20);
        c.writeUInt32LE(raw.length, 24);
        c.writeUInt16LE(nameBuf.length, 28);
        c.writeUInt32LE(offset, 42);
        central.push(c, nameBuf);
        offset += 30 + nameBuf.length + data.length;
    }
    const cd = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(Object.keys(entries).length, 8);
    end.writeUInt16LE(Object.keys(entries).length, 10);
    end.writeUInt32LE(cd.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, cd, end]);
}

const DOCX = makeZip({
    "[Content_Types].xml": "<Types/>",
    "word/document.xml": `<w:document><w:body><w:p><w:r><w:t>Quarterly pricing review</w:t></w:r></w:p><w:p><w:r><w:t>Tom &amp; Jerry</w:t></w:r><w:tab/><w:r><w:t>enterprise tier</w:t></w:r></w:p></w:body></w:document>`,
});

// ---- extraction ---------------------------------------------------------------------------------------------------
describe("extractFileText", () => {
    // A real PDF from the repository (the product knowledge base, 21 pages). Skipped if the file is not checked out.
    const PDF = join(__dirname, "../../../../../Plutomis_KnowledgeBase/knowledge_base.pdf");
    it.skipIf(!existsSync(PDF))("reads text from a real PDF", async () => {
        const r = await extractFileText({ name: "knowledge_base.pdf", mime: "application/pdf", bytes: readFileSync(PDF) });
        expect(r.status).toBe("done");
        if (r.status === "done") expect(r.text).toContain("Plutomis Knowledge Base");
    });
    it("reads TXT, CSV and Markdown as text, dropping a BOM and CRLF", async () => {
        const txt = await extractFileText({ name: "a.txt", mime: "text/plain", bytes: Buffer.from("﻿line one\r\nline two") });
        expect(txt).toEqual({ status: "done", text: "line one\nline two", truncated: false });
        const csv = await extractFileText({ name: "a.csv", mime: "text/csv", bytes: Buffer.from("name,company\nAda,Acme") });
        expect(csv.status === "done" && csv.text).toContain("Ada,Acme");
        const md = await extractFileText({ name: "a.md", mime: "text/markdown", bytes: Buffer.from("# Title\n\nbody") });
        expect(md.status === "done" && md.text).toContain("# Title");
    });
    it("reads DOCX paragraphs, tabs and entities", async () => {
        const r = await extractFileText({ name: "brief.docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", bytes: DOCX });
        expect(r.status === "done" && r.text).toBe("Quarterly pricing review\nTom & Jerry\tenterprise tier");
    });
    it("reads PPTX slides in order and XLSX shared strings", async () => {
        const pptx = makeZip({ "ppt/slides/slide2.xml": "<a:p><a:t>Second</a:t></a:p>", "ppt/slides/slide10.xml": "<a:p><a:t>Tenth</a:t></a:p>", "ppt/slides/slide1.xml": "<a:p><a:t>First</a:t></a:p>" });
        const p = await extractFileText({ name: "a.pptx", mime: "x", bytes: pptx });
        expect(p.status === "done" && p.text.replace(/\n+/g, "|")).toBe("Slide 1|First|Slide 2|Second|Slide 3|Tenth");
        const xlsx = makeZip({ "xl/sharedStrings.xml": "<sst><si><t>Company</t></si><si><r><t>Acme</t></r><r><t> Inc</t></r></si></sst>" });
        const x = await extractFileText({ name: "a.xlsx", mime: "x", bytes: xlsx });
        expect(x.status === "done" && x.text).toBe("Company\nAcme Inc");
    });
    it("images and old Office formats have no text (unsupported)", async () => {
        expect(await extractFileText({ name: "a.png", mime: "image/png", bytes: Buffer.alloc(10) })).toEqual({ status: "unsupported" });
        expect(await extractFileText({ name: "a.doc", mime: "application/msword", bytes: Buffer.alloc(10) })).toEqual({ status: "unsupported" });
    });
    it("caps very long text and says so", async () => {
        const r = await extractFileText({ name: "a.txt", mime: "text/plain", bytes: Buffer.from("x".repeat(1_200_000)) });
        expect(r.status === "done" && r.truncated).toBe(true);
        expect(r.status === "done" && r.text.length).toBe(1_000_000);
    });
    it("rejects a corrupt ZIP and a zip bomb entry instead of crashing", async () => {
        await expect(extractFileText({ name: "a.docx", mime: "x", bytes: Buffer.from("PK\u0003\u0004 not really") })).rejects.toThrow();
        const bomb = makeZip({ "word/document.xml": "a".repeat(10) });
        const [entry] = listZipEntries(bomb);
        expect(() => readZipEntry(bomb, { ...entry!, size: 26 * 1024 * 1024 })).toThrow(/too large/);
    });
});

// ---- the queue job ---------------------------------------------------------------------------------------------
describe("runFileExtract", () => {
    const FILE = { id: "f1", workspace_id: "ws-a", name: "notes.txt", mime: "text/plain", storage_key: "ws/ws-a/f1", source: "upload" };
    beforeEach(() => {
        db.execute.mockReset().mockResolvedValue({ affectedRows: 1 });
        db.queryOne.mockReset();
    });
    const sqls = () => db.execute.mock.calls.map((c) => String(c[0]));

    it("stores chunks, indexes the text and marks the file done", async () => {
        db.queryOne.mockResolvedValue(FILE);
        const text = "alpha ".repeat(400); // 2400 chars -> 3 chunks of 1000 with 200 overlap
        const out = await runFileExtract(null, { file_id: "f1", workspace_id: "ws-a" }, undefined, async () => Buffer.from(text));
        expect(out).toMatchObject({ status: "done", chunks: 3 });
        expect(sqls().some((s) => s.startsWith("INSERT INTO file_chunks"))).toBe(true);
        const idx = db.execute.mock.calls.find((c) => String(c[0]).startsWith("INSERT INTO search_index"))!;
        expect(idx[1][0]).toBe("ws-a");
        expect(idx[1][1]).toBe("file");
        expect(idx[1][2]).toBe("f1");
        expect(String(idx[1][5])).toContain("alpha alpha");
        const done = db.execute.mock.calls.filter((c) => String(c[0]).startsWith("UPDATE files SET extracted_text_status")).pop()!;
        expect(done[1][0]).toBe("done");
        expect(done[1][1]).toBe(text.trim().length);
    });
    it("every statement is scoped to the job's workspace", async () => {
        db.queryOne.mockResolvedValue(FILE);
        await runFileExtract(null, { file_id: "f1", workspace_id: "ws-a" }, undefined, async () => Buffer.from("hello world text"));
        for (const [sql, params] of db.execute.mock.calls) {
            if (/file_chunks|UPDATE files|search_index/.test(String(sql))) expect(params, String(sql)).toContain("ws-a");
        }
        expect(String(db.queryOne.mock.calls[0]![0])).toContain("workspace_id = ?");
    });
    it("a file with no text (scanned PDF) is unsupported, not done", async () => {
        db.queryOne.mockResolvedValue(FILE);
        const out = await runFileExtract(null, { file_id: "f1", workspace_id: "ws-a" }, undefined, async () => Buffer.from("   \n  "));
        expect(out.status).toBe("unsupported");
        expect(sqls().some((s) => s.startsWith("INSERT INTO search_index"))).toBe(false);
    });
    it("a download failure marks the file failed with the reason", async () => {
        db.queryOne.mockResolvedValue(FILE);
        const out = await runFileExtract(null, { file_id: "f1", workspace_id: "ws-a" }, { warn: vi.fn() }, async () => { throw new Error("File storage download failed (500)"); });
        expect(out.status).toBe("failed");
        const last = db.execute.mock.calls.filter((c) => String(c[0]).startsWith("UPDATE files SET extracted_text_status")).pop()!;
        expect(last[1][0]).toBe("failed");
        expect(last[1][2]).toContain("File storage download failed");
    });
    it("a file deleted while extracting is not indexed", async () => {
        db.queryOne.mockResolvedValueOnce(FILE).mockResolvedValueOnce(null);
        const out = await runFileExtract(null, { file_id: "f1", workspace_id: "ws-a" }, undefined, async () => Buffer.from("some text here"));
        expect(out.status).toBe("skipped");
        expect(sqls().some((s) => s.startsWith("INSERT INTO search_index"))).toBe(false);
    });
    it("an unknown file (or another workspace's) is skipped without touching anything", async () => {
        db.queryOne.mockResolvedValue(null);
        const out = await runFileExtract(null, { file_id: "f1", workspace_id: "ws-b" }, undefined, async () => Buffer.from("x"));
        expect(out.status).toBe("skipped");
        expect(db.execute).not.toHaveBeenCalled();
    });
});
