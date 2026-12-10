import { describe, expect, it } from "vitest";
import { DECK_ACCEPT, EXPIRY_OPTIONS, buildDeckDraft, deckFileProblem, deckLinkUrl, formatBytes, hasDash, viewsText } from "@/lib/raise-deck";

const PDF = "application/pdf";
const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const f = (name: string, type: string, size = 1000) => ({ name, type, size });

describe("deckFileProblem", () => {
  it("accepts a pdf and a pptx", () => {
    expect(deckFileProblem(f("Deck.pdf", PDF), 50)).toBeNull();
    expect(deckFileProblem(f("Deck.PPTX", PPTX), 50)).toBeNull();
  });
  it("accepts an unknown or octet-stream type when the extension is right (the server checks the bytes)", () => {
    expect(deckFileProblem(f("d.pptx", ""), 50)).toBeNull();
    expect(deckFileProblem(f("d.pptx", "application/octet-stream"), 50)).toBeNull();
  });
  it("refuses other extensions with one plain sentence", () => {
    for (const n of ["d.docx", "d.key", "d.png", "d.html", "d", "d.pdf.exe"]) expect(deckFileProblem(f(n, PDF), 50), n).toBe("Upload your deck as a PDF or a PowerPoint (.pptx) file.");
  });
  it("refuses a type that does not fit the extension, an empty file and a file over the limit", () => {
    expect(deckFileProblem(f("d.pdf", "text/html"), 50)).toMatch(/text\/html/);
    expect(deckFileProblem(f("d.pdf", PPTX), 50)).toMatch(/not a PDF file/);
    expect(deckFileProblem(f("d.pdf", PDF, 0), 50)).toBe("This file is empty.");
    expect(deckFileProblem(f("d.pdf", PDF, 50 * 1024 * 1024 + 1), 50)).toBe("This file is larger than 50 MB.");
    expect(deckFileProblem(f("d.pdf", PDF, 50 * 1024 * 1024), 50)).toBeNull();
  });
  it("the file picker offers exactly pdf and pptx", () => {
    expect(DECK_ACCEPT.split(",")).toEqual([".pdf", ".pptx", PDF, PPTX]);
  });
});

describe("display helpers", () => {
  it("sizes", () => {
    expect(formatBytes(500)).toBe("500 B");
    expect(formatBytes(2048)).toBe("2 KB");
    expect(formatBytes(2.5 * 1024 * 1024)).toBe("2.5 MB");
    expect(formatBytes(30 * 1024 * 1024)).toBe("30 MB");
    expect(formatBytes(-1)).toBe("");
  });
  it("the link address is the app origin plus the path, with no double slash", () => {
    expect(deckLinkUrl("https://app.plutomis.com/", { path: "/deck/abc" })).toBe("https://app.plutomis.com/deck/abc");
    expect(deckLinkUrl("https://x.test", { path: "/deck/abc" })).toBe("https://x.test/deck/abc");
  });
  it("views and expiry choices", () => {
    expect(viewsText(0)).toBe("0 views");
    expect(viewsText(1)).toBe("1 view");
    expect(viewsText(5)).toBe("5 views");
    expect(EXPIRY_OPTIONS.map((o) => o.days)).toEqual([null, 7, 30, 90]);
  });
});

describe("buildDeckDraft", () => {
  const url = "https://app.plutomis.com/deck/abc";
  it("the email has a subject and carries the link", () => {
    const d = buildDeckDraft("email", url);
    expect(d.subject).toBe("Our pitch deck");
    expect(d.body).toContain(url);
    expect(d.body.split("\n")[0]).toBe("Hi,");
  });
  it("the LinkedIn message has no subject and carries the link", () => {
    const d = buildDeckDraft("linkedin", url);
    expect(d.subject).toBeNull();
    expect(d.body).toContain(url);
  });
  it("never uses an em or en dash, a placeholder in brackets, or a pronoun for anyone", () => {
    for (const ch of ["email", "linkedin"] as const) {
      const d = buildDeckDraft(ch, url);
      const all = `${d.subject ?? ""}\n${d.body}`;
      expect(hasDash(all)).toBe(false);
      expect(all).not.toMatch(/[\[\]{}<>]/);
      expect(all).not.toMatch(/\b(he|she|his|her|him)\b/i);
    }
    expect(hasDash("a — b")).toBe(true);
    expect(hasDash("a – b")).toBe(true);
  });
});
