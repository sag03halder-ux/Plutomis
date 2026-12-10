/**
 * Entries of an RSS 2.0, RSS 1.0 (RDF) or Atom feed, for the custom feeds a workspace adds and for Reddit's Atom feeds.
 *
 * Until 2026-11-24 these were read with regular expressions that found no title in about 80 valid feeds (The Verge, BBC, CNET, Stack
 * Overflow, hnrss): the tag pattern was built in a template string where "\s" silently became "s", so `<title type="html">` never
 * matched, and a CDATA title (`<title><![CDATA[...]]></title>`) was wiped by the tag stripper. An entry with no title is dropped, so the
 * whole feed came back empty. This uses the same XML parser and settings as the built-in feeds (system-feed-scraper.service.ts).
 */
import { XMLParser } from "fast-xml-parser";

export type FeedEntry = { title?: string; link?: string; description?: string; guid?: string; pubDate?: string };

const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    textNodeName: "#text",
    cdataPropName: "___cdata",
    alwaysCreateTextNode: false,
    parseAttributeValue: false,
    parseTagValue: false,
});

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
function decodeEntities(s: string): string {
    return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
        if (e[0] === "#") {
            const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
            return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
        }
        return ENTITIES[e.toLowerCase()] ?? m;
    });
}

/** Plain text of a node: a string, a CDATA section, a text node with attributes, or several parts. */
function textOf(val: unknown): string {
    if (val == null) return "";
    if (typeof val === "string" || typeof val === "number") return String(val);
    if (Array.isArray(val)) return val.map(textOf).filter(Boolean).join(" ");
    if (typeof val === "object") {
        const o = val as Record<string, unknown>;
        if (o.___cdata != null) return textOf(o.___cdata);
        if (o["#text"] != null) return textOf(o["#text"]);
    }
    return "";
}

/** Text with tags removed and entities decoded (titles and descriptions may carry escaped HTML). */
function clean(val: unknown): string | undefined {
    const raw = decodeEntities(textOf(val));
    const t = raw.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    return t ? decodeEntities(t) : undefined;
}

/** An Atom entry's page: the rel="alternate" link (or one with no rel), else the first href. RSS gives the text of <link>. */
function linkOf(val: unknown): string | undefined {
    const list = Array.isArray(val) ? val : val == null ? [] : [val];
    const href = (l: unknown) => (l && typeof l === "object" ? (l as Record<string, unknown>)["@_href"] : undefined);
    const alt = list.find((l) => href(l) && (!(l as any)["@_rel"] || (l as any)["@_rel"] === "alternate"));
    const chosen = alt ?? list.find((l) => href(l));
    if (chosen) return String(href(chosen)).trim() || undefined;
    for (const l of list) {
        const t = decodeEntities(textOf(l)).trim();
        if (t) return t;
    }
    return undefined;
}

/** A guid stands in for a missing <link> only when it is a permalink and a full http(s) address ("g5" is an id, not a page). */
function guidLink(guid: unknown): string | undefined {
    if (guid && typeof guid === "object" && (guid as Record<string, unknown>)["@_isPermaLink"] === "false") return undefined;
    const t = decodeEntities(textOf(guid)).trim();
    return /^https?:\/\//i.test(t) ? t : undefined;
}

export function parseFeedEntries(xml: string, limit: number): FeedEntry[] {
    let doc: any;
    try {
        doc = parser.parse(xml);
    } catch {
        return [];
    }
    if (!doc || typeof doc !== "object") return [];
    const atom = doc.feed?.entry;
    const rss = doc.rss?.channel?.item ?? doc["rdf:RDF"]?.item ?? doc.channel?.item;
    const raw = atom ?? rss;
    if (!raw) return [];
    const list = (Array.isArray(raw) ? raw : [raw]).filter((x: unknown) => x && typeof x === "object");
    return list.slice(0, Math.max(0, limit)).map((it: any) => ({
        title: clean(it.title),
        link: linkOf(it.link) ?? guidLink(it.guid),
        description: clean(it.description ?? it.summary ?? it["content:encoded"] ?? it.content),
        guid: decodeEntities(textOf(it.guid ?? it.id)).trim() || undefined,
        pubDate: decodeEntities(textOf(it.pubDate ?? it.published ?? it.updated ?? it["dc:date"])).trim() || undefined,
    }));
}
