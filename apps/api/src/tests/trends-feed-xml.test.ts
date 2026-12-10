/** Custom feed entries (utils/feed-xml.ts): the shapes the old regular expressions missed (2026-11-24: about 80 valid feeds came back empty). */
import { describe, expect, it } from "vitest";
import { parseFeedEntries } from "../services/trends/utils/feed-xml.js";

describe("custom feed entries", () => {
    it("Atom with attributes on the title (The Verge, CNET): title, alternate link, summary, id, date", () => {
        const xml = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry>
            <title type="html">Kagi launches &lt;b&gt;mail&lt;/b&gt; &amp; more</title>
            <link rel="replies" href="https://example.com/a/comments"/><link rel="alternate" type="text/html" href="https://example.com/a"/>
            <id>tag:example.com,2026:1</id><published>2026-11-24T08:00:00Z</published>
            <summary type="html">&lt;p&gt;Short &amp;amp; sweet&lt;/p&gt;</summary></entry></feed>`;
        expect(parseFeedEntries(xml, 10)).toEqual([{ title: "Kagi launches mail & more", link: "https://example.com/a", description: "Short & sweet", guid: "tag:example.com,2026:1", pubDate: "2026-11-24T08:00:00Z" }]);
    });

    it("RSS with CDATA titles and descriptions (BBC) and a guid that is not a link", () => {
        const xml = `<rss version="2.0"><channel><item><title><![CDATA[Cheers & applause at Nvidia]]></title>
            <description><![CDATA[<p>Jensen Huang <b>returns</b></p>]]></description><link>https://bbc.co.uk/x?a=1&amp;b=2</link>
            <guid isPermaLink="false">bbc-123</guid><pubDate>Mon, 24 Nov 2026 08:00:00 GMT</pubDate></item></channel></rss>`;
        expect(parseFeedEntries(xml, 10)).toEqual([{ title: "Cheers & applause at Nvidia", link: "https://bbc.co.uk/x?a=1&b=2", description: "Jensen Huang returns", guid: "bbc-123", pubDate: "Mon, 24 Nov 2026 08:00:00 GMT" }]);
    });

    it("an item with only a permalink guid takes it as the link; a non-permalink guid is never a link", () => {
        const xml = `<rss><channel><item><title>A</title><guid>https://ex.com/a</guid></item><item><title>B</title><guid isPermaLink="false">id-b</guid></item></channel></rss>`;
        const [a, b] = parseFeedEntries(xml, 10);
        expect(a!.link).toBe("https://ex.com/a");
        expect(b!.link).toBeUndefined();
    });

    it("RSS 1.0 (RDF) with dc:date, numeric entities, and the limit", () => {
        const items = Array.from({ length: 5 }, (_, i) => `<item rdf:about="https://ex.com/${i}"><title>Caf&#233; &#x2014; ${i}</title><link>https://ex.com/${i}</link><dc:date>2026-11-2${i}</dc:date></item>`).join("");
        const xml = `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:dc="http://purl.org/dc/elements/1.1/">${items}</rdf:RDF>`;
        const got = parseFeedEntries(xml, 3);
        expect(got).toHaveLength(3);
        expect(got[0]).toMatchObject({ title: "Café — 0", link: "https://ex.com/0", pubDate: "2026-11-20" });
    });

    it("one entry (not an array), and content:encoded when there is no description", () => {
        const xml = `<rss><channel><item><title>Solo</title><link>https://ex.com/s</link><content:encoded><![CDATA[<p>Body</p>]]></content:encoded></item></channel></rss>`;
        expect(parseFeedEntries(xml, 10)).toEqual([{ title: "Solo", link: "https://ex.com/s", description: "Body", guid: undefined, pubDate: undefined }]);
    });

    it("an HTML page, an empty body or broken XML gives no entries instead of throwing", () => {
        expect(parseFeedEntries("<html><body><h1>Not a feed</h1></body></html>", 10)).toEqual([]);
        expect(parseFeedEntries("", 10)).toEqual([]);
        expect(parseFeedEntries("<rss><channel><item><title>x</title>", 10)).toEqual(expect.any(Array));
    });
});
