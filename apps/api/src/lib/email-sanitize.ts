/**
 * Server-side sanitiser for the HTML of received email. The output is what is stored (the raw HTML is never kept) and what the
 * browser renders, inside a sandboxed iframe without scripts as a second line of defence.
 *
 * Built on a real tokenizer (htmlparser2), never on regular expressions over markup. The rules:
 *  - an allow-list of tags; everything else is removed and, for script-like tags (script, style, iframe, object, embed, form, svg, ...),
 *    removed together with its content; unknown tags lose the tag but keep the text;
 *  - an allow-list of attributes per tag; every `on*` handler, `id`, `class`, `srcset`, `background`, `action` is dropped;
 *  - links keep only http, https, mailto and tel, are made `rel="noopener noreferrer nofollow"` and open in a new tab;
 *  - images: remote (http/https) images are BLOCKED by default: `src` is removed and the address is kept in `data-blocked-src` so a person
 *    can choose "load images" for one message; tracking pixels (1x1, 0 sized, hidden) are removed altogether; `cid:` images become
 *    placeholders; only small base64 png/jpeg/gif/webp `data:` images are kept (never svg, html or text);
 *  - `style` attributes are filtered property by property to a small safe list; any value with url(), expression, javascript, @import, a
 *    backslash escape, a comment or markup is dropped; `<style>` blocks are removed;
 *  - comments, CDATA, processing instructions and conditional comments are dropped; unbalanced markup is closed.
 *
 * `sanitizeEmailHtml(html)` returns { html, remoteImages, trackersRemoved, truncated }. `htmlToPlainText` gives the text for snippets.
 */
import { Parser } from "htmlparser2";

export const MAX_HTML_INPUT = 1_000_000;
const MAX_DEPTH = 64;
const MAX_DATA_URL = 60_000;

const ALLOWED_TAGS = new Set([
    "a", "abbr", "b", "blockquote", "br", "caption", "cite", "code", "col", "colgroup", "dd", "del", "div", "dl", "dt", "em",
    "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "img", "ins", "li", "mark", "ol", "p", "pre", "q", "s", "small", "span", "strike",
    "strong", "sub", "sup", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "u", "ul", "center", "font", "address", "article",
    "section", "header", "footer", "main", "figure", "figcaption", "details", "summary", "wbr", "big", "tt", "kbd", "samp", "var",
]);
/** Removed with everything inside them. */
const DROP_WITH_CONTENT = new Set([
    "script", "style", "iframe", "frame", "frameset", "object", "embed", "applet", "link", "meta", "base", "form", "input", "button",
    "select", "option", "optgroup", "textarea", "svg", "math", "noscript", "template", "head", "title", "audio", "video", "source",
    "track", "canvas", "map", "area", "dialog", "xml", "xmp", "plaintext", "noembed", "noframes", "portal", "slot", "datalist", "output",
    "label", "fieldset", "legend", "meter", "progress", "marquee", "bgsound", "param", "picture",
]);
const VOID_TAGS = new Set(["br", "hr", "img", "col", "wbr"]);
const BLOCK_TAGS = new Set(["address", "article", "blockquote", "br", "dd", "details", "div", "dl", "dt", "figcaption", "figure", "footer", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "li", "main", "ol", "p", "pre", "section", "table", "tr", "ul"]);

const GLOBAL_ATTRS = new Set(["title", "dir", "lang", "align", "valign"]);
const TAG_ATTRS: Record<string, Set<string>> = {
    a: new Set(["href"]),
    img: new Set(["src", "alt", "width", "height"]),
    td: new Set(["colspan", "rowspan", "width", "height", "bgcolor", "nowrap"]),
    th: new Set(["colspan", "rowspan", "width", "height", "bgcolor", "nowrap", "scope"]),
    table: new Set(["width", "height", "border", "cellpadding", "cellspacing", "bgcolor"]),
    tr: new Set(["bgcolor", "height"]),
    col: new Set(["span", "width"]),
    colgroup: new Set(["span", "width"]),
    font: new Set(["color", "size", "face"]),
    ol: new Set(["start", "type"]),
    ul: new Set(["type"]),
    li: new Set(["value"]),
    blockquote: new Set(["cite"]),
};

const SAFE_SCHEMES = new Set(["http", "https", "mailto", "tel"]);
const SAFE_DATA_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$/i;

/** Properties allowed in a style attribute, each with the shape its value must have. */
const COLOR = /^(?:#[0-9a-f]{3,8}|rgba?\(\s*\d{1,3}\s*(?:,\s*\d{1,3}\s*){2}(?:,\s*(?:0|1|0?\.\d+)\s*)?\)|[a-z]{3,20}|transparent|inherit)$/i;
const LENGTH = /^(?:0|-?\d{1,4}(?:\.\d{1,3})?(?:px|pt|em|rem|%|ex|cm|mm|in)?|auto|inherit|normal|thin|medium|thick)$/i;
const LENGTHS = new RegExp(`^(?:${LENGTH.source.slice(1, -1)})(?:\\s+(?:${LENGTH.source.slice(1, -1)})){0,3}$`, "i");
const WORDS = (...words: string[]) => new RegExp(`^(?:${words.join("|")})$`, "i");
const STYLE_PROPS: Record<string, RegExp> = {
    color: COLOR,
    "background-color": COLOR,
    "font-size": LENGTH,
    "font-weight": /^(?:normal|bold|bolder|lighter|[1-9]00)$/i,
    "font-style": WORDS("normal", "italic", "oblique"),
    "font-family": /^[a-z0-9 ,'"_-]{1,120}$/i,
    "text-align": WORDS("left", "right", "center", "justify", "start", "end"),
    "text-decoration": WORDS("none", "underline", "line-through", "overline"),
    "text-transform": WORDS("none", "uppercase", "lowercase", "capitalize"),
    "text-indent": LENGTH,
    "line-height": LENGTH,
    "letter-spacing": LENGTH,
    "vertical-align": WORDS("top", "middle", "bottom", "baseline", "sub", "super", "text-top", "text-bottom"),
    "white-space": WORDS("normal", "nowrap", "pre", "pre-wrap", "pre-line"),
    "word-break": WORDS("normal", "break-all", "break-word", "keep-all"),
    width: LENGTH,
    height: LENGTH,
    "max-width": LENGTH,
    "min-width": LENGTH,
    "max-height": LENGTH,
    "min-height": LENGTH,
    margin: LENGTHS,
    "margin-top": LENGTH,
    "margin-right": LENGTH,
    "margin-bottom": LENGTH,
    "margin-left": LENGTH,
    padding: LENGTHS,
    "padding-top": LENGTH,
    "padding-right": LENGTH,
    "padding-bottom": LENGTH,
    "padding-left": LENGTH,
    border: /^(?:none|0|[a-z0-9#(),.% -]{1,60})$/i,
    "border-top": /^(?:none|0|[a-z0-9#(),.% -]{1,60})$/i,
    "border-right": /^(?:none|0|[a-z0-9#(),.% -]{1,60})$/i,
    "border-bottom": /^(?:none|0|[a-z0-9#(),.% -]{1,60})$/i,
    "border-left": /^(?:none|0|[a-z0-9#(),.% -]{1,60})$/i,
    "border-color": COLOR,
    "border-width": LENGTHS,
    "border-style": WORDS("none", "solid", "dashed", "dotted", "double"),
    "border-collapse": WORDS("collapse", "separate"),
    "border-radius": LENGTHS,
    "list-style-type": WORDS("none", "disc", "circle", "square", "decimal", "lower-alpha", "upper-alpha", "lower-roman", "upper-roman"),
    display: WORDS("block", "inline", "inline-block", "table", "table-cell", "table-row", "none"),
};

const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\ufeff\s]+/g, "");

/** The scheme of a URL after browsers' own whitespace and control character stripping, or "" for a relative one. */
function schemeOf(url: string): string {
    const m = /^([a-z][a-z0-9+.-]*):/i.exec(clean(url));
    return m ? m[1]!.toLowerCase() : "";
}

export function safeHref(raw: string): string | null {
    const url = String(raw ?? "").trim();
    if (!url || url.length > 2000) return null;
    const scheme = schemeOf(url);
    if (!scheme) return url.startsWith("#") ? url : null; // relative links mean nothing in a stored message
    return SAFE_SCHEMES.has(scheme) ? url : null;
}

export function filterStyle(raw: string): string {
    const text = String(raw ?? "");
    if (text.length > 2000 || /[\\<>]|\/\*|\*\/|url\s*\(|expression|javascript|vbscript|@import|behavior|binding|-moz-|-webkit-/i.test(text)) return "";
    const out: string[] = [];
    for (const decl of text.split(";")) {
        const i = decl.indexOf(":");
        if (i < 1) continue;
        const prop = decl.slice(0, i).trim().toLowerCase();
        const value = decl.slice(i + 1).replace(/\s*!important\s*$/i, "").trim();
        const rule = STYLE_PROPS[prop];
        if (rule && value && rule.test(value)) out.push(`${prop}:${value}`);
    }
    return out.join(";");
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

function sizeOf(v: string | undefined): number | null {
    if (v === undefined) return null;
    const m = /^\s*(\d{1,5})(?:px)?\s*$/.exec(v);
    return m ? Number(m[1]) : null;
}

/** width / height in the style attribute, in px, when given as one. */
function styleSize(style: string, prop: "width" | "height"): number | null {
    const m = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*(\\d{1,5})(?:px)?\\s*(?:;|$)`, "i").exec(style);
    return m ? Number(m[1]) : null;
}

export type SanitizedEmailHtml = { html: string; remoteImages: number; trackersRemoved: number; truncated: boolean };

export function sanitizeEmailHtml(input: string | null | undefined): SanitizedEmailHtml {
    let source = String(input ?? "");
    let truncated = false;
    if (source.length > MAX_HTML_INPUT) {
        source = source.slice(0, MAX_HTML_INPUT);
        truncated = true;
    }
    const out: string[] = [];
    const open: string[] = [];
    let skip = 0; // inside a dropped element: how many of its own tags are open
    let skipTag = "";
    let remoteImages = 0;
    let trackersRemoved = 0;

    const parser = new Parser(
        {
            onopentag(name, attrs) {
                const tag = name.toLowerCase();
                if (skip > 0) {
                    if (tag === skipTag && !VOID_TAGS.has(tag)) skip++;
                    return;
                }
                if (DROP_WITH_CONTENT.has(tag)) {
                    skip = 1;
                    skipTag = tag;
                    return;
                }
                if (!ALLOWED_TAGS.has(tag)) return; // the tag goes, its text stays
                if (open.length >= MAX_DEPTH && !VOID_TAGS.has(tag)) return;

                const allowed = TAG_ATTRS[tag];
                const style = attrs.style ? filterStyle(attrs.style) : "";
                const parts: string[] = [];

                if (tag === "img") {
                    const src = String(attrs.src ?? "").trim();
                    const w = sizeOf(attrs.width) ?? styleSize(style, "width");
                    const h = sizeOf(attrs.height) ?? styleSize(style, "height");
                    const hidden = /display\s*:\s*none/i.test(String(attrs.style ?? ""));
                    const scheme = schemeOf(src);
                    if (scheme === "http" || scheme === "https" || src.startsWith("//")) {
                        if (hidden || (w !== null && w <= 2) || (h !== null && h <= 2)) {
                            trackersRemoved++;
                            return;
                        }
                        remoteImages++;
                        parts.push(`data-blocked-src="${esc(src.startsWith("//") ? `https:${src}` : src)}"`);
                    } else if (scheme === "data") {
                        if (src.length > MAX_DATA_URL || !SAFE_DATA_IMAGE.test(src)) return;
                        parts.push(`src="${esc(src.replace(/\s+/g, ""))}"`);
                    } else if (scheme === "cid") {
                        parts.push(`data-cid="${esc(src.slice(4, 200))}"`);
                    } else {
                        return; // relative, javascript:, file: ... nothing to show
                    }
                    if (attrs.alt) parts.push(`alt="${esc(attrs.alt.slice(0, 300))}"`);
                    if (w !== null && w <= 2000) parts.push(`width="${w}"`);
                    if (h !== null && h <= 2000) parts.push(`height="${h}"`);
                    if (style) parts.push(`style="${esc(style)}"`);
                    if (attrs.title) parts.push(`title="${esc(attrs.title.slice(0, 300))}"`);
                    out.push(`<img ${parts.join(" ")}>`);
                    return;
                }

                for (const [rawKey, rawValue] of Object.entries(attrs)) {
                    const key = rawKey.toLowerCase();
                    if (key.startsWith("on") || key === "style") continue;
                    const value = String(rawValue ?? "");
                    if (key === "href" && tag === "a") {
                        const href = safeHref(value);
                        if (href) parts.push(`href="${esc(href)}"`, `target="_blank"`, `rel="noopener noreferrer nofollow"`);
                        continue;
                    }
                    if (key === "cite") continue;
                    if (!GLOBAL_ATTRS.has(key) && !allowed?.has(key)) continue;
                    if (key === "bgcolor" || key === "color") {
                        if (COLOR.test(value.trim())) parts.push(`${key}="${esc(value.trim())}"`);
                        continue;
                    }
                    if (key === "face") {
                        if (/^[a-z0-9 ,'_-]{1,80}$/i.test(value)) parts.push(`face="${esc(value)}"`);
                        continue;
                    }
                    if (value.length > 300) continue;
                    parts.push(`${key}="${esc(value)}"`);
                }
                if (style) parts.push(`style="${esc(style)}"`);
                out.push(`<${tag}${parts.length ? " " + parts.join(" ") : ""}>`);
                if (!VOID_TAGS.has(tag)) open.push(tag);
            },
            ontext(text) {
                if (skip > 0) return;
                out.push(esc(text));
            },
            onclosetag(name) {
                const tag = name.toLowerCase();
                if (skip > 0) {
                    if (tag === skipTag) skip--;
                    return;
                }
                const at = open.lastIndexOf(tag);
                if (at < 0) return;
                while (open.length > at) out.push(`</${open.pop()}>`);
            },
            // comments, CDATA and processing instructions are not handled, so they vanish
        },
        { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true, recognizeSelfClosing: false, xmlMode: false },
    );
    parser.write(source);
    parser.end();
    while (open.length > 0) out.push(`</${open.pop()}>`);
    return { html: out.join(""), remoteImages, trackersRemoved, truncated };
}

/** Readable text of an HTML string (the sanitised one or any other), block elements as line breaks. For snippets and search. */
export function htmlToPlainText(input: string | null | undefined, max = 200_000): string {
    const out: string[] = [];
    let skip = 0;
    let skipTag = "";
    const parser = new Parser(
        {
            onopentag(name) {
                const tag = name.toLowerCase();
                if (skip > 0) {
                    if (tag === skipTag && !VOID_TAGS.has(tag)) skip++;
                    return;
                }
                if (DROP_WITH_CONTENT.has(tag)) {
                    skip = 1;
                    skipTag = tag;
                    return;
                }
                if (BLOCK_TAGS.has(tag)) out.push("\n");
            },
            ontext(text) {
                if (skip === 0) out.push(text);
            },
            onclosetag(name) {
                const tag = name.toLowerCase();
                if (skip > 0) {
                    if (tag === skipTag) skip--;
                    return;
                }
                if (BLOCK_TAGS.has(tag)) out.push("\n");
            },
        },
        { decodeEntities: true },
    );
    parser.write(String(input ?? "").slice(0, MAX_HTML_INPUT));
    parser.end();
    return out.join("").replace(/[ \t ]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, max);
}
