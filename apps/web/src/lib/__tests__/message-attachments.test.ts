import { describe, expect, it } from "vitest";
import {
  CONNECTION_NOTE_NOTICE,
  DEFAULT_LIMITS,
  DELIVERABILITY_NOTE,
  EMAIL_TOO_BIG_NOTICE,
  deckTooBigForEmail,
  usageWarning,
  INMAIL_NOTICE,
  attachmentsFromTemplate,
  channelOf,
  contextOfTemplateType,
  formatBytes,
  limitsLine,
  refKey,
  refuseAddition,
  refuseDeck,
  totalBytes,
  typesLine,
  type AttachmentRef,
} from "../message-attachments";

const MB = 1024 * 1024;
const file = (id: string, size: number): AttachmentRef => ({ kind: "file", file_id: id, name: `${id}.pdf`, size_bytes: size });

describe("limits and copy", () => {
  it("defaults match the server: 3 files, email 15 MB, LinkedIn 15 MB, six types", () => {
    expect(DEFAULT_LIMITS).toMatchObject({ max_files: 3, email_total_mb: 15, linkedin_total_mb: 15 });
    expect(typesLine()).toBe("PDF, PPTX, DOCX, XLSX, PNG, JPG");
    expect(limitsLine("email")).toBe("Up to 3 files, PDF, PPTX, DOCX, XLSX, PNG, JPG. 15 MB in total for an email.");
    expect(limitsLine("linkedin_message")).toBe("Up to 3 files, PDF, PPTX, DOCX, XLSX, PNG, JPG. 15 MB in total for a LinkedIn message.");
    expect(limitsLine("connection_note")).toBe("");
    expect(limitsLine("inmail")).toBe("");
  });
  it("only email and a LinkedIn message can carry files", () => {
    expect(channelOf("email")).toBe("email");
    expect(channelOf("linkedin_message")).toBe("linkedin");
    expect(channelOf("connection_note")).toBeNull();
    expect(channelOf("inmail")).toBeNull();
    expect(contextOfTemplateType("connection_request")).toBe("connection_note");
    expect(contextOfTemplateType("inmail")).toBe("inmail");
    expect(contextOfTemplateType("email")).toBe("email");
    for (const t of ["follow_up", "meeting", "sales", "other", null, undefined]) expect(contextOfTemplateType(t as any)).toBe("linkedin_message");
  });
  it("no em dash or en dash in anything a person reads", () => {
    for (const s of [CONNECTION_NOTE_NOTICE, INMAIL_NOTICE, DELIVERABILITY_NOTE, limitsLine("email"), limitsLine("linkedin_message"), refuseAddition([], { name: "a.exe", size: 1 }, "email")!, refuseAddition([file("aaaaaaaa", 14 * MB)], { name: "b.pdf", size: 2 * MB }, "linkedin")!]) {
      expect(s).not.toMatch(/[–—]/);
    }
  });
  it("the deliverability note is short, plain and says a link is an alternative", () => {
    expect(DELIVERABILITY_NOTE).toBe("Attachments on a first cold email can reduce deliverability. A link to the file is an alternative.");
  });
  it("formats sizes", () => {
    expect(formatBytes(500)).toBe("500 B");
    expect(formatBytes(2048)).toBe("2 KB");
    expect(formatBytes(2.5 * MB)).toBe("2.5 MB");
    expect(formatBytes(15 * MB)).toBe("15 MB");
    expect(formatBytes(-1)).toBe("");
  });
});

describe("refuseAddition", () => {
  it("accepts a file that fits", () => {
    expect(refuseAddition([], { name: "Deck.PDF", size: 5 * MB }, "email")).toBeNull();
    expect(refuseAddition([file("aaaaaaaa", 5 * MB)], { name: "logo.png", size: 1 * MB }, "linkedin")).toBeNull();
  });
  it("refuses a fourth file, an empty file and a type outside the list (with the allowed types)", () => {
    expect(refuseAddition([file("aaaaaaaa", 1), file("bbbbbbbb", 1), file("cccccccc", 1)], { name: "d.pdf", size: 1 }, "email")).toBe("You can attach up to 3 files to one message.");
    expect(refuseAddition([], { name: "e.pdf", size: 0 }, "email")).toBe("e.pdf is empty.");
    for (const name of ["a.exe", "a.gif", "a.txt", "a.html", "a.svg", "a.zip", "a.doc", "a", "a.pdf.exe"]) expect(refuseAddition([], { name, size: 10 }, "email"), name).toMatch(/cannot be attached\. Use PDF, PPTX, DOCX, XLSX, PNG, JPG\./);
    for (const name of ["a.pdf", "a.pptx", "a.docx", "a.xlsx", "a.png", "a.jpg", "a.jpeg", "A.JPG"]) expect(refuseAddition([], { name, size: 10 }, "email"), name).toBeNull();
  });
  it("applies the same 15 MB total on both channels: 14 MB fits, two files adding past 15 MB do not", () => {
    expect(refuseAddition([], { name: "a.pdf", size: 14 * MB }, "email")).toBeNull();
    expect(refuseAddition([], { name: "a.pdf", size: 14 * MB }, "linkedin")).toBeNull();
    expect(refuseAddition([file("aaaaaaaa", 10 * MB)], { name: "b.pdf", size: 6 * MB }, "email")).toMatch(/An email can carry 15 MB in total/);
    expect(refuseAddition([file("aaaaaaaa", 10 * MB)], { name: "b.pdf", size: 6 * MB }, "linkedin")).toMatch(/A LinkedIn message can carry 15 MB in total/);
  });
  it("one file bigger than an email carries but within the Files limit: send a link instead (plain, no dash)", () => {
    const msg = refuseAddition([], { name: "big.pdf", size: 16 * MB }, "email");
    expect(msg).toBe("This file is too big to attach to an email. Send a link to it instead.");
    expect(msg).toBe(EMAIL_TOO_BIG_NOTICE);
    expect(msg).not.toMatch(/[\u2013\u2014]/);
    // LinkedIn keeps its own wording
    expect(refuseAddition([], { name: "big.pdf", size: 16 * MB }, "linkedin")).toMatch(/can carry 15 MB in total/);
  });
  it("a pitch deck over the email total cannot be attached to an email and the text says to send a link", () => {
    expect(refuseDeck([], 19 * MB, "email")).toBe("The pitch deck is too big to attach to an email. Send a link to it instead.");
    expect(deckTooBigForEmail(19 * MB, "email")).toBe(true);
    expect(deckTooBigForEmail(15 * MB, "email")).toBe(false);
    expect(deckTooBigForEmail(19 * MB, "linkedin")).toBe(false); // LinkedIn has its own message in refuseDeck
    expect(refuseDeck([], 14 * MB, "email")).toBeNull();
  });
  it("the Files delete warning lists where a file is used, with counts, and is null when nothing uses it", () => {
    const u = { templates: 2, campaign_steps: 1, queued_emails: 0, is_pitch_deck: false, deck_messages: 0 };
    expect(usageWarning(u)).toBe("Used by 2 message templates and 1 campaign step. Those messages will be held until you attach another file.");
    expect(usageWarning({ ...u, templates: 1, campaign_steps: 0 })).toBe("Used by 1 message template. Those messages will be held until you attach another file.");
    expect(usageWarning({ ...u, queued_emails: 3 })).toBe("Used by 2 message templates, 1 campaign step and 3 emails waiting to be sent. Those messages will be held until you attach another file.");
    expect(usageWarning({ ...u, is_pitch_deck: true })).toMatch(/This is your pitch deck\.$/);
    expect(usageWarning({ templates: 0, campaign_steps: 0, queued_emails: 0, is_pitch_deck: false, deck_messages: 0 })).toBeNull();
    expect(usageWarning(null)).toBeNull();
    expect(usageWarning(u)).not.toMatch(/[\u2013\u2014]/);
  });
  it("reads limits the server sent", () => {
    const limits = { ...DEFAULT_LIMITS, linkedin_total_mb: 5, extensions: ["pdf"] };
    expect(refuseAddition([], { name: "a.pdf", size: 6 * MB }, "linkedin", limits)).toMatch(/5 MB/);
    expect(refuseAddition([], { name: "a.png", size: 1 }, "linkedin", limits)).toMatch(/Use PDF\./);
  });
});

describe("pitch deck and templates", () => {
  it("the deck is added once, and only when it fits", () => {
    expect(refuseDeck([], 5 * MB, "email")).toBeNull();
    expect(refuseDeck([{ kind: "pitch_deck" }], 5 * MB, "email")).toBe("The pitch deck is already attached.");
    expect(refuseDeck([], 19 * MB, "linkedin")).toMatch(/15 MB/);
    expect(refuseDeck([file("aaaaaaaa", 3 * MB), file("bbbbbbbb", 3 * MB), file("cccccccc", 3 * MB)], 1, "email")).toMatch(/up to 3 files/);
  });
  it("a template's files become a step's files, at most three, none for a connection note or an InMail", () => {
    const four = [file("aaaaaaaa", 1), file("bbbbbbbb", 1), file("cccccccc", 1), file("dddddddd", 1)];
    expect(attachmentsFromTemplate("follow_up", four)).toHaveLength(3);
    expect(attachmentsFromTemplate("email", four.slice(0, 1))).toHaveLength(1);
    expect(attachmentsFromTemplate("connection_request", four)).toEqual([]);
    expect(attachmentsFromTemplate("inmail", four)).toEqual([]);
    expect(attachmentsFromTemplate("follow_up", undefined)).toEqual([]);
  });
  it("totals and keys", () => {
    expect(totalBytes([file("aaaaaaaa", 5), { kind: "pitch_deck", size_bytes: 7 }, { kind: "pitch_deck" }])).toBe(12);
    expect(refKey({ kind: "pitch_deck" })).toBe("deck");
    expect(refKey(file("aaaaaaaa", 1))).toBe("f:aaaaaaaa");
  });
});
