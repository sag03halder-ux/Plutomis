/**
 * The message variables the sender replaces (appwrite-functions/api-server/src/lib/personalize-message.ts), the limits of each channel,
 * and the checks the Message Library runs while you type. One list feeds the picker, the preview and the checks, so they cannot
 * disagree with what is actually sent. Pure and tested.
 */

import { normaliseVariables } from "./normalise-variables";

export interface LeadSample {
  firstName?: string;
  lastName?: string;
  fullName?: string;
  company?: string;
  headline?: string;
  occupation?: string;
  location?: string;
  timeAtCompany?: string;
}

export interface SenderSample {
  firstName?: string;
  lastName?: string;
  fullName?: string;
  occupation?: string;
  company?: string;
  location?: string;
  timeAtCompany?: string;
}

export interface TemplateVariable {
  /** what is inserted and stored */
  token: string;
  label: string;
  group: "Person" | "Sender" | "Deck";
  /** reads the value the sender would use */
  value: (lead: LeadSample, sender: SenderSample) => string;
}

const first = (l: LeadSample) => l.firstName || l.fullName?.split(" ")[0] || "";
const last = (l: LeadSample) => l.lastName || (l.fullName && l.fullName.split(" ").length > 1 ? l.fullName.split(" ").slice(1).join(" ") : "");
const full = (l: LeadSample) => l.fullName || [first(l), last(l)].filter(Boolean).join(" ");

/** The share link of the Raise pitch deck. The sender makes one link per lead at send time; the preview shows this stand-in. */
export const DECK_LINK_TOKEN = "{{deck_link}}";
export const DECK_LINK_SAMPLE = "https://app.plutomis.com/deck/your-private-link-for-this-person";
/** What the length counter counts one {{deck_link}} as (a real share link is about this long). */
export const DECK_LINK_LENGTH = 75;
/** Where the deck is uploaded. */
export const RAISE_PROFILE_PATH = "/raise/profile";

/** The variables offered in the picker: the short canonical names. */
export const PICKER_VARIABLES: TemplateVariable[] = [
  { token: "{{first_name}}", label: "First name", group: "Person", value: (l) => first(l) },
  { token: "{{last_name}}", label: "Last name", group: "Person", value: (l) => last(l) },
  { token: "{{full_name}}", label: "Full name", group: "Person", value: (l) => full(l) },
  { token: "{{company}}", label: "Company", group: "Person", value: (l) => l.company ?? "" },
  { token: "{{headline}}", label: "Headline", group: "Person", value: (l) => l.headline ?? "" },
  { token: "{{occupation}}", label: "Job title", group: "Person", value: (l) => l.occupation || l.headline || "" },
  { token: "{{location}}", label: "Location", group: "Person", value: (l) => l.location ?? "" },
  { token: "{{Sender First Name}}", label: "Your first name", group: "Sender", value: (_l, s) => s.firstName || s.fullName?.split(" ")[0] || "" },
  { token: "{{Sender Last Name}}", label: "Your last name", group: "Sender", value: (_l, s) => s.lastName || "" },
  { token: "{{Sender Full Name}}", label: "Your full name", group: "Sender", value: (_l, s) => s.fullName || [s.firstName, s.lastName].filter(Boolean).join(" ") },
  { token: "{{Sender Occupation}}", label: "Your job title", group: "Sender", value: (_l, s) => s.occupation ?? "" },
  { token: "{{Sender Current Company}}", label: "Your company", group: "Sender", value: (_l, s) => s.company ?? "" },
  { token: DECK_LINK_TOKEN, label: "Pitch deck link", group: "Deck", value: () => DECK_LINK_SAMPLE },
];

/** Every spelling the sender replaces, lower-cased (it matches case-insensitively), to the value it uses. */
const ACCEPTED: Record<string, (l: LeadSample, s: SenderSample) => string> = {
  "{{first_name}}": (l) => first(l),
  "{{last_name}}": (l) => last(l),
  "{{full_name}}": (l) => full(l),
  "{{name}}": (l) => full(l),
  "{{company}}": (l) => l.company ?? "",
  "{{occupation}}": (l) => l.occupation || l.headline || "",
  "{{location}}": (l) => l.location ?? "",
  "{{headline}}": (l) => l.headline ?? "",
  "{{lead first name}}": (l) => first(l),
  "{{lead last name}}": (l) => last(l),
  "{{lead full name}}": (l) => full(l),
  "{{lead name}}": (l) => full(l),
  "{{lead company name}}": (l) => l.company ?? "",
  "{{lead current company name}}": (l) => l.company ?? "",
  "{{lead company}}": (l) => l.company ?? "",
  "{{lead time at company}}": (l) => l.timeAtCompany ?? "",
  "{{lead job title}}": (l) => l.occupation ?? "",
  "{{lead headline}}": (l) => l.headline ?? "",
  "{{sender first name}}": (_l, s) => s.firstName || s.fullName?.split(" ")[0] || "",
  "{{sender last name}}": (_l, s) => s.lastName ?? "",
  "{{sender full name}}": (_l, s) => s.fullName || [s.firstName, s.lastName].filter(Boolean).join(" "),
  "{{sender occupation}}": (_l, s) => s.occupation ?? "",
  "{{sender current company}}": (_l, s) => s.company ?? "",
  "{{sender time at company}}": (_l, s) => s.timeAtCompany ?? "",
  "{{sender location}}": (_l, s) => s.location ?? "",
  "{{deck_link}}": () => DECK_LINK_SAMPLE,
  "{deck_link}": () => DECK_LINK_SAMPLE,
  "{first_name}": (l) => first(l),
  "{last_name}": (l) => last(l),
  "{full_name}": (l) => full(l),
  "{name}": (l) => full(l),
  "{company}": (l) => l.company ?? "",
  "{occupation}": (l) => l.occupation || l.headline || "",
  "{location}": (l) => l.location ?? "",
  "{headline}": (l) => l.headline ?? "",
};

export const isAcceptedToken = (raw: string) => raw.toLowerCase() in ACCEPTED;

export type SegmentKind = "text" | "filled" | "missing" | "unknown" | "ai";
export interface Segment { text: string; kind: SegmentKind; token?: string }

const TOKEN_RE = /\{\{[^{}]+\}\}|\{[^{}\n]{1,40}\}/g;

/** The message as it would be sent for this lead, split so the preview can mark filled, missing and unknown variables. */
export function renderTemplate(text: string, lead: LeadSample, sender: SenderSample = {}): { text: string; segments: Segment[]; missing: string[]; unknown: string[] } {
  const segments: Segment[] = [];
  const missing: string[] = [];
  const unknown: string[] = [];
  let at = 0;
  for (const m of text.matchAll(TOKEN_RE)) {
    const idx = m.index ?? 0;
    if (idx > at) segments.push({ text: text.slice(at, idx), kind: "text" });
    const raw = m[0];
    const get = ACCEPTED[raw.toLowerCase()];
    if (/^\{\{AI:/i.test(raw)) segments.push({ text: raw, kind: "ai", token: raw });
    else if (!get) {
      segments.push({ text: raw, kind: "unknown", token: raw });
      unknown.push(raw);
    } else {
      const v = get(lead, sender);
      if (v) segments.push({ text: v, kind: "filled", token: raw });
      else {
        segments.push({ text: "", kind: "missing", token: raw });
        missing.push(raw);
      }
    }
    at = idx + raw.length;
  }
  if (at < text.length) segments.push({ text: text.slice(at), kind: "text" });
  return { text: segments.map((s) => (s.kind === "unknown" || s.kind === "ai" ? s.text : s.text)).join(""), segments, missing, unknown };
}

export type TemplateType = "connection_request" | "follow_up" | "meeting" | "sales" | "email" | "inmail";

export const TEMPLATE_TYPES: { value: TemplateType; label: string; group: string }[] = [
  { value: "connection_request", label: "Connection note", group: "Connection notes" },
  { value: "follow_up", label: "Follow-up", group: "Follow-ups" },
  { value: "meeting", label: "Meeting", group: "Follow-ups" },
  { value: "sales", label: "Sales", group: "Follow-ups" },
  { value: "inmail", label: "InMail", group: "InMail" },
  { value: "email", label: "Email", group: "Email" },
];

export const typeLabel = (t: string | null | undefined) => TEMPLATE_TYPES.find((x) => x.value === t)?.label ?? "Message";

export interface ChannelLimit {
  /** LinkedIn or the mailbox refuses or cuts the text beyond this */
  hard: number;
  /** a lower figure that applies to some accounts: the counter turns amber past it */
  soft?: number;
  softNote?: string;
  subjectHard?: number;
  /** what the counter says it measures */
  label: string;
}

export function channelLimit(type: string | null | undefined): ChannelLimit {
  switch (type) {
    case "connection_request":
      return { hard: 300, soft: 200, softNote: "Free LinkedIn accounts allow 200 characters", label: "connection note" };
    case "inmail":
      return { hard: 1900, subjectHard: 200, label: "InMail body" };
    case "email":
      return { hard: 20000, subjectHard: 200, label: "email body" };
    default:
      return { hard: 8000, label: "LinkedIn message" };
  }
}

export type CounterState = "ok" | "warn" | "over";

export function counterState(length: number, limit: ChannelLimit): CounterState {
  if (length > limit.hard) return "over";
  if (limit.soft && length > limit.soft) return "warn";
  if (length > limit.hard * 0.9) return "warn";
  return "ok";
}

export type CheckLevel = "error" | "warn" | "info";
export interface Check { id: string; level: CheckLevel; message: string; fix?: { from: string; to: string }; /** a page that fixes it (a link, not a one-click fix) */ href?: { to: string; label: string } }

const DECK_RE = /\{\{\s*deck_link\s*\}\}|\{\s*deck_link\s*\}/gi;
/** True when the text uses the pitch deck link variable, in either spelling. */
export const usesDeckLink = (text: string | null | undefined): boolean => !!text && new RegExp(DECK_RE.source, "i").test(normaliseVariables(text));
/** The length the text will have once the link is in it (the counter counts the variable as a link, which is much longer than its name). */
export const lengthWithDeckLink = (text: string): number => text.replace(DECK_RE, "x".repeat(DECK_LINK_LENGTH)).length;
export const DECK_MISSING_MESSAGE = "This message uses the pitch deck link, but this workspace has no pitch deck yet. Messages with it are held, not sent, until a deck is uploaded.";

const closest = (raw: string): string | null => {
  const key = raw.toLowerCase().replace(/[\s-]+/g, "_").replace(/^\{+|\}+$/g, "");
  const flat = PICKER_VARIABLES.map((v) => ({ v, k: v.token.toLowerCase().replace(/^\{+|\}+$/g, "").replace(/[\s-]+/g, "_") }));
  const exact = flat.find((x) => x.k === key || x.k === key.replace(/^lead_/, ""));
  if (exact) return exact.v.token;
  const camel = key.replace(/([a-z])([A-Z])/g, "$1_$2");
  const partial = flat.find((x) => x.k.replace(/_/g, "") === key.replace(/_/g, "") || x.k.replace(/_/g, "") === camel.replace(/_/g, ""));
  return partial?.v.token ?? null;
};

/** The deterministic checks. Same rules for every channel; the limits come from channelLimit. */
export function checkTemplate(input: { message: string; subject?: string | null; type: string; /** false: the workspace has no deck; null or left out: not known (no warning) */ hasDeck?: boolean | null }): Check[] {
  const { message, type } = input;
  const out: Check[] = [];
  const limit = channelLimit(type);
  const len = lengthWithDeckLink(message);
  if (len > limit.hard) out.push({ id: "length", level: "error", message: `Over the ${limit.label} limit by ${len - limit.hard} characters. It will be cut off when sent.` });
  else if (limit.soft && len > limit.soft) out.push({ id: "length-soft", level: "warn", message: `${limit.softNote}. This is ${len}.` });
  if (input.subject && limit.subjectHard && input.subject.length > limit.subjectHard) out.push({ id: "subject", level: "error", message: `The subject is over ${limit.subjectHard} characters.` });
  if ((type === "inmail" || type === "email") && !(input.subject ?? "").trim()) out.push({ id: "subject-missing", level: "warn", message: "Add a subject: this channel sends one." });

  const seen = new Set<string>();
  for (const m of message.matchAll(TOKEN_RE)) {
    const raw = m[0];
    if (seen.has(raw.toLowerCase())) continue;
    seen.add(raw.toLowerCase());
    if (/^\{\{AI:/i.test(raw) || isAcceptedToken(raw)) {
      if (/^\{[a-z_]+\}$/i.test(raw)) out.push({ id: `single-${raw}`, level: "info", message: `${raw} works, but {{${raw.slice(1, -1)}}} is the standard form.`, fix: { from: raw, to: `{{${raw.slice(1, -1)}}}` } });
      continue;
    }
    const near = closest(raw);
    if (/^\{\{lead location\}\}$/i.test(raw)) out.push({ id: `unsupported-${raw}`, level: "error", message: `${raw} is not replaced when sending. Use {{location}}.`, fix: { from: raw, to: "{{location}}" } });
    else out.push({ id: `unknown-${raw}`, level: "error", message: near ? `${raw} is not a known variable. Did you mean ${near}?` : `${raw} is not a known variable. It would be sent as written.`, ...(near ? { fix: { from: raw, to: near } } : {}) });
  }
  if (input.hasDeck === false && (usesDeckLink(message) || usesDeckLink(input.subject))) out.push({ id: "deck-missing", level: "warn", message: DECK_MISSING_MESSAGE, href: { to: RAISE_PROFILE_PATH, label: "Upload your deck" } });
  const stripped = message.replace(TOKEN_RE, "");
  if (/\{\{|\}\}/.test(stripped) || /[{}]/.test(stripped)) out.push({ id: "brackets", level: "error", message: "There is a stray bracket in the text. A variable needs both opening and closing braces." });
  if (/—/.test(message)) out.push({ id: "emdash", level: "info", message: "The text has a long dash. Some readers take it as a sign of generated text." });
  if (type === "connection_request" && /https?:\/\/|www\./i.test(message)) out.push({ id: "url", level: "warn", message: "Links in a connection note can hold back the request." });
  return out;
}

/** Applies a check's one-click fix to the text. */
export const applyFix = (message: string, fix: { from: string; to: string }) => message.split(fix.from).join(fix.to);

/** Inserts text at a caret position (or replaces the selection) and returns the new text and where the caret goes. */
export function insertAt(value: string, start: number, end: number, insert: string) {
  return { value: value.slice(0, start) + insert + value.slice(end), caret: start + insert.length };
}
