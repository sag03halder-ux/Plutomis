import { describe, expect, it } from "vitest";
import { stripArticleBoilerplate } from "../services/trends/utils/text-cleaner.js";

/**
 * The cleaner feeds the trend analyzer (8,000 chars per article) and the stored trend summary. It must drop widget and menu
 * lines and keep every real sentence, including sentences that merely contain "like", "likely", "research", "save", "fire",
 * "boost", "search", "subscribe" or "log in".
 */
const PARAGRAPHS = [
    "Most teams will likely adopt agents this year, and the research behind that claim is solid.",
    "We like small pilots. Research from three universities shows that pilots save weeks of rework.",
    "A fire drill for your pipeline is cheap, and it can boost confidence before launch day.",
    "Search engines now rank answers, so a team that does not log in to its own analytics is guessing.",
    "Readers who subscribe to several newsletters tend to skim; likewise, savings compound over time.",
    "Home buyers, Logistics firms and Likewise partners all reported the same pattern in the survey.",
];

const multiLine = PARAGRAPHS.join("\n\n");
const singleLine = PARAGRAPHS.join(" ");

describe("stripArticleBoilerplate keeps real text", () => {
    it("keeps every paragraph of a multi-line text whole", () => {
        const out = stripArticleBoilerplate(multiLine);
        for (const p of PARAGRAPHS) expect(out).toContain(p);
    });

    it("keeps a single-line body whole (nothing after the first 'likely' is deleted)", () => {
        const out = stripArticleBoilerplate(singleLine);
        expect(out).toBe(singleLine);
    });

    it("keeps real text inside HTML paragraphs that start with a boilerplate-looking word", () => {
        const html = [
            "<p>Likely candidates are the teams that already track results.</p>",
            "<p>Search is the first place buyers go, and Subscribe buttons rarely help.</p>",
            "<p>Save the date for the review; Fire safety audits are also due.</p>",
            "<p>Like many founders, she tested the offer on ten people first.</p>",
        ].join("\n");
        const out = stripArticleBoilerplate(html);
        expect(out).toContain("Likely candidates are the teams that already track results.");
        expect(out).toContain("Search is the first place buyers go, and Subscribe buttons rarely help.");
        expect(out).toContain("Save the date for the review; Fire safety audits are also due.");
        expect(out).toContain("Like many founders, she tested the offer on ten people first.");
    });

    it("keeps at least 99% of a long article that has no boilerplate (multi-line and single-line)", () => {
        const long = Array.from({ length: 40 }, (_, i) => `${PARAGRAPHS[i % PARAGRAPHS.length]} Point ${i}.`);
        const collapsed = (s: string) => s.replace(/\s+/g, " ").trim();
        const multi = long.join("\n\n");
        const single = long.join(" ");
        expect(stripArticleBoilerplate(multi).length / collapsed(multi).length).toBeGreaterThan(0.99);
        expect(stripArticleBoilerplate(single).length / collapsed(single).length).toBeGreaterThan(0.99);
    });
});

describe("stripArticleBoilerplate still removes genuine boilerplate", () => {
    it("drops a dev.to style header and footer made of widget lines", () => {
        const text = [
            "Navigation menu",
            "Search",
            "Log in",
            "Create account",
            "Like Unicorn Exploding Head Raised Hands Fire 12 reactions",
            "Real article sentence one is here and it has the research we want.",
            "Save",
            "Boost",
            "Like · Comment · Share",
            "Jump to Comments",
            "More from Acme Engineering Blog",
            "Share to Twitter",
            "Real article sentence two is likely the closing argument.",
            "DEV Community",
        ].join("\n");
        const out = stripArticleBoilerplate(text);
        expect(out).toBe("Real article sentence one is here and it has the research we want. Real article sentence two is likely the closing argument.");
    });

    it("drops widget text that sits in its own HTML elements", () => {
        const html = "<button>Like</button><button>Save</button><span>Subscribe</span><p>The real point is made here.</p><a>Log in</a>";
        expect(stripArticleBoilerplate(html)).toBe("The real point is made here.");
    });

    it("drops the share and subscribe phrases but not the sentence they sit next to", () => {
        const out = stripArticleBoilerplate("Teams ship faster with small batches. Share to LinkedIn Copy link Skip to content Powered by Algolia");
        expect(out).toBe("Teams ship faster with small batches.");
    });

    it("still removes script, style, nav and comment blocks", () => {
        const html = "<nav>Home | Pricing</nav><script>var like = 1;</script><style>.a{}</style><!-- like --><p>Body text stays.</p>";
        expect(stripArticleBoilerplate(html)).toBe("Body text stays.");
    });

    it("decodes entities and collapses whitespace as before", () => {
        expect(stripArticleBoilerplate("<p>Fish &amp; chips\n\n  are   cheap</p>")).toBe("Fish & chips are cheap");
    });
});
