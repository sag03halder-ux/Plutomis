import type { EmailRow, LimitFact, LinkedInRow, Meter, Tone } from "./types";
import { KIND_COPY, KIND_FIELD, LINKEDIN_KINDS } from "./limits-model";

/**
 * A bar against a limit. Returns null when there is nothing honest to draw: no number used, or no limit to compare to.
 * The bar is never drawn from a guess.
 */
export function buildMeter(args: { key: string; label: string; used: number | null | undefined; limit: number | null | undefined; unit?: string }): Meter | null {
  const { key, label, used, limit, unit } = args;
  if (typeof used !== "number" || !Number.isFinite(used) || used < 0) return null;
  if (typeof limit !== "number" || !Number.isFinite(limit) || limit <= 0) return null;
  const percent = Math.min(100, Math.round((used / limit) * 100));
  const tone: Tone = used >= limit ? "info" : percent >= 80 ? "warning" : "success";
  const suffix = unit ? ` ${unit}` : "";
  return { key, label, used, limit, percent, tone, text: `${used} of ${limit}${suffix}` };
}

/**
 * Email: the API returns sent_today and daily_limit for every mailbox, so the bar is real.
 * LinkedIn: the list does not return what was used this week, so there are no usage meters (see linkedInLimitFacts).
 */
export function emailMeters(a: EmailRow): Meter[] {
  const m = buildMeter({ key: "sent_today", label: "Sent today", used: a.sent_today, limit: a.daily_limit });
  return m ? [m] : [];
}

/** What each LinkedIn account is allowed per week, as plain numbers (these are limits, not usage). */
export function linkedInLimitFacts(a: LinkedInRow): LimitFact[] {
  const facts: LimitFact[] = [];
  for (const k of LINKEDIN_KINDS) {
    const value = a[`${KIND_FIELD[k]}`];
    if (typeof value === "number") facts.push({ key: k, label: KIND_COPY[k].title, value, unit: "a week" });
  }
  return facts;
}

/** Seats: "unknown" is its own state and never turns into 0. */
export type SeatState =
  | { kind: "unknown" }
  | { kind: "none" }
  | { kind: "ok"; used: number; seats: number; percent: number; over: number };

export function seatState(args: { profileKnown: boolean; activeSeats: number; connected: number }): SeatState {
  if (!args.profileKnown) return { kind: "unknown" };
  if (args.activeSeats <= 0) return { kind: "none" };
  const percent = Math.min(100, Math.round((args.connected / args.activeSeats) * 100));
  return { kind: "ok", used: args.connected, seats: args.activeSeats, percent, over: Math.max(0, args.connected - args.activeSeats) };
}

