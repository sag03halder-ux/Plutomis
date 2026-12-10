/**
 * HTML to markdown for SOP import (DOCX goes through mammoth to HTML first; web pages come in as HTML). Pure.
 *
 * Keeps headings, paragraphs, lists (nested), tables (as GFM tables), links (http, https, mailto only), bold, italic, code,
 * quotes and rules. Images are skipped and counted. Scripts, styles, forms and embeds are dropped. Nothing in the HTML is
 * executed or fetched. `mainOnly` applies a readability style pass first: navigation, headers, footers, asides, cookie and
 * share boxes go, and the densest article or main block is kept.
 */
import { parseDocument } from "htmlparser2";
import { DomUtils } from "htmlparser2";

type Node = any;

export type HtmlConversion = { markdown: string; images: number; tables: number; links: number; title: string | null };

const SKIP_TAGS = new Set(["script", "style", "noscript", "template", "head", "svg", "iframe", "canvas", "object", "embed", "video", "audio", "map", "select", "option", "button", "input", "textarea", "dialog"]);
const BOILERPLATE_TAGS = new Set(["nav", "header", "footer", "aside", "form"]);
const BOILERPLATE_CLASS = /\b(ad|ads|advert|sidebar|nav|navbar|navigation|footer|header|menu|breadcrumbs?|comments?|share|sharing|social|subscribe|newsletter|promo|banner|cookie|consent|popup|modal|related|recommend\w*|toc|pagination)\b/i;
const BOILERPLATE_ROLE = new Set(["navigation", "banner", "contentinfo", "complementary", "search", "dialog"]);

const MAX_DEPTH = 120;
const esc = (s: string) => s.replace(/[\\`*_[\]~=<>|]/g, (c) => `\\${c}`);
const cleanWs = (s: string) => s.replace(/[\s ]+/g, " ");

const isTag = (n: Node): boolean => n && (n.type === "tag" || n.type === "script" || n.type === "style");
const attr = (n: Node, name: string): string => String(n?.attribs?.[name] ?? "");

function safeHref(href: string, base?: string): string | null {
    const h = href.trim();
    if (!h || h.startsWith("#")) return null;
    try {
        const u = new URL(h, base);
        if (!["http:", "https:", "mailto:"].includes(u.protocol)) return null;
        return u.toString().replace(/[()\s]/g, (c) => encodeURIComponent(c));
    } catch {
        return null;
    }
}

function textOf(n: Node): string {
    return cleanWs(DomUtils.textContent(n));
}

export function isBoilerplate(n: Node): boolean {
    if (!isTag(n)) return false;
    const name = String(n.name).toLowerCase();
    if (BOILERPLATE_TAGS.has(name)) return true;
    if (BOILERPLATE_ROLE.has(attr(n, "role").toLowerCase())) return true;
    if (attr(n, "aria-hidden") === "true" || attr(n, "hidden") !== "" || /display\s*:\s*none/i.test(attr(n, "style"))) return true;
    const cls = `${attr(n, "class")} ${attr(n, "id")}`;
    return cls.trim() !== "" && BOILERPLATE_CLASS.test(cls);
}

function pruneBoilerplate(root: Node) {
    for (const el of DomUtils.findAll((n: Node) => isBoilerplate(n), root.children ?? [])) {
        // never prune the document skeleton itself
        if (["html", "body", "article", "main"].includes(String(el.name).toLowerCase())) continue;
        DomUtils.removeElement(el);
    }
}

function densityScore(el: Node): number {
    const paras = DomUtils.findAll((n: Node) => isTag(n) && ["p", "li", "td", "pre", "blockquote", "h1", "h2", "h3", "h4"].includes(String(n.name)), [el]);
    let text = 0;
    for (const p of paras) text += textOf(p).length;
    let links = 0;
    for (const a of DomUtils.findAll((n: Node) => isTag(n) && n.name === "a", [el])) links += textOf(a).length;
    return text - 2 * links;
}

/** The node whose content is the page's main text. */
export function pickMain(root: Node): Node {
    pruneBoilerplate(root);
    const kids = root.children ?? [];
    for (const sel of [(n: Node) => n.name === "article", (n: Node) => n.name === "main", (n: Node) => attr(n, "role") === "main"]) {
        const found = DomUtils.findAll((n: Node) => isTag(n) && sel(n), kids);
        if (found.length) {
            const best = found.map((e: Node) => ({ e, s: densityScore(e) })).sort((a: any, b: any) => b.s - a.s)[0];
            if (best.s >= 200) return best.e;
        }
    }
    const blocks = DomUtils.findAll((n: Node) => isTag(n) && ["div", "section", "article", "main", "td"].includes(String(n.name)), kids);
    let best: { e: Node; s: number } | null = null;
    for (const e of blocks) {
        const s = densityScore(e);
        if (!best || s > best.s) best = { e, s };
    }
    const body = DomUtils.findOne((n: Node) => isTag(n) && n.name === "body", kids);
    const bodyScore = body ? densityScore(body) : 0;
    // a nested block only wins when it holds most of the page's text; otherwise the whole body is the article
    if (best && best.s >= 200 && best.s >= bodyScore * 0.6) return best.e;
    return body ?? root;
}

/** counters are shared by every nested copy of the state, so nothing counted deep in the tree is lost */
type St = { c: { images: number; tables: number; links: number }; base?: string; depth: number };

function inline(nodes: Node[], st: St): string {
    let out = "";
    for (const n of nodes) {
        if (n.type === "text") { out += esc(cleanWs(String(n.data ?? ""))); continue; }
        if (!isTag(n)) continue;
        const name = String(n.name).toLowerCase();
        if (SKIP_TAGS.has(name)) continue;
        if (name === "br") { out += "  \n"; continue; }
        if (name === "img") { st.c.images++; continue; }
        if (name === "a") {
            const text = inline(n.children ?? [], st).trim();
            const href = safeHref(attr(n, "href"), st.base);
            if (href && text) { st.c.links++; out += `[${text}](${href})`; } else out += text;
            continue;
        }
        const inner = inline(n.children ?? [], st);
        if (!inner.trim()) { out += inner; continue; }
        const lead = /^\s*/.exec(inner)![0];
        const trail = /\s*$/.exec(inner)![0];
        const core = inner.trim();
        if (name === "strong" || name === "b") out += `${lead}**${core}**${trail}`;
        else if (name === "em" || name === "i") out += `${lead}*${core}*${trail}`;
        else if (name === "code" || name === "kbd" || name === "samp") out += `${lead}\`${DomUtils.textContent(n).replace(/`/g, "'").trim()}\`${trail}`;
        else if (name === "s" || name === "strike" || name === "del") out += `${lead}~~${core}~~${trail}`;
        else out += inner;
    }
    return out;
}

const INLINE_TAGS = new Set(["a", "span", "strong", "b", "em", "i", "code", "kbd", "samp", "s", "strike", "del", "u", "small", "sub", "sup", "mark", "abbr", "cite", "time", "label", "font", "br", "img"]);

/** A table cell as one line of inline markdown. */
function cellText(cell: Node, st: St): string {
    const t = inline(cell.children ?? [], { ...st, depth: st.depth + 1 });
    const flat = t.replace(/\s*\n\s*/g, " ").replace(/ {2,}/g, " ").replace(/\|/g, "\\|").trim();
    // block children (paragraphs, lists) inside a cell are flattened by `inline` since it only looks at inline content; take their text too
    if (flat) return flat;
    return esc(textOf(cell)).replace(/\|/g, "\\|");
}

function renderTable(table: Node, st: St): string {
    const rows: Node[] = DomUtils.findAll((n: Node) => isTag(n) && n.name === "tr", table.children ?? []).filter((tr: Node) => {
        // skip rows of tables nested inside a cell of this table
        let p = tr.parent;
        while (p && p !== table) { if (isTag(p) && p.name === "table") return false; p = p.parent; }
        return true;
    });
    const grid: string[][] = [];
    for (const tr of rows) {
        const cells = (tr.children ?? []).filter((c: Node) => isTag(c) && (c.name === "td" || c.name === "th"));
        const row: string[] = [];
        for (const c of cells) {
            row.push(cellText(c, st));
            const span = Math.min(Math.max(parseInt(attr(c, "colspan"), 10) || 1, 1), 20);
            for (let i = 1; i < span; i++) row.push("");
        }
        if (row.some((x) => x !== "")) grid.push(row);
    }
    if (grid.length === 0) return "";
    st.c.tables++;
    const width = Math.min(Math.max(...grid.map((r) => r.length)), 30);
    const fit = (r: string[]) => Array.from({ length: width }, (_, i) => r[i] ?? "");
    const line = (r: string[]) => `| ${fit(r).map((c) => c || " ").join(" | ")} |`;
    return [line(grid[0]!), `| ${Array(width).fill("---").join(" | ")} |`, ...grid.slice(1).map(line)].join("\n");
}

function renderList(list: Node, st: St, indent: string): string {
    const ordered = String(list.name).toLowerCase() === "ol";
    let n = Math.max(parseInt(attr(list, "start"), 10) || 1, 1);
    const lines: string[] = [];
    for (const li of (list.children ?? []).filter((c: Node) => isTag(c) && c.name === "li")) {
        const marker = ordered ? `${n++}. ` : "- ";
        const inlineParts: Node[] = [];
        const nested: string[] = [];
        for (const c of li.children ?? []) {
            if (isTag(c) && (c.name === "ul" || c.name === "ol")) nested.push(renderList(c, { ...st, depth: st.depth + 1 }, indent + (ordered ? "   " : "  ")));
            else if (isTag(c) && (c.name === "p" || c.name === "div")) inlineParts.push(...(c.children ?? []), { type: "text", data: " " });
            else inlineParts.push(c);
        }
        const text = inline(inlineParts, st).replace(/\s*\n\s*/g, " ").trim();
        if (text || nested.length) lines.push(`${indent}${marker}${text}`);
        for (const nl of nested) if (nl) lines.push(nl);
    }
    return lines.join("\n");
}

function blocks(nodes: Node[], st: St, out: string[]) {
    if (st.depth > MAX_DEPTH) return;
    let run: Node[] = [];
    const flush = () => {
        if (run.length === 0) return;
        const t = inline(run, st).replace(/[ \t]+\n/g, "\n").trim();
        if (t) out.push(t);
        run = [];
    };
    for (const n of nodes) {
        if (n.type === "text") { run.push(n); continue; }
        if (!isTag(n)) continue;
        const name = String(n.name).toLowerCase();
        if (SKIP_TAGS.has(name)) continue;
        if (INLINE_TAGS.has(name)) { run.push(n); continue; }
        flush();
        if (/^h[1-6]$/.test(name)) {
            const t = inline(n.children ?? [], st).replace(/\s*\n\s*/g, " ").trim();
            if (t) out.push(`${"#".repeat(Number(name[1]))} ${t}`);
        } else if (name === "ul" || name === "ol") {
            const t = renderList(n, st, "");
            if (t) out.push(t);
        } else if (name === "table") {
            const t = renderTable(n, st);
            if (t) out.push(t);
        } else if (name === "pre") {
            const code = DomUtils.textContent(n).replace(/\r/g, "").replace(/\s+$/, "");
            if (code.trim()) out.push("```\n" + code.replace(/```/g, "'''") + "\n```");
        } else if (name === "blockquote") {
            const inner: string[] = [];
            blocks(n.children ?? [], { ...st, depth: st.depth + 1 }, inner);
            const t = inner.join("\n\n");
            if (t) out.push(t.split("\n").map((l) => `> ${l}`.trimEnd()).join("\n"));
        } else if (name === "hr") {
            out.push("---");
        } else {
            blocks(n.children ?? [], { ...st, depth: st.depth + 1 }, out);
        }
    }
    flush();
}

export function htmlToMarkdown(html: string, opts: { mainOnly?: boolean; baseUrl?: string } = {}): HtmlConversion {
    const dom = parseDocument(String(html ?? ""), { decodeEntities: true, lowerCaseTags: true });
    let title: string | null = null;
    const t = DomUtils.findOne((n: Node) => isTag(n) && n.name === "title", dom.children as Node[]);
    if (t) title = textOf(t).slice(0, 200) || null;
    if (!title) {
        const og = DomUtils.findOne((n: Node) => isTag(n) && n.name === "meta" && attr(n, "property") === "og:title", dom.children as Node[]);
        if (og) title = attr(og, "content").trim().slice(0, 200) || null;
    }
    const root: Node = opts.mainOnly ? pickMain(dom) : dom;
    if (!title) {
        const h1 = DomUtils.findOne((n: Node) => isTag(n) && n.name === "h1", [root]);
        if (h1) title = textOf(h1).slice(0, 200) || null;
    }
    const st: St = { c: { images: 0, tables: 0, links: 0 }, base: opts.baseUrl, depth: 0 };
    const out: string[] = [];
    blocks(root === dom ? (dom.children as Node[]) : (root.name === "body" || root.name === "article" || root.name === "main" || root.name === "div" || root.name === "section" || root.name === "td" ? [root] : (root.children ?? [])), st, out);
    const markdown = out.join("\n\n").replace(/\n{3,}/g, "\n\n").trim();
    return { markdown, images: st.c.images, tables: st.c.tables, links: st.c.links, title };
}
