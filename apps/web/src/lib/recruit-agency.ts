/** Words and formats of Recruit's agency mode, in one place. Plain English, no dashes as punctuation, they/them. */
import type { Tone } from "@/components/ds";
import type { ClientStatus, Feedback, InvoiceStatus, Money, ShareField } from "@/lib/api/recruit-agency-api";
import type { RejectionReason } from "@/lib/api/recruit-api";
import { CLIENT_REJECTION_REASONS } from "@/lib/api/recruit-api";

export const CLIENT_STATUS_LABEL: Record<ClientStatus, string> = { prospect: "Prospect", active: "Active", paused: "Paused", inactive: "Inactive" };
export const CLIENT_STATUS_TONE: Record<ClientStatus, Tone> = { prospect: "info", active: "success", paused: "warning", inactive: "neutral" };

export const FEEDBACK_LABEL: Record<Feedback, string> = { interested: "Interested", not_interested: "Not interested", question: "Has a question" };
export const FEEDBACK_TONE: Record<Feedback, Tone> = { interested: "success", not_interested: "danger", question: "info" };

export const INVOICE_LABEL: Record<InvoiceStatus, string> = { not_sent: "Not invoiced", sent: "Invoice sent", paid: "Paid" };
export const INVOICE_TONE: Record<InvoiceStatus, Tone> = { not_sent: "neutral", sent: "warning", paid: "success" };

export const FIELD_LABEL: Record<ShareField, string> = {
  headline: "Headline", current_role: "Current role", location: "Location", years: "Years of experience", note: "Your submission note", fit: "Fit summary", skills: "Skills",
};
export const FIELD_HINT: Record<ShareField, string> = {
  headline: "Their LinkedIn headline", current_role: "Title and company now", location: "Where they are", years: "Worked out from their roles",
  note: "The note you write for this candidate", fit: "One line and the must-haves they meet", skills: "Up to 15 skills from their profile",
};
/** What the client never sees, whatever is chosen: shown next to the field choices so the recruiter knows. */
export const NEVER_SHARED = "Email, phone, LinkedIn profile and messages, your notes, tags and the owner are never shared.";

export const CLIENT_REASONS: RejectionReason[] = [...CLIENT_REJECTION_REASONS];

/** "EUR 22,000" or "EUR 22,000 + USD 5,000"; "None yet" when empty. */
export function moneyText(m: Money | null | undefined, empty = "None yet"): string {
  const parts = Object.entries(m ?? {}).filter(([, v]) => v).sort(([, a], [, b]) => b - a).map(([cur, v]) => `${cur === "N/A" ? "" : `${cur} `}${Math.round(v).toLocaleString("en-US")}`);
  return parts.length ? parts.join(" + ") : empty;
}
export const amountText = (n: number | null | undefined, cur: string | null | undefined) => (n === null || n === undefined ? "Not set" : `${cur ? `${cur} ` : ""}${Math.round(n).toLocaleString("en-US")}`);

export function feeTermsText(fee: { type: "percent" | "fixed" | null; percent: number | null; fixed: number | null; currency: string | null }): string {
  if (fee.type === "percent" && fee.percent !== null) return `${fee.percent}% of first year salary`;
  if (fee.type === "fixed" && fee.fixed !== null) return `Fixed fee ${amountText(fee.fixed, fee.currency)}`;
  return "No fee terms yet";
}

/** "2026-03" as "Mar 2026". */
export const monthLabel = (m: string) => {
  const [y, mo] = m.split("-").map(Number);
  return new Date(Date.UTC(y, (mo || 1) - 1, 1)).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
};
