/**
 * Docs content helpers, pure and dependency free (apart from the shared ref grammar):
 *
 *   validateDocJson   the allowlist a saved TipTap document must satisfy (unknown nodes, marks, javascript: links)
 *   docToMarkdown     content_json -> content_md, the derived copy the agent, export and suggestions work on
 *   markdownToDoc     the inverse for the subset docToMarkdown writes (agent suggestions, imports)
 *   docRefs           the @mentions inside a document, as entity refs
 *   topLevelBlocks    the numbered blocks a suggestion's block range points at
 *
 * Mentions are `mention` nodes with attrs { entityType, entityId, label } and serialize as `[Label](gp:type/id)`.
 * A callout is a blockquote whose first line is `[!KIND]`. Everything else is plain GitHub-flavoured markdown.
 */
import { createHash } from "node:crypto";
import { isEntityType, isValidEntityId, parseRefs, serializeRef, type EntityType } from "@plutomis/shared-constants";

export type DocNode = {
    type: string;
    attrs?: Record<string, any>;
    content?: DocNode[];
    marks?: { type: string; attrs?: Record<string, any> }[];
    text?: string;
};

export const EMPTY_DOC: DocNode = { type: "doc", content: [{ type: "paragraph" }] };

const NODE_TYPES = new Set([
    "doc", "paragraph", "heading", "text", "hardBreak", "bulletList", "orderedList", "listItem", "taskList", "taskItem",
    "blockquote", "callout", "codeBlock", "horizontalRule", "table", "tableRow", "tableCell", "tableHeader", "mention",
]);
const MARK_TYPES = new Set(["bold", "italic", "strike", "code", "link", "highlight", "underline"]);
const CALLOUT_KINDS = ["info", "warning", "success", "danger"];
const MAX_DEPTH = 24;
const MAX_NODES = 60_000;

export class DocContentError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "DocContentError";
    }
}

const safeHref = (href: unknown) => typeof href === "string" && /^(https?:\/\/|mailto:|\/)/i.test(href.trim()) && href.length <= 2000;

/** Throws DocContentError unless `value` is a document made only of known nodes and marks. Returns it typed. */
export function validateDocJson(value: unknown): DocNode {
    let count = 0;
    const walk = (node: any, depth: number, parent: string | null) => {
        if (!node || typeof node !== "object" || Array.isArray(node)) throw new DocContentError("Document nodes must be objects");
        if (depth > MAX_DEPTH) throw new DocContentError("Document is nested too deeply");
        if (++count > MAX_NODES) throw new DocContentError("Document is too large");
        if (typeof node.type !== "string" || !NODE_TYPES.has(node.type)) throw new DocContentError(`Unsupported node type: ${String(node.type).slice(0, 40)}`);
        if (node.type === "doc" && parent !== null) throw new DocContentError("A doc node can only be the root");
        if (node.type === "text") {
            if (typeof node.text !== "string") throw new DocContentError("Text nodes need text");
            if (node.content) throw new DocContentError("Text nodes cannot have children");
        }
        if (node.type === "mention") {
            const a = node.attrs ?? {};
            if (!isEntityType(a.entityType) || !isValidEntityId(a.entityId)) throw new DocContentError("A mention needs a known entityType and a valid entityId");
        }
        if (node.type === "heading") {
            const level = node.attrs?.level ?? 1;
            if (!Number.isInteger(level) || level < 1 || level > 6) throw new DocContentError("Heading level must be 1 to 6");
        }
        if (node.marks !== undefined) {
            if (!Array.isArray(node.marks)) throw new DocContentError("marks must be a list");
            for (const m of node.marks) {
                if (!m || typeof m.type !== "string" || !MARK_TYPES.has(m.type)) throw new DocContentError(`Unsupported mark: ${String(m?.type).slice(0, 40)}`);
                if (m.type === "link" && !safeHref(m.attrs?.href)) throw new DocContentError("Links must start with http://, https://, mailto: or /");
            }
        }
        if (node.content !== undefined) {
            if (!Array.isArray(node.content)) throw new DocContentError("content must be a list");
            for (const child of node.content) walk(child, depth + 1, node.type);
        }
    };
    const root: any = value;
    if (!root || root.type !== "doc") throw new DocContentError("The document root must be of type doc");
    if (root.content !== undefined && !Array.isArray(root.content)) throw new DocContentError("content must be a list");
    walk(root, 0, null);
    return root as DocNode;
}

export const hashMarkdown = (md: string) => createHash("sha256").update(md, "utf8").digest("hex");

// ---------------------------------------------------------------------------
// Refs
// ---------------------------------------------------------------------------

export type DocRef = { type: EntityType; id: string; label: string };

/** Every mention in the document, deduplicated by type and id, in order. */
export function docRefs(doc: DocNode): DocRef[] {
    const seen = new Set<string>();
    const out: DocRef[] = [];
    const walk = (node: DocNode) => {
        if (node.type === "mention") {
            const a = node.attrs ?? {};
            if (isEntityType(a.entityType) && isValidEntityId(a.entityId)) {
                const key = `${a.entityType}/${a.entityId}`;
                if (!seen.has(key)) {
                    seen.add(key);
                    out.push({ type: a.entityType, id: a.entityId, label: String(a.label ?? "") });
                }
            }
        }
        node.content?.forEach(walk);
    };
    walk(doc);
    return out;
}

// ---------------------------------------------------------------------------
// JSON -> markdown
// ---------------------------------------------------------------------------

const escText = (s: string) => s.replace(/[\\`*_[\]~=<>|]/g, (c) => `\\${c}`);

function inlineText(node: DocNode): string {
    if (node.type === "hardBreak") return "  \n";
    if (node.type === "mention") {
        const a = node.attrs ?? {};
        try {
            return serializeRef({ type: a.entityType, id: a.entityId, label: String(a.label ?? a.entityId) });
        } catch {
            return escText(String(a.label ?? ""));
        }
    }
    if (node.type !== "text") return (node.content ?? []).map(inlineText).join("");
    const text = node.text ?? "";
    const marks = (node.marks ?? []).map((m) => m.type);
    if (marks.includes("code")) {
        const fence = text.includes("`") ? "``" : "`";
        let out = `${fence}${text}${fence}`;
        const link = node.marks?.find((m) => m.type === "link");
        if (link) out = `[${out}](${link.attrs?.href})`;
        return out;
    }
    let out = escText(text);
    // keep leading/trailing spaces outside the emphasis markers
    const lead = out.match(/^\s*/)![0];
    const trail = out.match(/\s*$/)![0];
    let core = out.slice(lead.length, out.length - trail.length);
    if (core) {
        if (marks.includes("bold")) core = `**${core}**`;
        if (marks.includes("italic")) core = `*${core}*`;
        if (marks.includes("strike")) core = `~~${core}~~`;
        if (marks.includes("highlight")) core = `==${core}==`;
        const link = node.marks?.find((m) => m.type === "link");
        if (link) core = `[${core}](${String(link.attrs?.href).replace(/\)/g, "%29")})`;
    }
    return lead + core + trail;
}

const inlineOf = (node: DocNode) => (node.content ?? []).map(inlineText).join("");

/** A line that would read as block syntax gets its first character escaped. */
function guardLineStart(line: string): string {
    return line.replace(/^(\s*)(#{1,6}\s|>|[-+]\s|\d+[.)]\s|---|\*\*\*|___|```|\|)/, (_m, sp, tok) => `${sp}\\${tok}`);
}

function listItemsToMd(list: DocNode, indent: string): string {
    const ordered = list.type === "orderedList";
    const start = Number(list.attrs?.start ?? 1) || 1;
    const lines: string[] = [];
    (list.content ?? []).forEach((item, i) => {
        let marker = ordered ? `${start + i}. ` : "- ";
        if (list.type === "taskList") marker = `- [${item.attrs?.checked ? "x" : " "}] `;
        const pad = indent + " ".repeat(marker.length);
        const kids = item.content ?? [];
        const parts: string[] = [];
        kids.forEach((kid, k) => {
            if (kid.type === "bulletList" || kid.type === "orderedList" || kid.type === "taskList") {
                parts.push(listItemsToMd(kid, pad));
            } else {
                const md = blockToMd(kid);
                const mdLines = md.split("\n");
                if (k === 0) parts.push(`${indent}${marker}${mdLines[0]}` + (mdLines.length > 1 ? "\n" + mdLines.slice(1).map((l) => pad + l).join("\n") : ""));
                else parts.push(mdLines.map((l) => pad + l).join("\n"));
            }
        });
        if (kids.length === 0 || (kids[0].type === "bulletList" || kids[0].type === "orderedList" || kids[0].type === "taskList")) {
            parts.unshift(`${indent}${marker.trimEnd()}`);
        }
        lines.push(parts.join("\n"));
    });
    return lines.join("\n");
}

function cellText(cell: DocNode): string {
    return (cell.content ?? []).map((b) => inlineOf(b).replace(/\n/g, " ")).join("<br>");
}

/** One top-level node as markdown ("" for an empty paragraph). */
export function blockToMd(node: DocNode): string {
    switch (node.type) {
        case "paragraph":
            return guardLineStart(inlineOf(node));
        case "heading":
            return `${"#".repeat(Math.min(6, Math.max(1, Number(node.attrs?.level ?? 1))))} ${inlineOf(node)}`;
        case "bulletList":
        case "orderedList":
        case "taskList":
            return listItemsToMd(node, "");
        case "blockquote":
            return (node.content ?? []).map(blockToMd).filter((s) => s !== "").join("\n\n").split("\n").map((l) => (l ? `> ${l}` : ">")).join("\n");
        case "callout": {
            const kind = CALLOUT_KINDS.includes(node.attrs?.kind) ? node.attrs!.kind : "info";
            const body = (node.content ?? []).map(blockToMd).filter((s) => s !== "").join("\n\n");
            return [`> [!${kind.toUpperCase()}]`, ...body.split("\n").map((l) => (l ? `> ${l}` : ">"))].join("\n");
        }
        case "codeBlock": {
            const text = (node.content ?? []).map((c) => c.text ?? "").join("");
            let fence = "```";
            while (text.includes(fence)) fence += "`";
            const lang = String(node.attrs?.language ?? "").replace(/[^A-Za-z0-9_+.#-]/g, "");
            return `${fence}${lang}\n${text}\n${fence}`;
        }
        case "horizontalRule":
            return "---";
        case "table": {
            const rows = (node.content ?? []).map((r) => (r.content ?? []).map(cellText));
            if (rows.length === 0) return "";
            const width = Math.max(...rows.map((r) => r.length), 1);
            const norm = rows.map((r) => [...r, ...Array(width - r.length).fill("")]);
            const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
            return [line(norm[0]), line(Array(width).fill("---")), ...norm.slice(1).map(line)].join("\n");
        }
        case "text":
        case "mention":
        case "hardBreak":
            return inlineText(node);
        default:
            return (node.content ?? []).map(blockToMd).filter((s) => s !== "").join("\n\n");
    }
}

/** The non-empty top-level blocks of the document as markdown, in order. Suggestions number these. */
export function topLevelBlocks(doc: DocNode): string[] {
    return (doc.content ?? []).map(blockToMd).filter((s) => s.trim() !== "");
}

export function docToMarkdown(doc: DocNode): string {
    return topLevelBlocks(doc).join("\n\n");
}

/** The same text without refs as chips: `@Label (type:id)` for the agent, or plain `Label` when `ids` is false. */
export function refsAsText(md: string, ids = true): string {
    let out = "";
    let cursor = 0;
    for (const ref of parseRefs(md)) {
        out += md.slice(cursor, ref.start) + (ids ? `@${ref.label} (${ref.type}:${ref.id})` : ref.label);
        cursor = ref.end;
    }
    return out + md.slice(cursor);
}

// ---------------------------------------------------------------------------
// markdown -> JSON
// ---------------------------------------------------------------------------

const RE = {
    fence: /^(\s*)(`{3,})\s*([^`\s]*)\s*$/,
    heading: /^(#{1,6})\s+(.*?)\s*#*\s*$/,
    hr: /^\s{0,3}([-*_])(\s*\1){2,}\s*$/,
    quote: /^\s{0,3}>\s?(.*)$/,
    item: /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/,
    tableSep: /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/,
};

function parseInline(src: string, marks: DocNode["marks"] = []): DocNode[] {
    const out: DocNode[] = [];
    let buf = "";
    const flush = () => {
        if (buf) {
            out.push(marks.length ? { type: "text", text: buf, marks: [...marks] } : { type: "text", text: buf });
            buf = "";
        }
    };
    const withMark = (type: string, attrs?: Record<string, any>) => [...marks, attrs ? { type, attrs } : { type }];
    let i = 0;
    while (i < src.length) {
        const c = src[i];
        if (c === "\\" && i + 1 < src.length) {
            buf += src[i + 1];
            i += 2;
            continue;
        }
        if (c === "\n" || (c === " " && src.startsWith("  \n", i))) {
            const len = c === "\n" ? 1 : 3;
            if (c === " ") {
                flush();
                out.push({ type: "hardBreak" });
            } else buf += " ";
            i += len;
            continue;
        }
        if (c === "`") {
            const ticks = src.startsWith("``", i) ? "``" : "`";
            const end = src.indexOf(ticks, i + ticks.length);
            if (end > i + ticks.length - 1 && end !== -1) {
                flush();
                out.push({ type: "text", text: src.slice(i + ticks.length, end), marks: [...marks, { type: "code" }] });
                i = end + ticks.length;
                continue;
            }
        }
        if (c === "[") {
            // label: balanced up to an unescaped ], then (url)
            let j = i + 1;
            let depth = 1;
            while (j < src.length && depth > 0) {
                if (src[j] === "\\") j++;
                else if (src[j] === "[") depth++;
                else if (src[j] === "]") depth--;
                j++;
            }
            if (depth === 0 && src[j] === "(") {
                const close = src.indexOf(")", j);
                if (close !== -1) {
                    const label = src.slice(i + 1, j - 1);
                    const url = src.slice(j + 1, close).trim();
                    const ref = /^gp:([a-z_]+)\/([^\s)]+)$/.exec(url);
                    if (ref && isEntityType(ref[1]) && isValidEntityId(ref[2])) {
                        flush();
                        out.push({ type: "mention", attrs: { entityType: ref[1], entityId: ref[2], label: label.replace(/\\([\\[\]])/g, "$1") } });
                        i = close + 1;
                        continue;
                    }
                    if (safeHref(url.replace(/%29/g, ")"))) {
                        flush();
                        out.push(...parseInline(label, withMark("link", { href: url.replace(/%29/g, ")") })));
                        i = close + 1;
                        continue;
                    }
                }
            }
        }
        const pairs: [string, string][] = [["**", "bold"], ["~~", "strike"], ["==", "highlight"], ["*", "italic"], ["_", "italic"]];
        let matched = false;
        for (const [delim, type] of pairs) {
            if (!src.startsWith(delim, i)) continue;
            if (delim === "_" && i > 0 && /\w/.test(src[i - 1])) continue;
            let end = i + delim.length;
            for (;;) {
                end = src.indexOf(delim, end);
                if (end === -1) break;
                if (src[end - 1] === "\\") { end += delim.length; continue; }
                break;
            }
            const inner = end === -1 ? "" : src.slice(i + delim.length, end);
            if (end !== -1 && inner.trim() !== "" && !/^\s/.test(inner) ) {
                flush();
                out.push(...parseInline(inner, withMark(type)));
                i = end + delim.length;
                matched = true;
                break;
            }
        }
        if (matched) continue;
        buf += c;
        i++;
    }
    flush();
    return out;
}

const paragraph = (text: string): DocNode => {
    const content = parseInline(text);
    return content.length ? { type: "paragraph", content } : { type: "paragraph" };
};

function parseTableRow(line: string): string[] {
    let s = line.trim();
    if (s.startsWith("|")) s = s.slice(1);
    if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
    const cells: string[] = [];
    let cur = "";
    for (let i = 0; i < s.length; i++) {
        if (s[i] === "\\" && s[i + 1] === "|") { cur += "|"; i++; }
        else if (s[i] === "|") { cells.push(cur.trim()); cur = ""; }
        else cur += s[i];
    }
    cells.push(cur.trim());
    return cells;
}

function parseList(lines: string[], start: number): { node: DocNode; next: number } {
    const first = RE.item.exec(lines[start])!;
    const baseIndent = first[1].length;
    const ordered = /\d/.test(first[2]);
    const isTask = !ordered && /^\[[ xX]\]\s/.test(first[3]);
    const items: DocNode[] = [];
    let i = start;
    while (i < lines.length) {
        const m = RE.item.exec(lines[i]);
        if (!m || m[1].length !== baseIndent || /\d/.test(m[2]) !== ordered) break;
        let text = m[3];
        let checked = false;
        if (isTask) {
            const t = /^\[([ xX])\]\s?(.*)$/.exec(text);
            if (t) { checked = t[1] !== " "; text = t[2]; }
        }
        // continuation: following lines indented deeper than the marker, or lazy text, up to the next sibling
        const body: string[] = [text];
        i++;
        while (i < lines.length) {
            const line = lines[i];
            if (line.trim() === "") {
                // a blank line stays in the item only when the next non-blank line is indented under it
                const next = lines.slice(i + 1).find((l) => l.trim() !== "");
                if (next !== undefined && next.length - next.trimStart().length > baseIndent) { body.push(""); i++; continue; }
                break;
            }
            const indent = line.length - line.trimStart().length;
            if (indent > baseIndent) { body.push(line.slice(Math.min(indent, baseIndent + (m[2].length + 1)))); i++; continue; }
            break;
        }
        const inner = parseBlocks(body);
        const children = inner.length ? inner : [{ type: "paragraph" } as DocNode];
        items.push(isTask ? { type: "taskItem", attrs: { checked }, content: children } : { type: "listItem", content: children });
    }
    const node: DocNode = isTask
        ? { type: "taskList", content: items }
        : ordered
            ? { type: "orderedList", attrs: { start: Number(/^\d+/.exec(first[2])![0]) }, content: items }
            : { type: "bulletList", content: items };
    return { node, next: i };
}

function parseBlocks(lines: string[]): DocNode[] {
    const out: DocNode[] = [];
    let i = 0;
    const startsBlock = (line: string, nextLine?: string) =>
        RE.fence.test(line) || RE.heading.test(line) || RE.hr.test(line) || RE.quote.test(line) || RE.item.test(line) ||
        (line.includes("|") && nextLine !== undefined && RE.tableSep.test(nextLine));
    while (i < lines.length) {
        const line = lines[i];
        if (line.trim() === "") { i++; continue; }

        const fence = RE.fence.exec(line);
        if (fence) {
            const ticks = fence[2];
            const body: string[] = [];
            i++;
            while (i < lines.length && !new RegExp(`^\\s*${ticks}\`*\\s*$`).test(lines[i])) body.push(lines[i++]);
            i++; // closing fence
            const strip = fence[1].length;
            const text = body.map((l) => l.slice(Math.min(strip, l.length - l.trimStart().length))).join("\n");
            out.push({ type: "codeBlock", attrs: fence[3] ? { language: fence[3] } : {}, content: text ? [{ type: "text", text }] : [] });
            continue;
        }
        const h = RE.heading.exec(line);
        if (h) { out.push({ type: "heading", attrs: { level: h[1].length }, content: parseInline(h[2]) }); i++; continue; }
        if (RE.hr.test(line) && !RE.item.test(line)) { out.push({ type: "horizontalRule" }); i++; continue; }

        if (RE.quote.test(line)) {
            const body: string[] = [];
            while (i < lines.length && RE.quote.test(lines[i])) body.push(RE.quote.exec(lines[i++])![1]);
            const call = /^\[!(INFO|WARNING|SUCCESS|DANGER)\]\s*$/i.exec(body[0] ?? "");
            if (call) out.push({ type: "callout", attrs: { kind: call[1].toLowerCase() }, content: parseBlocks(body.slice(1)).length ? parseBlocks(body.slice(1)) : [{ type: "paragraph" }] });
            else out.push({ type: "blockquote", content: parseBlocks(body).length ? parseBlocks(body) : [{ type: "paragraph" }] });
            continue;
        }
        if (RE.item.test(line)) {
            const { node, next } = parseList(lines, i);
            out.push(node);
            i = next;
            continue;
        }
        if (line.includes("|") && i + 1 < lines.length && RE.tableSep.test(lines[i + 1])) {
            const header = parseTableRow(line);
            i += 2;
            const rows: string[][] = [];
            while (i < lines.length && lines[i].trim() !== "" && lines[i].includes("|")) rows.push(parseTableRow(lines[i++]));
            const cell = (type: string, text: string): DocNode => ({
                type,
                content: text.split(/<br\s*\/?>/i).map((t) => paragraph(t)),
            });
            const width = header.length;
            out.push({
                type: "table",
                content: [
                    { type: "tableRow", content: header.map((t) => cell("tableHeader", t)) },
                    ...rows.map((r) => ({ type: "tableRow", content: Array.from({ length: width }, (_, k) => cell("tableCell", r[k] ?? "")) })),
                ],
            });
            continue;
        }
        // paragraph: consecutive lines until a blank line or the start of another block
        const para: string[] = [line];
        i++;
        while (i < lines.length && lines[i].trim() !== "" && !startsBlock(lines[i], lines[i + 1])) para.push(lines[i++]);
        out.push(paragraph(para.map((l, k) => (k < para.length - 1 ? l.replace(/\\$/, "  ") : l)).join("\n")));
    }
    return out;
}

/** Parses markdown into a document. Never throws on odd input: whatever is not recognised becomes paragraph text. */
export function markdownToDoc(md: string): DocNode {
    const lines = String(md ?? "").replace(/\r\n?/g, "\n").split("\n");
    const content = parseBlocks(lines);
    return { type: "doc", content: content.length ? content : [{ type: "paragraph" }] };
}

/** Markdown for one or more blocks parsed back into nodes (used to splice a suggestion into a document). */
export function markdownToBlocks(md: string): DocNode[] {
    return markdownToDoc(md).content!.filter((n) => !(n.type === "paragraph" && !n.content));
}
