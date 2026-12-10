/**
 * SOP import converters: bytes or text in, markdown plus warnings out. No database, no storage, no network.
 *
 *   PDF       pdf-parse with a layout aware page renderer; headings from font size, bullets, numbered lists, tab separated
 *             columns as tables, repeated page headers and footers dropped. A scan (almost no text) is refused.
 *   DOCX      mammoth to HTML (images replaced by nothing), then the shared HTML to markdown converter
 *   HTML      the same converter, with a readability pass for web pages
 *   MD, TXT   decoded as UTF-8
 *   paste     treated as markdown or plain text
 *
 * The output is markdown; the Docs module turns it into TipTap JSON with markdownToDoc, so what is kept is what the editor
 * supports: headings, lists, tables, links, bold, italic, code, quotes. Everything extracted is untrusted text: control and
 * bidirectional override characters are removed, size is capped, and nothing here follows an instruction found in it.
 */
import { listZipEntries } from "../../files/extract.js";
import { htmlToMarkdown } from "./html-to-md.js";

export const MAX_MARKDOWN_CHARS = 150_000;
/** Import takes files up to 20 MB (and never more than the Files upload cap). */
export const IMPORT_MAX_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_PDF_PAGES = 200;
export const MAX_DOCX_UNZIPPED_BYTES = 60 * 1024 * 1024;
export const MAX_DOCX_ENTRIES = 3000;
export const SCAN_MESSAGE = "This looks like a scan. Text recognition is not available yet.";
/** Under this many characters per page on average a PDF is treated as a scan. */
export const SCAN_CHARS_PER_PAGE = 40;

export class ImportError extends Error {
    status: number;
    code: string;
    constructor(status: number, code: string, message: string) {
        super(message);
        this.name = "ImportError";
        this.status = status;
        this.code = code;
    }
}

export type SourceKind = "pdf" | "docx" | "markdown" | "text" | "paste" | "html";
export type Converted = {
    markdown: string;
    warnings: string[];
    title: string | null;
    stats: { chars: number; pages: number | null; tables: number; images_skipped: number; truncated: boolean };
};

// ---------------------------------------------------------------------------
// Text hygiene
// ---------------------------------------------------------------------------

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
/** zero width, bidi embedding/override/isolate, BOM, word joiner, interlinear marks */
const INVISIBLE = /[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\ufff9-\ufffb]/g;

/** Strips control and invisible characters, normalizes newlines and unicode. Returns the text and how many odd characters went. */
export function sanitizeImportedText(raw: string): { text: string; removed: number } {
    let s = String(raw ?? "").replace(/\r\n?/g, "\n").replace(/[\u2028\u2029]/g, "\n");
    let removed = 0;
    s = s.replace(CONTROL, () => { removed++; return ""; }).replace(INVISIBLE, () => { removed++; return ""; });
    // lone surrogates make later JSON and SQL fail
    s = s.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, () => { removed++; return ""; });
    return { text: s.normalize("NFC"), removed };
}

function capMarkdown(md: string, warnings: string[]): { md: string; truncated: boolean } {
    if (md.length <= MAX_MARKDOWN_CHARS) return { md, truncated: false };
    const cut = md.slice(0, MAX_MARKDOWN_CHARS);
    const at = cut.lastIndexOf("\n\n");
    warnings.push(`The document is long, so only the first ${Math.round(MAX_MARKDOWN_CHARS / 1000)},000 characters were kept.`);
    return { md: (at > MAX_MARKDOWN_CHARS * 0.8 ? cut.slice(0, at) : cut).trimEnd(), truncated: true };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** First heading, or first short line, as a title suggestion. */
export function suggestTitle(markdown: string, fileName?: string | null): string {
    const h = /^#{1,2}\s+(.+)$/m.exec(markdown);
    if (h) return h[1]!.replace(/[*_`[\]\\]/g, "").trim().slice(0, 120);
    const first = markdown.split("\n").map((l) => l.trim()).find((l) => l && !/^[-|>`#]/.test(l));
    if (first && first.length <= 90) return first.replace(/[*_`\\]/g, "").slice(0, 120);
    const base = String(fileName ?? "").replace(/\.[A-Za-z0-9]{1,5}$/, "").replace(/[_-]+/g, " ").trim();
    return (base || "Imported document").slice(0, 120);
}

/**
 * An imported file often starts with a level 1 heading that is the same text as the doc title, which the app already shows above the body.
 * Removes that first heading (and the blank lines after it) when it equals the title, ignoring case, spacing and inline markup. Anything else stays.
 */
export function stripLeadingTitleHeading(markdown: string, title: string): string {
    const m = /^\s*#[ \t]+(.+?)[ \t#]*(?:\r?\n|$)/.exec(markdown);
    if (!m) return markdown;
    const plain = (s: string) => s.replace(/[*_`[\]\\]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
    if (!plain(m[1]!) || plain(m[1]!) !== plain(title)) return markdown;
    return markdown.slice(m[0].length).replace(/^\s*\n/, "").trimStart();
}

// ---------------------------------------------------------------------------
// Plain text and markdown
// ---------------------------------------------------------------------------

const BULLET = /^\s*[•●▪◦‣∙·–—*+-]\s+/;
const IMAGE_MD = /!\[[^\]]*\]\([^)]*\)/g;

/** Tab separated runs of lines (a table copied from a spreadsheet or a PDF) become a markdown table. */
export function tabRunsToTables(lines: string[]): { lines: string[]; tables: number } {
    const out: string[] = [];
    let tables = 0;
    let i = 0;
    while (i < lines.length) {
        const cells = (l: string) => l.split("\t").map((c) => c.trim());
        if (lines[i]!.includes("\t") && cells(lines[i]!).filter(Boolean).length >= 2) {
            const run: string[][] = [];
            while (i < lines.length && lines[i]!.includes("\t") && cells(lines[i]!).filter(Boolean).length >= 2) run.push(cells(lines[i++]!));
            if (run.length >= 2) {
                tables++;
                const width = Math.min(Math.max(...run.map((r) => r.length)), 30);
                const row = (r: string[]) => `| ${Array.from({ length: width }, (_, k) => (r[k] ?? "").replace(/\|/g, "\\|") || " ").join(" | ")} |`;
                out.push("", row(run[0]!), `| ${Array(width).fill("---").join(" | ")} |`, ...run.slice(1).map(row), "");
                continue;
            }
            out.push(run[0]!.filter(Boolean).join("  "));
            continue;
        }
        out.push(lines[i++]!);
    }
    return { lines: out, tables };
}

export function convertTextual(raw: string, kind: "markdown" | "text" | "paste"): Converted {
    const warnings: string[] = [];
    const { text, removed } = sanitizeImportedText(raw);
    if (removed > 0) warnings.push("Hidden control characters were removed from the text.");
    let md = text;
    let images = 0;
    md = md.replace(IMAGE_MD, () => { images++; return ""; });
    let lines = md.split("\n");
    // plain text bullets in the unicode forms Word and PDFs use become markdown bullets
    lines = lines.map((l) => (/^\s*[•●▪◦‣∙·]\s+/.test(l) ? l.replace(/^\s*[•●▪◦‣∙·]\s+/, "- ") : l));
    const t = tabRunsToTables(lines);
    md = t.lines.join("\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    if (images > 0) warnings.push(`${plural(images, "image was", "images were")} skipped.`);
    const capped = capMarkdown(md, warnings);
    return { markdown: capped.md, warnings, title: null, stats: { chars: capped.md.length, pages: null, tables: (capped.md.match(/^\|\s*---/gm) ?? []).length, images_skipped: images, truncated: capped.truncated } };
}

// ---------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------

export type PdfLine = { y: number; x: number; size: number; text: string };
export type PdfPage = { height: number; lines: PdfLine[] };

const PAGE_OPEN = "\u0002";
const PAGE_CLOSE = "\u0003";

/** The page renderer handed to pdf-parse: one JSON blob per page with lines (position, size, text with tabs between columns). */
async function renderPage(pageData: any): Promise<string> {
    const content = await pageData.getTextContent({ normalizeWhitespace: true, disableCombineTextItems: false });
    const items = (content.items as any[])
        .filter((it) => typeof it.str === "string" && it.str.trim() !== "")
        .map((it) => ({ str: String(it.str), x: Number(it.transform[4]), y: Number(it.transform[5]), size: Math.hypot(Number(it.transform[0]), Number(it.transform[1])) || Number(it.transform[3]) || 10, w: Number(it.width) || 0 }));
    items.sort((a, b) => b.y - a.y || a.x - b.x);
    const rows: (typeof items)[] = [];
    for (const it of items) {
        const row = rows[rows.length - 1];
        if (row && Math.abs(row[0]!.y - it.y) <= Math.max(2, it.size * 0.3)) row.push(it);
        else rows.push([it]);
    }
    const lines: PdfLine[] = rows.map((row) => {
        row.sort((a, b) => a.x - b.x);
        let text = "";
        let prevEnd: number | null = null;
        for (const it of row) {
            if (prevEnd !== null) {
                const gap = it.x - prevEnd;
                if (gap > Math.max(8, it.size * 0.8)) text += "\t";
                else if (gap > it.size * 0.12 && !text.endsWith(" ") && !it.str.startsWith(" ")) text += " ";
            }
            text += it.str;
            prevEnd = it.x + it.w;
        }
        return { y: row[0]!.y, x: row[0]!.x, size: Math.max(...row.map((r) => r.size)), text: text.replace(/[ ]{2,}/g, " ").trimEnd() };
    });
    const height = Number(pageData.view?.[3] ?? 792) - Number(pageData.view?.[1] ?? 0);
    return `${PAGE_OPEN}${JSON.stringify({ height, lines })}${PAGE_CLOSE}`;
}

const PAGE_NUMBER = /^\s*(page\s+)?\d{1,4}(\s*(of|\/)\s*\d{1,4})?\s*$/i;
const norm = (t: string) => t.replace(/\d+/g, "#").replace(/\s+/g, " ").trim().toLowerCase();

/** Drops lines that repeat in the top or bottom margin of most pages (running headers and footers) and bare page numbers there. */
export function dropRunningLines(pages: PdfPage[]): { pages: PdfPage[]; dropped: number } {
    const margin = (p: PdfPage, l: PdfLine) => l.y > p.height * 0.9 || l.y < p.height * 0.1;
    const counts = new Map<string, number>();
    for (const p of pages) {
        const seen = new Set<string>();
        for (const l of p.lines) if (margin(p, l)) seen.add(norm(l.text));
        for (const k of seen) counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    let dropped = 0;
    const need = Math.max(2, Math.ceil(pages.length * 0.5));
    const out = pages.map((p) => ({
        ...p,
        lines: p.lines.filter((l) => {
            if (!margin(p, l)) return true;
            if (PAGE_NUMBER.test(l.text) || (pages.length >= 2 && (counts.get(norm(l.text)) ?? 0) >= need)) { dropped++; return false; }
            return true;
        }),
    }));
    return { pages: out, dropped };
}

const NUM_SECTION = /^\d+(\.\d+){1,3}[.)]?\s+\S/;
const NUM_ITEM = /^\d{1,3}[.)]\s+\S/;

/** Turns positioned lines into markdown. Pure, so it is tested without a PDF. */
export function pdfPagesToMarkdown(pagesIn: PdfPage[]): { markdown: string; tables: number; droppedRunning: number } {
    const { pages, dropped } = dropRunningLines(pagesIn);
    const all = pages.flatMap((p) => p.lines);
    if (all.length === 0) return { markdown: "", tables: 0, droppedRunning: dropped };
    // body size: the size carrying the most characters
    const weight = new Map<number, number>();
    for (const l of all) weight.set(Math.round(l.size), (weight.get(Math.round(l.size)) ?? 0) + l.text.length);
    const body = [...weight.entries()].sort((a, b) => b[1] - a[1])[0]![0] || 10;
    const out: string[] = [];
    let tables = 0;
    let para: string[] = [];
    let listItem: string | null = null;
    const flushPara = () => { if (para.length) out.push(para.join(" ").replace(/\s+/g, " ").trim()); para = []; };
    const flushItem = () => { if (listItem !== null) out.push(listItem.replace(/\s+/g, " ").trim()); listItem = null; };
    const flush = () => { flushPara(); flushItem(); };
    const addText = (t: string) => {
        // join hyphenated line breaks
        if (para.length && /[a-z]-$/.test(para[para.length - 1]!) && /^[a-z]/.test(t)) para[para.length - 1] = para[para.length - 1]!.slice(0, -1) + t;
        else para.push(t);
    };
    for (const p of pages) {
        let prev: PdfLine | null = null;
        let tableRows: string[][] = [];
        const flushTable = () => {
            if (tableRows.length >= 2) {
                tables++;
                const width = Math.min(Math.max(...tableRows.map((r) => r.length)), 30);
                const row = (r: string[]) => `| ${Array.from({ length: width }, (_, k) => (r[k] ?? "").replace(/\|/g, "\\|") || " ").join(" | ")} |`;
                out.push([row(tableRows[0]!), `| ${Array(width).fill("---").join(" | ")} |`, ...tableRows.slice(1).map(row)].join("\n"));
            } else if (tableRows.length === 1) out.push(tableRows[0]!.filter(Boolean).join("  "));
            tableRows = [];
        };
        for (const l of p.lines) {
            const text = l.text.trim();
            if (!text) continue;
            const gap = prev ? prev.y - l.y : 0;
            const bigGap = prev ? gap > Math.max(prev.size, l.size) * 1.65 : true;
            prev = l;
            if (text.includes("\t") && text.split("\t").filter((c) => c.trim()).length >= 2) {
                flush();
                tableRows.push(text.split("\t").map((c) => c.trim()));
                continue;
            }
            if (tableRows.length) flushTable();
            const ratio = l.size / body;
            const letters = text.replace(/[^A-Za-z]/g, "");
            const allCaps = letters.length >= 4 && letters === letters.toUpperCase() && text.length <= 70 && !/[.!?]$/.test(text);
            const bigText = ratio >= 1.15 && text.length <= 140;
            if (bigText || NUM_SECTION.test(text) && text.length <= 90 && !/[.!?]$/.test(text) || (allCaps && bigGap)) {
                flush();
                const level = bigText ? (ratio >= 1.7 ? 1 : ratio >= 1.35 ? 2 : 3) : NUM_SECTION.test(text) ? Math.min(1 + (text.match(/\./g) ?? []).length, 4) : 2;
                out.push(`${"#".repeat(level)} ${text}`);
                continue;
            }
            if (BULLET.test(text) && !/^[-–—*+]\s*$/.test(text)) {
                flush();
                listItem = `- ${text.replace(BULLET, "")}`;
                continue;
            }
            if (NUM_ITEM.test(text)) {
                flush();
                listItem = text.replace(/^(\d{1,3})[.)]\s+/, "$1. ");
                continue;
            }
            if (listItem !== null && !bigGap && l.x > 0) { listItem += ` ${text}`; continue; }
            if (listItem !== null) flushItem();
            if (bigGap) flushPara();
            addText(text);
        }
        flushTable();
        flush();
    }
    flush();
    // consecutive list items belong together: one newline between them, a blank line elsewhere
    let md = "";
    for (let i = 0; i < out.length; i++) {
        const cur = out[i]!;
        const prevBlock = out[i - 1];
        const isItem = /^(- |\d+\. )/.test(cur);
        const prevItem = prevBlock !== undefined && /^(- |\d+\. )/.test(prevBlock);
        md += i === 0 ? cur : isItem && prevItem ? `\n${cur}` : `\n\n${cur}`;
    }
    return { markdown: md, tables, droppedRunning: dropped };
}

async function parsePdf(bytes: Buffer): Promise<{ pages: PdfPage[]; numpages: number }> {
    const mod: any = await import("pdf-parse");
    const pdf = mod.default ?? mod;
    let data: any;
    // pdf.js (bundled in pdf-parse) mis-reads a Node Buffer (Buffer.slice shares memory, Uint8Array.slice copies) and fails on
    // the same file at random with "bad XRef entry". A plain Uint8Array copy is read correctly every time.
    const own = new Uint8Array(bytes);
    try {
        data = await pdf(own, { pagerender: renderPage, max: MAX_PDF_PAGES });
    } catch (err: any) {
        const msg = String(err?.message ?? err);
        if (/password|encrypt/i.test(msg)) throw new ImportError(422, "pdf_encrypted", "This PDF is password protected. Remove the password and try again.");
        throw new ImportError(422, "pdf_unreadable", "This PDF could not be read. It may be damaged.");
    }
    const pages: PdfPage[] = [];
    for (const m of String(data.text ?? "").matchAll(new RegExp(`${PAGE_OPEN}([\\s\\S]*?)${PAGE_CLOSE}`, "g"))) {
        try {
            const p = JSON.parse(m[1]!);
            pages.push({ height: Number(p.height) || 792, lines: Array.isArray(p.lines) ? p.lines.map((l: any) => ({ y: Number(l.y), x: Number(l.x), size: Number(l.size) || 10, text: sanitizeImportedText(String(l.text ?? "")).text })) : [] });
        } catch { /* a page that cannot be read is skipped */ }
    }
    return { pages, numpages: Number(data.numpages) || pages.length };
}

export async function convertPdf(bytes: Buffer): Promise<Converted> {
    const { pages, numpages } = await parsePdf(bytes);
    const charCount = pages.reduce((n, p) => n + p.lines.reduce((m, l) => m + l.text.replace(/\s/g, "").length, 0), 0);
    if (numpages === 0 || charCount / Math.max(1, Math.min(numpages, MAX_PDF_PAGES)) < SCAN_CHARS_PER_PAGE) throw new ImportError(422, "scan_detected", SCAN_MESSAGE);
    const warnings: string[] = ["Headings and lists in a PDF are guessed from its layout. Check them before you confirm."];
    const { markdown, tables, droppedRunning } = pdfPagesToMarkdown(pages);
    if (tables > 0) warnings.push(`${plural(tables, "table was", "tables were")} found by layout. Check the columns.`);
    if (droppedRunning > 0) warnings.push("Repeated page headers, footers and page numbers were removed.");
    if (numpages > MAX_PDF_PAGES) warnings.push(`Only the first ${MAX_PDF_PAGES} pages were read.`);
    const clean = sanitizeImportedText(markdown);
    if (clean.removed > 0) warnings.push("Hidden control characters were removed from the text.");
    const capped = capMarkdown(clean.text.replace(/\n{3,}/g, "\n\n").trim(), warnings);
    if (!capped.md) throw new ImportError(422, "scan_detected", SCAN_MESSAGE);
    return { markdown: capped.md, warnings, title: null, stats: { chars: capped.md.length, pages: Math.min(numpages, MAX_PDF_PAGES), tables, images_skipped: 0, truncated: capped.truncated } };
}

// ---------------------------------------------------------------------------
// DOCX
// ---------------------------------------------------------------------------

export async function convertDocx(bytes: Buffer): Promise<Converted> {
    // refuse a zip bomb before anything inflates it
    try {
        const entries = listZipEntries(bytes);
        if (entries.length > MAX_DOCX_ENTRIES || entries.reduce((n, e) => n + e.size, 0) > MAX_DOCX_UNZIPPED_BYTES) throw new ImportError(422, "docx_too_large", "This Word file expands to more than is allowed.");
        if (!entries.some((e) => e.name === "word/document.xml")) throw new ImportError(422, "docx_unreadable", "This does not look like a Word document.");
    } catch (err) {
        if (err instanceof ImportError) throw err;
        throw new ImportError(422, "docx_unreadable", "This Word file could not be read. It may be damaged.");
    }
    const mammoth: any = (await import("mammoth")).default ?? (await import("mammoth"));
    let result: any;
    try {
        result = await mammoth.convertToHtml(
            { buffer: bytes },
            { convertImage: mammoth.images.imgElement(async () => ({ src: "skipped" })), ignoreEmptyParagraphs: true },
        );
    } catch {
        throw new ImportError(422, "docx_unreadable", "This Word file could not be read. It may be damaged.");
    }
    const conv = htmlToMarkdown(String(result.value ?? ""));
    const warnings: string[] = [];
    if (conv.images > 0) warnings.push(`${plural(conv.images, "image was", "images were")} skipped.`);
    const messages = (result.messages ?? []).filter((m: any) => m.type === "warning");
    if (messages.length > 0) warnings.push(`${plural(new Set(messages.map((m: any) => String(m.message).slice(0, 80))).size, "kind of Word formatting", "kinds of Word formatting")} could not be converted and was left out.`);
    const clean = sanitizeImportedText(conv.markdown);
    if (clean.removed > 0) warnings.push("Hidden control characters were removed from the text.");
    const capped = capMarkdown(clean.text, warnings);
    if (!capped.md.trim()) throw new ImportError(422, "empty_document", "No text was found in this document.");
    return { markdown: capped.md, warnings, title: null, stats: { chars: capped.md.length, pages: null, tables: conv.tables, images_skipped: conv.images, truncated: capped.truncated } };
}

// ---------------------------------------------------------------------------
// HTML (web pages)
// ---------------------------------------------------------------------------

export function convertHtmlPage(html: string, baseUrl?: string): Converted {
    const conv = htmlToMarkdown(html, { mainOnly: true, baseUrl });
    const warnings: string[] = [];
    if (conv.images > 0) warnings.push(`${plural(conv.images, "image was", "images were")} skipped.`);
    const clean = sanitizeImportedText(conv.markdown);
    if (clean.removed > 0) warnings.push("Hidden control characters were removed from the text.");
    const capped = capMarkdown(clean.text, warnings);
    if (capped.md.replace(/\s/g, "").length < 80) throw new ImportError(422, "empty_document", "Not enough text was found on this page. It may need a login or be built with scripts.");
    warnings.push("The main text of the page was kept. Menus, headers and footers were left out.");
    return { markdown: capped.md, warnings, title: conv.title, stats: { chars: capped.md.length, pages: null, tables: conv.tables, images_skipped: conv.images, truncated: capped.truncated } };
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export async function convertSource(input: { kind: SourceKind; bytes?: Buffer; text?: string; baseUrl?: string }): Promise<Converted> {
    switch (input.kind) {
        case "pdf": return convertPdf(input.bytes ?? Buffer.alloc(0));
        case "docx": return convertDocx(input.bytes ?? Buffer.alloc(0));
        case "html": return convertHtmlPage(input.text ?? input.bytes?.toString("utf8") ?? "", input.baseUrl);
        default: {
            const raw = input.text ?? input.bytes?.toString("utf8") ?? "";
            const c = convertTextual(raw, input.kind);
            if (!c.markdown.trim()) throw new ImportError(422, "empty_document", "No text was found in this document.");
            return c;
        }
    }
}
