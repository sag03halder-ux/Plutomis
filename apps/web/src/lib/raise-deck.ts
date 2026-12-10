/**
 * Pure helpers of the Raise pitch deck: the same file checks the server makes (so a wrong file is refused before it is sent; the server still decides),
 * sizes and dates for display, the link address, and the two drafts. A draft is plain text for a person to read, change, copy and send: nothing is sent from here.
 * No dashes in the text we write, and no guessing of anyone's name or pronouns.
 */
import type { DeckKind, DeckLink } from "@/lib/api/funding-raise-deck-api";

export const DECK_ACCEPT = ".pdf,.pptx,application/pdf,application/vnd.openxmlformats-officedocument.presentationml.presentation";
const MIME: Record<DeckKind, string> = { pdf: "application/pdf", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation" };
export const KIND_LABEL: Record<DeckKind, string> = { pdf: "PDF", pptx: "PowerPoint" };

/** The reason a file cannot be the deck, or null when it can. Extension, then the type the browser reports, then size. */
export function deckFileProblem(file: { name: string; type: string; size: number }, maxMb: number): string | null {
  const ext = /\.([A-Za-z0-9]{1,10})$/.exec(file.name.trim())?.[1]?.toLowerCase() ?? "";
  if (ext !== "pdf" && ext !== "pptx") return "Upload your deck as a PDF or a PowerPoint (.pptx) file.";
  const type = (file.type || "").split(";")[0]!.trim().toLowerCase();
  if (type && type !== "application/octet-stream" && type !== MIME[ext]) return `This file says it is ${type}, which is not a ${KIND_LABEL[ext]} file.`;
  if (file.size === 0) return "This file is empty.";
  if (file.size > maxMb * 1024 * 1024) return `This file is larger than ${maxMb} MB.`;
  return null;
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  const mb = n / 1024 / 1024;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

/** The full address a visitor opens: this app's own origin plus the link path. */
export const deckLinkUrl = (origin: string, link: Pick<DeckLink, "path">) => `${origin.replace(/\/+$/, "")}${link.path}`;

export const EXPIRY_OPTIONS: Array<{ value: string; label: string; days: number | null }> = [
  { value: "none", label: "Never", days: null },
  { value: "7", label: "7 days", days: 7 },
  { value: "30", label: "30 days", days: 30 },
  { value: "90", label: "90 days", days: 90 },
];

export const STATUS_LABEL: Record<DeckLink["status"], string> = { active: "Active", expired: "Expired", revoked: "Revoked" };

export const viewsText = (n: number) => (n === 1 ? "1 view" : `${n} views`);

export type DraftChannel = "email" | "linkedin";
export interface DeckDraft { subject: string | null; body: string }

/**
 * The words that carry the deck link. Email has a subject; a LinkedIn message does not. The text names no person and says nothing about the company
 * or the round: the founder adds those. Email cannot carry the file itself today, so both drafts carry the private link.
 */
export function buildDeckDraft(channel: DraftChannel, url: string): DeckDraft {
  if (channel === "email") {
    return {
      subject: "Our pitch deck",
      body: ["Hi,", "", "Thank you for your time. Our pitch deck is here:", url, "", "It is a private link made for you. I am happy to answer questions or walk you through it on a call.", "", "Best regards"].join("\n"),
    };
  }
  return { subject: null, body: ["Hi, thanks for connecting. Our pitch deck is here:", url, "", "I am happy to answer any questions."].join("\n") };
}

/** Em and en dashes are never put in text we write for a person. */
export const hasDash = (s: string) => /[–—]/.test(s);
