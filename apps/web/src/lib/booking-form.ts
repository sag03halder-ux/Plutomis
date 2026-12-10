/** Form rules shared by the booking dialogs and the public booking page. */

/** A deliberately plain check (the server validates for real): something@something.tld, no spaces. */
export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function isEmail(value: string): boolean {
  return EMAIL_PATTERN.test(value.trim());
}

import { ApiError } from "@/lib/api/http";

/** `violations[]` of a 400 answer by field name (the first message wins), so a form can mark the field. */
export function fieldErrors(error: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!(error instanceof ApiError)) return out;
  const violations = (error.body as { violations?: { field: string; message: string }[] } | null)?.violations;
  for (const v of violations ?? []) {
    const field = v.field.split(".")[0] ?? v.field;
    if (!out[field]) out[field] = v.message.replace(/^[a-z_.0-9]+: /i, "");
  }
  return out;
}

/** "Intro call" to "intro-call": lowercase letters, digits and single dashes, at most 80 characters. */
export function slugFromName(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "meeting"
  );
}

/** A question id from its label: lowercase, digits and underscores, starting with a letter, at most 32 characters. */
export function questionIdFromLabel(label: string, taken: Set<string>): string {
  const base = (label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^[0-9]+/, "") || "question").slice(0, 28);
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base.slice(0, 28 - String(n).length - 1)}_${n}`;
  return id;
}
