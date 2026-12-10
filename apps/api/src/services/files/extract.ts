/**
 * Text extraction for the Files service. Pure: bytes in, text out, no database and no storage.
 *
 *   PDF                  pdf-parse (the same extractor the SOP indexer uses)
 *   TXT, MD, CSV         decoded as UTF-8
 *   DOCX, PPTX, XLSX     the file is a ZIP of XML parts; a small reader on node:zlib pulls the text out (no dependency
 *                        was installed for this, and none is added)
 *   images, old Office   no text: status 'unsupported' (OCR is out of scope)
 *
 * Extracted text is untrusted content. Whoever hands it to a model must say so (see the search_workspace tool).
 */
import zlib from "node:zlib";
import { extractTextFromPDF } from "../sop/rag.js";

export const MAX_TEXT_CHARS = 1_000_000;
const MAX_ENTRY_BYTES = 25 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 5000;

export type ExtractResult = { status: "done"; text: string; truncated: boolean } | { status: "unsupported" };

// ---------------------------------------------------------------------------
// A minimal ZIP reader (central directory, stored and deflated entries)
// ---------------------------------------------------------------------------

type ZipEntry = { name: string; method: number; compressedSize: number; size: number; offset: number };

export function listZipEntries(zip: Buffer): ZipEntry[] {
    const min = Math.max(0, zip.length - 22 - 0xffff);
    let eocd = -1;
    for (let i = zip.length - 22; i >= min; i--) {
        if (zip.readUInt32LE(i) === 0x06054b50) {
            eocd = i;
            break;
        }
    }
    if (eocd < 0) throw new Error("Not a ZIP file");
    const count = zip.readUInt16LE(eocd + 10);
    let p = zip.readUInt32LE(eocd + 16);
    if (count > MAX_ZIP_ENTRIES) throw new Error("ZIP has too many entries");
    const entries: ZipEntry[] = [];
    for (let i = 0; i < count; i++) {
        if (p + 46 > zip.length || zip.readUInt32LE(p) !== 0x02014b50) throw new Error("Corrupt ZIP directory");
        const method = zip.readUInt16LE(p + 10);
        const compressedSize = zip.readUInt32LE(p + 20);
        const size = zip.readUInt32LE(p + 24);
        const nameLen = zip.readUInt16LE(p + 28);
        const extraLen = zip.readUInt16LE(p + 30);
        const commentLen = zip.readUInt16LE(p + 32);
        const offset = zip.readUInt32LE(p + 42);
        const name = zip.subarray(p + 46, p + 46 + nameLen).toString("utf8");
        entries.push({ name, method, compressedSize, size, offset });
        p += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
}

export function readZipEntry(zip: Buffer, entry: ZipEntry): Buffer {
    if (entry.size > MAX_ENTRY_BYTES) throw new Error("ZIP entry is too large");
    const o = entry.offset;
    if (o + 30 > zip.length || zip.readUInt32LE(o) !== 0x04034b50) throw new Error("Corrupt ZIP entry");
    const start = o + 30 + zip.readUInt16LE(o + 26) + zip.readUInt16LE(o + 28);
    const data = zip.subarray(start, start + entry.compressedSize);
    if (entry.method === 0) return Buffer.from(data);
    if (entry.method === 8) return zlib.inflateRawSync(data, { maxOutputLength: MAX_ENTRY_BYTES });
    throw new Error(`Unsupported ZIP compression ${entry.method}`);
}

// ---------------------------------------------------------------------------
// XML to text
// ---------------------------------------------------------------------------

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
export function decodeXmlEntities(s: string): string {
    return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-z]+);/g, (m, g: string) => {
        if (g[0] === "#") {
            const code = g[1] === "x" ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10);
            return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
        }
        return ENTITIES[g] ?? m;
    });
}

const stripTags = (s: string) => decodeXmlEntities(s.replace(/<[^>]*>/g, ""));

function wordXmlToText(xml: string): string {
    return stripTags(xml.replace(/<w:tab\s*\/>/g, "\t").replace(/<w:(br|cr)\b[^>]*\/>/g, "\n").replace(/<\/w:p>/g, "\n"));
}

function slideXmlToText(xml: string): string {
    return stripTags(xml.replace(/<\/a:p>/g, "\n"));
}

function sharedStringsToText(xml: string): string {
    const out: string[] = [];
    for (const m of xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) out.push(stripTags(m[1]!.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "")));
    return out.join("\n");
}

function extractOffice(bytes: Buffer, ext: string): string {
    const entries = listZipEntries(bytes);
    const read = (name: string) => {
        const e = entries.find((x) => x.name === name);
        return e ? readZipEntry(bytes, e).toString("utf8") : "";
    };
    if (ext === "docx") return wordXmlToText(read("word/document.xml"));
    if (ext === "pptx") {
        const slides = entries
            .filter((e) => /^ppt\/slides\/slide\d+\.xml$/.test(e.name))
            .sort((a, b) => Number(/(\d+)\.xml$/.exec(a.name)![1]) - Number(/(\d+)\.xml$/.exec(b.name)![1]));
        return slides.map((e, i) => `Slide ${i + 1}\n${slideXmlToText(readZipEntry(bytes, e).toString("utf8"))}`).join("\n");
    }
    if (ext === "xlsx") return sharedStringsToText(read("xl/sharedStrings.xml"));
    return "";
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export function normalizeText(raw: string): string {
    return raw
        .replace(/^﻿/, "")
        .replace(/\r\n?/g, "\n")
        .replace(/\u0000/g, "")
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

export async function extractFileText(input: { name: string; mime: string; bytes: Buffer }): Promise<ExtractResult> {
    const { mime, bytes } = input;
    const ext = /\.([A-Za-z0-9]+)$/.exec(input.name)?.[1]?.toLowerCase() ?? "";
    let raw: string;
    if (mime === "application/pdf") raw = await extractTextFromPDF(bytes);
    else if (mime.startsWith("text/")) raw = bytes.toString("utf8");
    else if (ext === "docx" || ext === "pptx" || ext === "xlsx") raw = extractOffice(bytes, ext);
    else return { status: "unsupported" };
    const text = normalizeText(raw);
    if (text.length > MAX_TEXT_CHARS) return { status: "done", text: text.slice(0, MAX_TEXT_CHARS), truncated: true };
    return { status: "done", text, truncated: false };
}
