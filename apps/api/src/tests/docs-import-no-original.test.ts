/**
 * Importing a doc never keeps the original file (PDF, DOCX, page bytes): no Files row, no R2 object. The doc_imports row still
 * records the source (type, name, link, size, warnings) with file_id null, and the response keeps its file_id key (null).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sopPdf } from "./helpers/import-fixtures.js";

const { executed, createFile } = vi.hoisted(() => ({ executed: [] as { sql: string; params: any[] }[], createFile: vi.fn() }));
vi.mock("@plutomis/db", async (orig) => ({ ...(await orig<any>()), execute: vi.fn(async (sql: string, params: any[]) => { executed.push({ sql, params }); return { affectedRows: 1 }; }) }));
vi.mock("../services/docs.service.js", async (orig) => ({ ...(await orig<any>()), createDoc: vi.fn(async (_ws: string, _a: any, input: any) => ({ id: "doc-1", title: input.title })) }));
vi.mock("../services/docs-brain/chunks.service.js", () => ({ refreshDocChunks: vi.fn(async () => undefined) }));
vi.mock("../services/files.service.js", async (orig) => ({ ...(await orig<any>()), createFile }));

import { commitImport } from "../services/docs-brain/import/import.service.js";

const actor = { userId: "u1", role: "member" };
const ctx: any = { r2: { bucket: "b" }, log: { warn: vi.fn() } };

beforeEach(() => { executed.length = 0; createFile.mockReset(); });

describe("commitImport does not keep the original", () => {
    it("an uploaded PDF: no file is created, the import row has a null file_id and the source details, and the response says file_id null with no 'not kept' warning", async () => {
        const out = await commitImport("ws1", actor, { type: "file", name: "Sales Playbook.pdf", bytes: sopPdf() }, { title: "Sales Playbook" }, ctx);
        expect(createFile).not.toHaveBeenCalled();
        expect(out.file_id).toBeNull();
        expect(out.warnings.join(" ")).not.toMatch(/original file/i);
        const row = executed.find((e) => /INSERT INTO doc_imports/.test(e.sql))!;
        expect(row).toBeTruthy();
        // (id, workspace_id, doc_id, source_type, file_name, source_url, size_bytes, file_id, warnings_json, ai_cleanup, imported_by)
        expect(row.params.slice(1, 8)).toEqual(["ws1", "doc-1", "pdf", "Sales Playbook.pdf", null, expect.any(Number), null]);
        expect(row.params[6]).toBeGreaterThan(500);
    });

    it("pasted text behaves the same", async () => {
        const out = await commitImport("ws1", actor, { type: "paste", text: "Greet the lead.\n\nAsk one question." }, {}, ctx);
        expect(createFile).not.toHaveBeenCalled();
        expect(out.file_id).toBeNull();
        expect(executed.find((e) => /INSERT INTO doc_imports/.test(e.sql))!.params[7]).toBeNull();
    });

    it("a PDF fetched from a link: the link is recorded without a query string, no file is created", async () => {
        const { Readable } = await import("node:stream");
        const resolver = async () => [{ address: "93.184.216.34", family: 4 as const }];
        const transport = async () => ({ status: 200, headers: { "content-type": "application/pdf" }, body: Readable.from([sopPdf()]) });
        const out = await commitImport("ws1", actor, { type: "url", url: "https://acme.test/files/playbook.pdf?token=x" }, {}, ctx, { fetch: { resolver, transport } });
        expect(createFile).not.toHaveBeenCalled();
        expect(out.file_id).toBeNull();
        const row = executed.find((e) => /INSERT INTO doc_imports/.test(e.sql))!;
        expect(row.params.slice(3, 8)).toEqual(["url", "playbook.pdf", "https://acme.test/files/playbook.pdf", expect.any(Number), null]);
    });
});
