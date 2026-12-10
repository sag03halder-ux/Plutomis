import { describe, expect, it } from "vitest";
import { isLinkedInHost, safeExternalUrl, safeLinkedInUrl, safeWebsiteUrl } from "@/lib/safe-link";
import { postDisplayText } from "@/components/posts/post-model";

const SCRIPT_URLS = [
  "javascript:alert(1)",
  "javascript:alert(1)//https://www.linkedin.com/in/x",
  "javascript:fetch('//evil.example/'+document.cookie)//linkedin.com/in/x",
  "JavaScript:alert(1)",
  "JAVASCRIPT:alert(1)",
  "  javascript:alert(1)",
  "\njavascript:alert(1)",
  "java\tscript:alert(1)",
  "java\nscript:alert(1)",
  "java\rscript:alert(1)",
  "\u0001javascript:alert(1)",
  "data:text/html,<script>alert(1)</script>",
  "DATA:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
  "vbscript:msgbox(1)",
  "VBScript:msgbox(1)",
  "file:///etc/passwd",
  "ftp://example.com/x",
  "mailto:a@b.co",
  "//evil.example/x",
  "/relative/path",
  "https:alert(1)",
  "https:/evil.example",
  "https://",
  "ht\ntps://example.com",
  "",
  "   ",
];

describe("safeExternalUrl", () => {
  it("keeps absolute http and https URLs as they are (trimmed)", () => {
    expect(safeExternalUrl("https://example.com/a?b=1#c")).toBe("https://example.com/a?b=1#c");
    expect(safeExternalUrl("http://example.com")).toBe("http://example.com");
    expect(safeExternalUrl("HTTPS://Example.com/X")).toBe("HTTPS://Example.com/X");
    expect(safeExternalUrl("  https://example.com/x  ")).toBe("https://example.com/x");
  });

  it("rejects script, data and other non-web URLs, whatever the case or whitespace", () => {
    for (const bad of SCRIPT_URLS) expect(safeExternalUrl(bad), JSON.stringify(bad)).toBeNull();
  });

  it("rejects URLs with control characters a browser would silently drop", () => {
    expect(safeExternalUrl("https://example.com/\u0000")).toBeNull();
    expect(safeExternalUrl("https://exa\tmple.com/")).toBeNull();
    expect(safeExternalUrl("https://example.com/a\nb")).toBeNull();
  });

  it("returns null for anything that is not a string", () => {
    expect(safeExternalUrl(null)).toBeNull();
    expect(safeExternalUrl(undefined)).toBeNull();
    expect(safeExternalUrl(42)).toBeNull();
    expect(safeExternalUrl({ href: "https://example.com" })).toBeNull();
  });
});

describe("safeLinkedInUrl", () => {
  it("keeps http(s) URLs on linkedin.com and its subdomains", () => {
    expect(safeLinkedInUrl("https://www.linkedin.com/in/jane")).toBe("https://www.linkedin.com/in/jane");
    expect(safeLinkedInUrl("https://linkedin.com/in/jane")).toBe("https://linkedin.com/in/jane");
    expect(safeLinkedInUrl("http://in.linkedin.com/in/jane")).toBe("http://in.linkedin.com/in/jane");
    expect(safeLinkedInUrl("https://WWW.LINKEDIN.COM/sales/lead/ACw,NAME_SEARCH,x")).toBe("https://WWW.LINKEDIN.COM/sales/lead/ACw,NAME_SEARCH,x");
    expect(safeLinkedInUrl("https://www.linkedin.com/feed/update/urn:li:activity:1/")).toBe("https://www.linkedin.com/feed/update/urn:li:activity:1/");
  });

  it("adds https to a bare linkedin.com address (older CSV imports stored them that way)", () => {
    expect(safeLinkedInUrl("www.linkedin.com/in/jane")).toBe("https://www.linkedin.com/in/jane");
    expect(safeLinkedInUrl(" linkedin.com/in/jane ")).toBe("https://linkedin.com/in/jane");
    expect(safeLinkedInUrl("linkedin.com.evil.example/in/jane")).toBeNull();
    expect(safeLinkedInUrl("evil-linkedin.com/in/jane")).toBeNull();
  });

  it("rejects script URLs, including ones that mention linkedin.com", () => {
    for (const bad of SCRIPT_URLS) expect(safeLinkedInUrl(bad), JSON.stringify(bad)).toBeNull();
    expect(safeLinkedInUrl("javascript://www.linkedin.com/%0Aalert(1)")).toBeNull();
  });

  it("rejects other hosts, including look-alikes", () => {
    for (const bad of [
      "https://example.com/in/jane",
      "https://evil.example/?next=https://www.linkedin.com/in/jane",
      "https://linkedin.com.evil.example/in/jane",
      "https://notlinkedin.com/in/jane",
      "https://www.linkedin.com@evil.example/in/jane",
      "https://evil.example\\@www.linkedin.com/in/jane",
      "https://lnkd.in/abc",
    ]) {
      expect(safeLinkedInUrl(bad), bad).toBeNull();
    }
  });
});

describe("isLinkedInHost", () => {
  it("matches linkedin.com and subdomains only", () => {
    expect(isLinkedInHost("linkedin.com")).toBe(true);
    expect(isLinkedInHost("www.linkedin.com")).toBe(true);
    expect(isLinkedInHost("WWW.LinkedIn.com.")).toBe(true);
    expect(isLinkedInHost("evillinkedin.com")).toBe(false);
    expect(isLinkedInHost("linkedin.com.evil.example")).toBe(false);
  });
});

describe("safeWebsiteUrl", () => {
  it("adds https to a bare domain and keeps full URLs", () => {
    expect(safeWebsiteUrl("acme.com")).toBe("https://acme.com");
    expect(safeWebsiteUrl("www.acme.co.in/about")).toBe("https://www.acme.co.in/about");
    expect(safeWebsiteUrl("http://acme.com")).toBe("http://acme.com");
  });

  it("never turns a script URL or a non-domain into a link", () => {
    for (const bad of SCRIPT_URLS) expect(safeWebsiteUrl(bad), JSON.stringify(bad)).toBeNull();
    expect(safeWebsiteUrl("localhost")).toBeNull();
    expect(safeWebsiteUrl("not a website")).toBeNull();
  });
});

describe("postDisplayText", () => {
  it("leaves plain text as it is, line breaks included", () => {
    expect(postDisplayText("Line one\n\nLine two <3")).toBe("Line one\n\nLine two <3");
    expect(postDisplayText(null)).toBe("");
  });

  it("turns editor HTML into text with paragraph breaks", () => {
    expect(postDisplayText("<p>Hello &amp; welcome</p><p>Second<br>line</p>")).toBe("Hello & welcome\n\nSecond\nline");
  });

  it("drops markup instead of keeping anything that could run", () => {
    const out = postDisplayText('<p>Hi</p><img src=x onerror="alert(1)"><script>alert(2)</script>');
    expect(out).not.toMatch(/<img|<script|onerror=/i);
    expect(out.startsWith("Hi")).toBe(true);
  });

  it("decodes text a caller escaped for the old HTML preview", () => {
    expect(postDisplayText("Don&#039;t miss Q&amp;A &lt;3")).toBe("Don't miss Q&A <3");
    expect(postDisplayText("&lt;script&gt;alert(1)&lt;/script&gt;")).toBe("<script>alert(1)</script>");
  });

  it("keeps editor lists and headings on their own lines", () => {
    expect(postDisplayText("<h2>Title</h2><p>Intro</p><ul><li><p>One</p></li><li><p>Two</p></li></ul><p>End</p>"))
      .toBe("Title\n\nIntro\n\n• One\n• Two\n\nEnd");
  });

  it("decoded entities stay text: &lt;script&gt; becomes the characters, rendered by React as text", () => {
    expect(postDisplayText("<p>&lt;b&gt;bold&lt;/b&gt;</p>")).toBe("<b>bold</b>");
  });
});
