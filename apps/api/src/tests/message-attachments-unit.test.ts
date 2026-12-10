/**
 * Attachments of outgoing messages, no database and no network: the reference model and its limits (lib), the save-time and send-time checks
 * (service, with the Files lookups, the deck and R2 stood in for), the campaign and template save rules, and the senders' calls.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
    getFile: vi.fn(),
    currentDeck: vi.fn(),
    r2Get: vi.fn(),
    notify: vi.fn(async () => ({ success: true })),
    suite: vi.fn(() => true),
    db: { queryOne: vi.fn(async () => null), query: vi.fn(async () => []), execute: vi.fn(async () => ({ affectedRows: 1 })) },
}));
vi.mock("@plutomis/db", () => m.db);
vi.mock("../services/files.service.js", () => ({ getFile: m.getFile }));
vi.mock("../services/funding-raise/deck.service.js", () => ({ currentDeck: m.currentDeck }));
vi.mock("../services/funding-raise/flag.js", () => ({ fundingSuiteEnabled: m.suite }));
vi.mock("../services/notify.service.js", () => ({ notify: m.notify }));
vi.mock("../lib/r2-sign.js", () => ({ r2GetObject: m.r2Get }));

import {
    ATTACHMENT_EXTENSIONS,
    AttachmentError,
    EMAIL_TOTAL_MAX_BYTES,
    LINKEDIN_TOTAL_MAX_BYTES,
    MAX_ATTACHMENTS,
    attachmentLimits,
    channelMaxBytes,
    hasAttachments,
    parseAttachmentRefs,
    totalSizeProblem,
} from "../lib/message-attachments.js";
import { loadAttachmentsForSend, normalizeStepAttachments, precheckAttachments, stepAttachments, validateAttachmentsForSave } from "../services/message-attachments.service.js";
import { normalizeCampaignAttachments } from "../services/campaign-attachments.js";
import { templateAttachmentsJson } from "../services/template-library.service.js";

const PDF_MIME = "application/pdf";
const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const PNG_MIME = "image/png";
const PDF = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF", "latin1");
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]);
const MB = 1024 * 1024;

const fileRow = (id: string, over: Record<string, unknown> = {}) => ({ id, workspace_id: "ws-1", name: "One pager.pdf", mime: PDF_MIME, size_bytes: PDF.length, storage_key: `ws/ws-1/${id}`, ...over });
/** getFile stand-in that honours the workspace: only a file of that workspace is found (the real one is `WHERE id = ? AND workspace_id = ?`). */
const store = (rows: any[]) => m.getFile.mockImplementation(async (ws: string, id: string) => rows.find((r) => r.id === id && r.workspace_id === ws) ?? null);
const objectOf = (bytes: Buffer, headers: Record<string, string> = {}) => new Response(new Uint8Array(bytes), { status: 200, headers });

beforeEach(() => {
    for (const f of [m.getFile, m.currentDeck, m.r2Get, m.notify, m.db.queryOne, m.db.query, m.db.execute]) f.mockReset();
    m.suite.mockReturnValue(true);
    m.notify.mockResolvedValue({ success: true } as any);
    m.db.execute.mockResolvedValue({ affectedRows: 1 } as any);
    m.db.queryOne.mockResolvedValue(null as any);
    m.db.query.mockResolvedValue([] as any);
});

describe("the reference model", () => {
    it("states the limits: 3 files, email 15 MB, LinkedIn 15 MB, and the allowed types", () => {
        expect(MAX_ATTACHMENTS).toBe(3);
        expect(EMAIL_TOTAL_MAX_BYTES).toBe(15 * MB);
        expect(LINKEDIN_TOTAL_MAX_BYTES).toBe(15 * MB);
        expect(channelMaxBytes("email")).toBe(15 * MB);
        expect(channelMaxBytes("linkedin")).toBe(15 * MB);
        expect([...ATTACHMENT_EXTENSIONS].sort()).toEqual(["docx", "jpeg", "jpg", "pdf", "png", "pptx", "xlsx"]);
        expect(attachmentLimits()).toMatchObject({ max_files: 3, email_total_mb: 15, linkedin_total_mb: 15 });
    });
    it("accepts files and the pitch deck, keeps only kind and id, and reads stored JSON", () => {
        const refs = parseAttachmentRefs([{ kind: "file", file_id: "abcdefgh-1234", name: "x.pdf", size_bytes: 99999999 }, { kind: "pitch_deck", file_id: "ignored" }]);
        expect(refs).toEqual([{ kind: "file", file_id: "abcdefgh-1234" }, { kind: "pitch_deck" }]);
        expect(parseAttachmentRefs(JSON.stringify(refs))).toEqual(refs);
        expect(parseAttachmentRefs(null)).toEqual([]);
        expect(parseAttachmentRefs("")).toEqual([]);
        expect(parseAttachmentRefs("not json")).toEqual([]);
    });
    it("refuses more than 3, a duplicate, a non-list, a file without an id, an odd kind", () => {
        const f = (n: number) => ({ kind: "file", file_id: `file-id-${n}000` });
        expect(() => parseAttachmentRefs([f(1), f(2), f(3), f(4)])).toThrow(/At most 3/);
        expect(() => parseAttachmentRefs([f(1), f(1)])).toThrow(/twice/);
        expect(() => parseAttachmentRefs([{ kind: "pitch_deck" }, { kind: "pitch_deck" }])).toThrow(/twice/);
        expect(() => parseAttachmentRefs({ kind: "file" })).toThrow(AttachmentError);
        expect(() => parseAttachmentRefs([{ kind: "file" }])).toThrow(/no valid file/);
        expect(() => parseAttachmentRefs([{ kind: "file", file_id: "../../etc/passwd" }])).toThrow(/no valid file/);
        expect(() => parseAttachmentRefs([{ kind: "url", url: "http://x" }])).toThrow(/not valid/);
        expect(() => parseAttachmentRefs(["x"])).toThrow(/not valid/);
    });
    it("applies the size rule per channel on the total", () => {
        expect(totalSizeProblem([10 * MB, 5 * MB], "email")).toBeNull();
        expect(totalSizeProblem([10 * MB, 5 * MB + 1], "email")).toMatch(/at most 15 MB/);
        expect(totalSizeProblem([20 * MB], "email")).toMatch(/An email can carry at most 15 MB/); // 20 MB of raw files can bounce on Gmail once encoded
        expect(totalSizeProblem([10 * MB, 5 * MB], "linkedin")).toBeNull();
        expect(totalSizeProblem([10 * MB, 5 * MB + 1], "linkedin")).toMatch(/at most 15 MB/);
    });
    it("hasAttachments is false for empty, null and junk", () => {
        expect(hasAttachments([])).toBe(false);
        expect(hasAttachments(null)).toBe(false);
        expect(hasAttachments("[]")).toBe(false);
        expect(hasAttachments("junk")).toBe(false);
        expect(hasAttachments([{ kind: "pitch_deck" }])).toBe(true);
    });
});

describe("save-time validation and tenant isolation", () => {
    it("stores the name, type and size read from Files, not what the browser sent", async () => {
        store([fileRow("file-aaaa1111")]);
        const out = await validateAttachmentsForSave("ws-1", [{ kind: "file", file_id: "file-aaaa1111", name: "FAKE.exe", size_bytes: 1, mime: "text/html" }], "email");
        expect(out).toEqual([{ kind: "file", file_id: "file-aaaa1111", name: "One pager.pdf", mime: PDF_MIME, size_bytes: PDF.length }]);
    });
    it("looks every file up inside the message's own workspace: a file of another workspace is the same as a missing one", async () => {
        store([fileRow("file-bbbb2222", { workspace_id: "ws-2" })]);
        await expect(validateAttachmentsForSave("ws-1", [{ kind: "file", file_id: "file-bbbb2222" }], "email")).rejects.toMatchObject({ code: "attachment_missing" });
        expect(m.getFile).toHaveBeenCalledWith("ws-1", "file-bbbb2222");
        await expect(validateAttachmentsForSave("ws-1", [{ kind: "file", file_id: "file-nothere99" }], "linkedin")).rejects.toMatchObject({ code: "attachment_missing" });
    });
    it("refuses a type outside PDF, PPTX, DOCX, XLSX, PNG and JPG even though the Files service stores it", async () => {
        store([fileRow("file-cccc3333", { name: "notes.txt", mime: "text/plain" }), fileRow("file-dddd4444", { name: "clip.gif", mime: "image/gif" }), fileRow("file-eeee5555", { name: "old.doc", mime: "application/msword" })]);
        for (const id of ["file-cccc3333", "file-dddd4444", "file-eeee5555"]) {
            await expect(validateAttachmentsForSave("ws-1", [{ kind: "file", file_id: id }], "email"), id).rejects.toMatchObject({ code: "attachment_type_refused" });
        }
    });
    it("refuses a row whose stored mime does not belong to its extension", async () => {
        store([fileRow("file-ffff6666", { name: "a.pdf", mime: "text/html" })]);
        await expect(validateAttachmentsForSave("ws-1", [{ kind: "file", file_id: "file-ffff6666" }], "email")).rejects.toMatchObject({ code: "attachment_type_refused" });
    });
    it("enforces the same 15 MB total on both channels: 16 MB is too large for an email and for a LinkedIn message, 14 MB fits both", async () => {
        store([fileRow("file-gggg7777", { size_bytes: 16 * MB }), fileRow("file-ok140000", { size_bytes: 14 * MB })]);
        for (const channel of ["email", "linkedin"] as const) {
            await expect(validateAttachmentsForSave("ws-1", [{ kind: "file", file_id: "file-gggg7777" }], channel)).rejects.toMatchObject({ code: "attachment_too_large" });
            await expect(validateAttachmentsForSave("ws-1", [{ kind: "file", file_id: "file-ok140000" }], channel)).resolves.toHaveLength(1);
        }
        store([fileRow("file-hhhh8888", { size_bytes: 8 * MB }), fileRow("file-iiii9999", { size_bytes: 8 * MB })]);
        await expect(validateAttachmentsForSave("ws-1", [{ kind: "file", file_id: "file-hhhh8888" }, { kind: "file", file_id: "file-iiii9999" }], "email")).rejects.toMatchObject({ code: "attachment_too_large" });
    });
    it("resolves the pitch deck to the workspace's current deck, and refuses it when there is none or the suite is off", async () => {
        m.currentDeck.mockResolvedValue({ row: {}, file: fileRow("file-deck00001", { name: "Deck.pptx", mime: PPTX_MIME, size_bytes: 5 * MB }) });
        const out = await validateAttachmentsForSave("ws-1", [{ kind: "pitch_deck" }], "email");
        expect(out).toEqual([{ kind: "pitch_deck", name: "Deck.pptx", mime: PPTX_MIME, size_bytes: 5 * MB }]);
        expect(m.currentDeck).toHaveBeenCalledWith("ws-1");
        m.currentDeck.mockResolvedValue(null);
        await expect(validateAttachmentsForSave("ws-1", [{ kind: "pitch_deck" }], "email")).rejects.toMatchObject({ code: "attachment_deck_missing" });
        m.currentDeck.mockResolvedValue({ row: {}, file: fileRow("file-deck00001", { name: "Deck.pptx", mime: PPTX_MIME }) });
        m.suite.mockReturnValue(false);
        await expect(validateAttachmentsForSave("ws-1", [{ kind: "pitch_deck" }], "email")).rejects.toMatchObject({ code: "attachment_deck_missing" });
    });
    it("a deck can be 20 MB (its own cap) but over 15 MB it cannot be attached to an email or a LinkedIn message; at 14 MB it can", async () => {
        m.currentDeck.mockResolvedValue({ row: {}, file: fileRow("file-deck00001", { name: "Deck.pdf", size_bytes: 19 * MB }) });
        await expect(validateAttachmentsForSave("ws-1", [{ kind: "pitch_deck" }], "email")).rejects.toMatchObject({ code: "attachment_too_large" });
        await expect(validateAttachmentsForSave("ws-1", [{ kind: "pitch_deck" }], "linkedin")).rejects.toMatchObject({ code: "attachment_too_large" });
        m.currentDeck.mockResolvedValue({ row: {}, file: fileRow("file-deck00001", { name: "Deck.pdf", size_bytes: 14 * MB }) });
        await expect(validateAttachmentsForSave("ws-1", [{ kind: "pitch_deck" }], "email")).resolves.toHaveLength(1);
    });
    it("no attachments needs no lookups", async () => {
        await expect(validateAttachmentsForSave("ws-1", [], "email")).resolves.toEqual([]);
        await expect(validateAttachmentsForSave("ws-1", undefined, "email")).resolves.toEqual([]);
        expect(m.getFile).not.toHaveBeenCalled();
    });
});

describe("send-time load", () => {
    const R2 = { accountId: "a", accessKeyId: "k", secretAccessKey: "s", bucketName: "b" } as any;

    it("reads the object by its storage key and returns checked bytes", async () => {
        store([fileRow("file-send00001")]);
        m.r2Get.mockResolvedValue(objectOf(PDF, { "content-length": String(PDF.length) }));
        const res = await loadAttachmentsForSend(R2, "ws-1", [{ kind: "file", file_id: "file-send00001" }], "email");
        expect(res).toMatchObject({ ok: true });
        if (res.ok) expect(res.files).toEqual([{ file_id: "file-send00001", name: "One pager.pdf", mime: PDF_MIME, bytes: PDF }]);
        expect(m.r2Get).toHaveBeenCalledWith(R2, "ws/ws-1/file-send00001");
    });
    it("a deleted file (no live row) fails the whole message and reads nothing", async () => {
        store([]);
        const res = await loadAttachmentsForSend(R2, "ws-1", [{ kind: "file", file_id: "file-gone00001", name: "Old.pdf" }], "email");
        expect(res).toMatchObject({ ok: false, code: "attachment_missing" });
        expect(m.r2Get).not.toHaveBeenCalled();
    });
    it("a file of another workspace is refused at send time too (a stale or forged reference)", async () => {
        store([fileRow("file-other0001", { workspace_id: "ws-2" })]);
        const res = await loadAttachmentsForSend(R2, "ws-1", [{ kind: "file", file_id: "file-other0001" }], "linkedin");
        expect(res).toMatchObject({ ok: false, code: "attachment_missing" });
        expect(m.r2Get).not.toHaveBeenCalled();
    });
    it("a file that grew past the limit since it was saved is too large, before its body is read", async () => {
        store([fileRow("file-big000001", { size_bytes: 16 * MB })]);
        const res = await loadAttachmentsForSend(R2, "ws-1", [{ kind: "file", file_id: "file-big000001" }], "linkedin");
        expect(res).toMatchObject({ ok: false, code: "attachment_too_large" });
        expect(m.r2Get).not.toHaveBeenCalled();
    });
    it("trusts neither the row nor the object's size: a declared length over the limit is refused without reading, bytes over the limit are refused after", async () => {
        store([fileRow("file-lie000001", { size_bytes: 100 })]);
        const big = new Response(new Uint8Array(1), { status: 200, headers: { "content-length": String(16 * MB) } });
        m.r2Get.mockResolvedValueOnce(big);
        expect(await loadAttachmentsForSend(R2, "ws-1", [{ kind: "file", file_id: "file-lie000001" }], "linkedin")).toMatchObject({ ok: false, code: "attachment_too_large" });
        m.r2Get.mockResolvedValueOnce(objectOf(Buffer.concat([PDF, Buffer.alloc(16 * MB)])));
        expect(await loadAttachmentsForSend(R2, "ws-1", [{ kind: "file", file_id: "file-lie000001" }], "linkedin")).toMatchObject({ ok: false, code: "attachment_too_large" });
    });
    it("checks the magic bytes again: a PDF row whose object is not a PDF is refused", async () => {
        store([fileRow("file-bad000001")]);
        m.r2Get.mockResolvedValue(objectOf(Buffer.from("<html><script>alert(1)</script></html>")));
        expect(await loadAttachmentsForSend(R2, "ws-1", [{ kind: "file", file_id: "file-bad000001" }], "email")).toMatchObject({ ok: false, code: "attachment_type_refused" });
    });
    it("an object missing from R2 is 'missing', any other storage error is 'could not be read', a throw is 'could not be read'", async () => {
        store([fileRow("file-r2000001")]);
        m.r2Get.mockResolvedValueOnce(new Response("nope", { status: 404 }));
        expect(await loadAttachmentsForSend(R2, "ws-1", [{ kind: "file", file_id: "file-r2000001" }], "email")).toMatchObject({ ok: false, code: "attachment_missing" });
        m.r2Get.mockResolvedValueOnce(new Response("boom", { status: 500 }));
        expect(await loadAttachmentsForSend(R2, "ws-1", [{ kind: "file", file_id: "file-r2000001" }], "email")).toMatchObject({ ok: false, code: "attachment_read_failed" });
        m.r2Get.mockRejectedValueOnce(new Error("socket hang up"));
        expect(await loadAttachmentsForSend(R2, "ws-1", [{ kind: "file", file_id: "file-r2000001" }], "email")).toMatchObject({ ok: false, code: "attachment_read_failed" });
    });
    it("without a storage config nothing is read and the answer is 'storage unavailable' (never sent without the file)", async () => {
        store([fileRow("file-nos000001")]);
        expect(await loadAttachmentsForSend(null, "ws-1", [{ kind: "file", file_id: "file-nos000001" }], "email")).toMatchObject({ ok: false, code: "attachment_storage_unavailable" });
    });
    it("all or nothing: one unusable file among three fails the message", async () => {
        store([fileRow("file-ok000001"), fileRow("file-png000001", { name: "logo.png", mime: PNG_MIME, size_bytes: PNG.length })]);
        m.r2Get.mockImplementation(async (_r2: any, key: string) => objectOf(key.endsWith("file-ok000001") ? PDF : PNG));
        const refs = [{ kind: "file", file_id: "file-ok000001" }, { kind: "file", file_id: "file-png000001" }, { kind: "file", file_id: "file-gone00002" }];
        expect(await loadAttachmentsForSend(R2, "ws-1", refs, "email")).toMatchObject({ ok: false, code: "attachment_missing" });
        const two = await loadAttachmentsForSend(R2, "ws-1", refs.slice(0, 2), "email");
        expect(two.ok && two.files.map((f) => f.name)).toEqual(["One pager.pdf", "logo.png"]);
    });
    it("no references: ok with no files, and no lookups", async () => {
        expect(await loadAttachmentsForSend(R2, "ws-1", [], "email")).toEqual({ ok: true, files: [] });
        expect(await loadAttachmentsForSend(R2, "ws-1", null, "email")).toEqual({ ok: true, files: [] });
        expect(m.getFile).not.toHaveBeenCalled();
    });
    it("the pitch deck resolves to whatever the CURRENT deck is at send time", async () => {
        const R2b = R2;
        m.currentDeck.mockResolvedValueOnce({ row: {}, file: fileRow("file-deck-old1", { name: "Deck v1.pdf" }) });
        m.currentDeck.mockResolvedValueOnce({ row: {}, file: fileRow("file-deck-new1", { name: "Deck v2.pdf" }) });
        m.r2Get.mockImplementation(async () => objectOf(PDF));
        const first = await loadAttachmentsForSend(R2b, "ws-1", [{ kind: "pitch_deck" }], "email");
        const second = await loadAttachmentsForSend(R2b, "ws-1", [{ kind: "pitch_deck" }], "email");
        expect(first.ok && first.files[0]!.name).toBe("Deck v1.pdf");
        expect(second.ok && second.files[0]!.name).toBe("Deck v2.pdf");
        expect(m.r2Get).toHaveBeenLastCalledWith(R2b, "ws/ws-1/file-deck-new1");
    });
    it("the cron pre-check reads rows only (no object is fetched)", async () => {
        store([fileRow("file-pre000001")]);
        expect(await precheckAttachments("ws-1", [{ kind: "file", file_id: "file-pre000001" }], "linkedin")).toMatchObject({ ok: true });
        store([]);
        expect(await precheckAttachments("ws-1", [{ kind: "file", file_id: "file-pre000001" }], "linkedin")).toMatchObject({ ok: false, code: "attachment_missing" });
        expect(m.r2Get).not.toHaveBeenCalled();
    });
});

describe("campaign steps", () => {
    it("reads the attachments of one stored step", () => {
        const steps = JSON.stringify([{ message: "a" }, { message: "b", file_attachments: [{ kind: "pitch_deck" }] }]);
        expect(stepAttachments(steps, 0)).toEqual([]);
        expect(stepAttachments(steps, 1)).toEqual([{ kind: "pitch_deck" }]);
        expect(stepAttachments(steps, 5)).toEqual([]);
        expect(stepAttachments("junk", 0)).toEqual([]);
    });
    it("save rewrites each step's list from Files and names the step that is wrong", async () => {
        store([fileRow("file-step00001")]);
        const out: any = await normalizeStepAttachments("ws-1", [{ message: "a" }, { message: "b", file_attachments: [{ kind: "file", file_id: "file-step00001", name: "spoof" }] }], "linkedin");
        expect(out[0]).toEqual({ message: "a" });
        expect(out[1].file_attachments).toEqual([{ kind: "file", file_id: "file-step00001", name: "One pager.pdf", mime: PDF_MIME, size_bytes: PDF.length }]);
        await expect(normalizeStepAttachments("ws-1", [{ message: "a", file_attachments: [{ kind: "file", file_id: "file-nothere99" }] }], "linkedin")).rejects.toThrow(/Follow-up 1:/);
    });
    it("an empty list is dropped from the step; steps without the field are left alone", async () => {
        const out: any = await normalizeStepAttachments("ws-1", [{ message: "a", file_attachments: [] }], "email");
        expect(out).toEqual([{ message: "a" }]);
    });
    it("the campaign save: foreign file refused with a 400 violation, own file accepted and rewritten, a file over the total refused on both lists", async () => {
        store([fileRow("file-camp00001", { size_bytes: 14 * MB }), fileRow("file-big00001", { size_bytes: 17 * MB }), fileRow("file-foreign01", { workspace_id: "ws-2" })]);
        const bad: any = { followUpMessages: [{ message: "x", file_attachments: [{ kind: "file", file_id: "file-foreign01" }] }] };
        await expect(normalizeCampaignAttachments("ws-1", bad)).rejects.toMatchObject({ status: 400, violations: [expect.objectContaining({ code: "attachment_missing", field: "followUpMessages" })] });
        const ok: any = { emailFollowUpMessages: [{ message: "x", file_attachments: [{ kind: "file", file_id: "file-camp00001" }] }] };
        await normalizeCampaignAttachments("ws-1", ok);
        expect(ok.emailFollowUpMessages[0].file_attachments[0]).toMatchObject({ name: "One pager.pdf" });
        const li: any = { follow_up_messages: JSON.stringify([{ message: "x", file_attachments: [{ kind: "file", file_id: "file-big00001" }] }]) };
        await expect(normalizeCampaignAttachments("ws-1", li)).rejects.toMatchObject({ violations: [expect.objectContaining({ code: "attachment_too_large" })] });
        const em: any = { emailFollowUpMessages: [{ message: "x", file_attachments: [{ kind: "file", file_id: "file-big00001" }] }] };
        await expect(normalizeCampaignAttachments("ws-1", em)).rejects.toThrow(/An email can carry at most 15 MB/);
    });
    it("a LinkedIn connection note cannot carry a file: refused, an empty list is fine", async () => {
        await expect(normalizeCampaignAttachments("ws-1", { connectionNoteAttachments: [{ kind: "pitch_deck" }] })).rejects.toMatchObject({ violations: [expect.objectContaining({ code: "attachment_connection_note" })] });
        await expect(normalizeCampaignAttachments("ws-1", { connection_note_attachments: JSON.stringify([{ kind: "file", file_id: "file-note00001" }]) })).rejects.toThrow(/connection note/);
        await expect(normalizeCampaignAttachments("ws-1", { connectionNoteAttachments: [], followUpMessages: [{ message: "hi" }] })).resolves.toBeUndefined();
        await expect(normalizeCampaignAttachments("ws-1", { connection_note_attachments: "[]" })).resolves.toBeUndefined();
    });
});

describe("templates", () => {
    it("an email template attaches to email, a follow-up template to LinkedIn, both with the 15 MB total", async () => {
        store([fileRow("file-tpl000001", { size_bytes: 14 * MB }), fileRow("file-tpl000002", { size_bytes: 17 * MB })]);
        expect(JSON.parse((await templateAttachmentsJson("ws-1", "email", [{ kind: "file", file_id: "file-tpl000001" }]))!)).toHaveLength(1);
        await expect(templateAttachmentsJson("ws-1", "email", [{ kind: "file", file_id: "file-tpl000002" }])).rejects.toMatchObject({ code: "attachment_too_large" });
        await expect(templateAttachmentsJson("ws-1", "follow_up", [{ kind: "file", file_id: "file-tpl000002" }])).rejects.toMatchObject({ code: "attachment_too_large" });
    });
    it("a connection note template and an InMail template cannot carry a file; no attachments stores nothing", async () => {
        await expect(templateAttachmentsJson("ws-1", "connection_request", [{ kind: "pitch_deck" }])).rejects.toMatchObject({ code: "attachment_connection_note" });
        await expect(templateAttachmentsJson("ws-1", "inmail", [{ kind: "pitch_deck" }])).rejects.toThrow(/InMail/);
        expect(await templateAttachmentsJson("ws-1", "connection_request", [])).toBeNull();
        expect(await templateAttachmentsJson("ws-1", "follow_up", undefined)).toBeNull();
    });
});
