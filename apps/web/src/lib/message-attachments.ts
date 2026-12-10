/**
 * Files attached to outgoing messages: the model and the rules the editors show. The server decides (routes/message-attachments, lib/message-attachments.ts
 * in the api server); this file only lets the page refuse early and say why. The numbers are read from the server when it answers (limits in
 * GET /api/v1/message-attachments/config) and these are the defaults until then.
 */

import { LIMITS } from "@plutomis/shared-constants";

export type AttachmentChannel = "email" | "linkedin";
/** Where the control sits. A connection note and an InMail cannot carry a file. */
export type AttachmentContext = "email" | "linkedin_message" | "connection_note" | "inmail";

/** The workspace Files upload limit (the shared registry): a file above the email total but within this can still live in Files and be sent as a link. */
const FILES_MAX_BYTES = LIMITS["files.max_upload_mb"].max * 1024 * 1024;

export interface AttachmentRef {
  kind: "file" | "pitch_deck";
  file_id?: string;
  name?: string;
  mime?: string;
  size_bytes?: number;
}

export interface AttachmentLimits {
  max_files: number;
  extensions: string[];
  email_total_mb: number;
  linkedin_total_mb: number;
}

export const DEFAULT_LIMITS: AttachmentLimits = {
  max_files: 3,
  extensions: ["pdf", "pptx", "docx", "xlsx", "png", "jpg", "jpeg"],
  email_total_mb: 15,
  linkedin_total_mb: 15,
};

export const CONNECTION_NOTE_NOTICE = "A connection note can only contain text. Attach files to a follow-up message instead.";
export const INMAIL_NOTICE = "An InMail can only contain text. Attach files to a follow-up message or an email instead.";
export const EMAIL_TOO_BIG_NOTICE = "This file is too big to attach to an email. Send a link to it instead.";
export const DELIVERABILITY_NOTE = "Attachments on a first cold email can reduce deliverability. A link to the file is an alternative.";

export const channelOf = (context: AttachmentContext): AttachmentChannel | null => (context === "email" ? "email" : context === "linkedin_message" ? "linkedin" : null);
export const channelMb = (channel: AttachmentChannel, limits: AttachmentLimits = DEFAULT_LIMITS) => (channel === "email" ? limits.email_total_mb : limits.linkedin_total_mb);

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  const mb = n / (1024 * 1024);
  return `${mb >= 10 ? Math.round(mb) : Math.round(mb * 10) / 10} MB`;
}

export const extensionOf = (name: string) => /\.([A-Za-z0-9]{1,10})$/.exec(name.trim())?.[1]?.toLowerCase() ?? "";
export const refKey = (r: AttachmentRef) => (r.kind === "pitch_deck" ? "deck" : `f:${r.file_id}`);
export const totalBytes = (refs: AttachmentRef[]) => refs.reduce((sum, r) => sum + (Number(r.size_bytes) || 0), 0);

/** What the types line says, for example "PDF, PPTX, DOCX, XLSX, PNG, JPG". */
export const typesLine = (limits: AttachmentLimits = DEFAULT_LIMITS) => [...new Set(limits.extensions.map((e) => (e === "jpeg" ? "jpg" : e).toUpperCase()))].join(", ");

export function limitsLine(context: AttachmentContext, limits: AttachmentLimits = DEFAULT_LIMITS): string {
  const channel = channelOf(context);
  if (!channel) return "";
  const what = channel === "email" ? "an email" : "a LinkedIn message";
  return `Up to ${limits.max_files} files, ${typesLine(limits)}. ${channelMb(channel, limits)} MB in total for ${what}.`;
}

/** Why a file cannot be added now, or null. `existing` is what is attached already. */
export function refuseAddition(existing: AttachmentRef[], file: { name: string; size: number }, channel: AttachmentChannel, limits: AttachmentLimits = DEFAULT_LIMITS): string | null {
  if (existing.length >= limits.max_files) return `You can attach up to ${limits.max_files} files to one message.`;
  if (file.size === 0) return `${file.name} is empty.`;
  if (!limits.extensions.includes(extensionOf(file.name))) return `${file.name} cannot be attached. Use ${typesLine(limits)}.`;
  const total = totalBytes(existing) + file.size;
  const max = channelMb(channel, limits) * 1024 * 1024;
  // one file that is bigger than an email can carry, yet small enough for Files: it belongs in a link
  if (channel === "email" && file.size > max && file.size <= FILES_MAX_BYTES) return EMAIL_TOO_BIG_NOTICE;
  if (total > max) return `With ${file.name} the files add up to ${formatBytes(total)}. ${channel === "email" ? "An email" : "A LinkedIn message"} can carry ${channelMb(channel, limits)} MB in total.`;
  return null;
}

export const DECK_TOO_BIG_FOR_EMAIL = "The pitch deck is too big to attach to an email. Send a link to it instead.";
/** A deck can be up to 20 MB, an email carries 15 MB: over the email total the deck cannot be attached to an email. */
export const deckTooBigForEmail = (deckSize: number, channel: AttachmentChannel, limits: AttachmentLimits = DEFAULT_LIMITS) => channel === "email" && deckSize > channelMb("email", limits) * 1024 * 1024;

/** Adds a pitch deck only when it fits (its type is checked on the server: a deck is a PDF or a PPTX). The deck's size comes from the server's config. */
export function refuseDeck(existing: AttachmentRef[], deckSize: number, channel: AttachmentChannel, limits: AttachmentLimits = DEFAULT_LIMITS): string | null {
  if (existing.some((r) => r.kind === "pitch_deck")) return "The pitch deck is already attached.";
  if (existing.length >= limits.max_files) return `You can attach up to ${limits.max_files} files to one message.`;
  if (deckTooBigForEmail(deckSize, channel, limits)) return DECK_TOO_BIG_FOR_EMAIL;
  const total = totalBytes(existing) + deckSize;
  if (total > channelMb(channel, limits) * 1024 * 1024) return `With the pitch deck the files add up to ${formatBytes(total)}. ${channel === "email" ? "An email" : "A LinkedIn message"} can carry ${channelMb(channel, limits)} MB in total.`;
  return null;
}

/** A template's attachments as a step can take them: kept only up to the count, never for a type that cannot carry files. */
export function attachmentsFromTemplate(templateType: string | null | undefined, refs: AttachmentRef[] | null | undefined, limits: AttachmentLimits = DEFAULT_LIMITS): AttachmentRef[] {
  if (templateType === "connection_request" || templateType === "inmail") return [];
  return (refs ?? []).slice(0, limits.max_files);
}

/** The context a template type edits for. */
export const contextOfTemplateType = (type: string | null | undefined): AttachmentContext => (type === "connection_request" ? "connection_note" : type === "inmail" ? "inmail" : type === "email" ? "email" : "linkedin_message");

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * The warning shown when a file is deleted: where it is attached, in plain words. Null when nothing uses it. Deleting is never blocked; the messages that
 * use the file are held (not sent without it) until another file is attached.
 */
export function usageWarning(u: { templates: number; campaign_steps: number; queued_emails: number; is_pitch_deck: boolean; deck_messages: number } | null | undefined): string | null {
  if (!u) return null;
  const parts: string[] = [];
  const templates = u.templates;
  if (templates > 0) parts.push(plural(templates, "message template", "message templates"));
  if (u.campaign_steps > 0) parts.push(plural(u.campaign_steps, "campaign step", "campaign steps"));
  if (u.queued_emails > 0) parts.push(plural(u.queued_emails, "email waiting to be sent", "emails waiting to be sent"));
  if (parts.length === 0) return null;
  const list = parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  return `Used by ${list}. Those messages will be held until you attach another file.${u.is_pitch_deck ? " This is your pitch deck." : ""}`;
}
