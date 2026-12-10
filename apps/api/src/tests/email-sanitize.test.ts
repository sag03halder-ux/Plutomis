import { describe, expect, it } from "vitest";
import { filterStyle, htmlToPlainText, safeHref, sanitizeEmailHtml } from "../lib/email-sanitize.js";

const clean = (h: string) => sanitizeEmailHtml(h).html;

describe("email HTML sanitiser", () => {
    it("removes scripts with their content, in every spelling", () => {
        for (const html of [
            `<p>hi</p><script>alert(1)</script>`,
            `<SCRIPT SRC=//evil.test/x.js></SCRIPT><p>hi</p>`,
            `<p>hi</p><scr<script>ipt>alert(1)</scr</script>ipt>`,
            `<svg><script>alert(1)</script></svg><p>hi</p>`,
            `<noscript><img src=x onerror=alert(1)></noscript><p>hi</p>`,
            `<p>hi</p><iframe src="javascript:alert(1)"></iframe>`,
            `<object data="x.swf"></object><embed src="x.swf"><p>hi</p>`,
            `<form action="https://evil.test"><input name=pw></form><p>hi</p>`,
        ]) {
            const out = clean(html);
            expect(out).not.toMatch(/<script|<svg|<iframe|<object|<embed|<form|<input/i);
            expect(out).toContain("hi");
        }
    });

    it("drops every event handler and unknown attribute", () => {
        const out = clean(`<p onclick="x()" onmouseover=y() id=a class=b data-x=1 style="color:red" title="t">x</p><img src="data:image/png;base64,AAAA" onerror="alert(1)" alt="a">`);
        expect(out).not.toMatch(/onclick|onmouseover|onerror|id=|class=|data-x/i);
        expect(out).toContain('title="t"');
        expect(out).toContain("color:red");
    });

    it("keeps only safe link schemes, adds rel and target, and sees through obfuscation", () => {
        expect(clean(`<a href="https://ok.test/a?b=1&c=2">x</a>`)).toContain('href="https://ok.test/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer nofollow"');
        expect(clean(`<a href="mailto:a@b.co">x</a>`)).toContain('href="mailto:a@b.co"');
        for (const bad of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", " java\tscript:alert(1)", "java&#x09;script:alert(1)", "data:text/html,<script>alert(1)</script>", "vbscript:x", "file:///etc/passwd", "&#106;avascript:alert(1)"]) {
            const out = clean(`<a href="${bad}">x</a>`);
            expect(out).not.toMatch(/href=/);
            expect(out).toContain(">x</a>");
        }
        expect(safeHref("//evil.test/x")).toBeNull();
    });

    it("blocks remote images by default and keeps the address for an explicit load", () => {
        const r = sanitizeEmailHtml(`<p>a</p><img src="https://cdn.test/logo.png" width="120" height="40" alt="Logo"><img src="//cdn.test/b.png">`);
        expect(r.remoteImages).toBe(2);
        expect(r.html).not.toMatch(/\ssrc=/i);
        expect(r.html).toContain('data-blocked-src="https://cdn.test/logo.png"');
        expect(r.html).toContain('data-blocked-src="https://cdn.test/b.png"');
        expect(r.html).toContain('alt="Logo"');
    });

    it("removes tracking pixels entirely", () => {
        const r = sanitizeEmailHtml(
            `<p>x</p><img src="https://t.test/p.gif" width="1" height="1"><img src="https://t.test/q.gif" style="display:none"><img src="https://t.test/r.gif" width="0"><img src="https://t.test/s.gif" height="2">`,
        );
        expect(r.trackersRemoved).toBe(4);
        expect(r.remoteImages).toBe(0);
        expect(r.html).not.toContain("t.test");
    });

    it("keeps small base64 raster data images and drops everything else in data: and other schemes", () => {
        expect(clean(`<img src="data:image/png;base64,iVBORw0KGgo=">`)).toContain('src="data:image/png;base64,iVBORw0KGgo="');
        for (const bad of ["data:image/svg+xml;base64,PHN2Zz4=", "data:text/html;base64,PHNjcmlwdD4=", "data:image/png,<script>", "javascript:alert(1)", "relative/x.png", "file:///x.png"]) {
            expect(clean(`<img src="${bad}">`)).not.toContain("<img");
        }
        expect(clean(`<img src="data:image/png;base64,${"A".repeat(70_000)}">`)).not.toContain("<img");
        expect(clean(`<img src="cid:logo123">`)).toContain('data-cid="logo123"');
    });

    it("filters CSS property by property and rejects dangerous values", () => {
        expect(filterStyle("color: red; font-weight: bold; position: fixed; top: 0")).toBe("color:red;font-weight:bold");
        expect(filterStyle("background-color:#fff;width:100%;margin:0 auto")).toBe("background-color:#fff;width:100%;margin:0 auto");
        for (const bad of [
            "background: url(javascript:alert(1))",
            "color: expression(alert(1))",
            "width: 100px; behavior: url(x.htc)",
            "background-image: url('https://t.test/p.gif')",
            "color: \\72 ed",
            "color: red /* x */",
            "@import 'x.css'",
            "font-family: x; -moz-binding: url(x)",
            "color: </style><script>alert(1)</script>",
        ]) {
            expect(filterStyle(bad)).not.toMatch(/url|expression|javascript|import|binding|behavior|script|\\|\/\*/i);
        }
        const out = clean(`<div style="color:red;background:url(https://t.test/x.png)">x</div>`);
        expect(out).toBe("<div>x</div>"); // one dangerous declaration drops the whole attribute
        expect(out).not.toContain("t.test");
        expect(clean(`<style>body{background:url(https://t.test/x)}</style><p>x</p>`)).toBe("<p>x</p>");
    });

    it("drops comments, conditional comments and CDATA, and closes unbalanced markup", () => {
        const out = clean(`<!--[if mso]><script>alert(1)</script><![endif]--><p>a<b>bold<!-- c --></p><![CDATA[<script>x</script>]]>`);
        expect(out).not.toMatch(/<!--|script|CDATA|\]\]>/i);
        expect(out).toBe("<p>a<b>bold</b></p>");
    });

    it("escapes text and attribute values", () => {
        const out = clean(`<p title='"><script>alert(1)</script>'>&lt;b&gt; &amp; <</p>`);
        expect(out).not.toContain("<script");
        expect(out).toContain("&lt;b&gt; &amp;");
    });

    it("handles deep nesting and huge input without throwing", () => {
        const deep = "<div>".repeat(5000) + "x" + "</div>".repeat(5000);
        expect(() => clean(deep)).not.toThrow();
        const big = sanitizeEmailHtml("<p>x</p>".repeat(300_000));
        expect(big.truncated).toBe(true);
    });

    it("never lets an attribute break out: every tag in the output is from the allow-list", () => {
        const nasty = `<a href="x" onfocus=alert(1) autofocus>x</a><body onload=alert(1)><details open ontoggle=alert(1)><marquee onstart=alert(1)>m</marquee><math><mi xlink:href="javascript:alert(1)">x</mi></math><meta http-equiv=refresh content="0;url=javascript:alert(1)"><base href="https://evil.test/">`;
        const out = clean(nasty);
        expect(out).not.toMatch(/on\w+=|<body|<meta|<base|<math|<marquee|autofocus|javascript/i);
    });

    it("gives plain text for snippets", () => {
        expect(htmlToPlainText(`<p>Hello <b>there</b></p><script>x</script><p>Bye &amp; thanks</p>`)).toBe("Hello there\n\nBye & thanks");
    });
});
