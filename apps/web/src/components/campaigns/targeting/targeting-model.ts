/**
 * Pure helpers shared by every "add people" screen. Nothing here calls an API or holds state: the screens keep their own
 * state and payloads, these only turn it into words and numbers for display.
 */

export type AudienceState = "idle" | "searching" | "ready" | "error";

/** "12,400" (always en-US so server and browser agree). */
export function formatCount(n: number): string {
  return Math.max(0, Math.round(n)).toLocaleString("en-US");
}

/** "1 person" / "12 people". */
export function peopleLabel(n: number): string {
  return `${formatCount(n)} ${n === 1 ? "person" : "people"}`;
}

/**
 * The headline of the audience card. Never invents a number: with no total from the search it falls back to how many were
 * loaded, and with nothing at all it says the search has not run.
 */
export function audienceHeadline(args: { state: AudienceState; total?: number | null; loaded?: number | null }): {
  value: string;
  caption: string;
} {
  const { state, total, loaded } = args;
  if (state === "searching") return { value: "Searching", caption: "Looking for people who match." };
  if (state === "error") return { value: "No results", caption: "The search could not run. Details are above." };
  if (state === "idle") return { value: "Not searched yet", caption: "Add a filter and results appear here." };
  if (typeof total === "number" && total > 0) {
    const shown = typeof loaded === "number" && loaded > 0 && loaded < total ? ` ${formatCount(loaded)} loaded so far.` : "";
    return { value: formatCount(total), caption: `${total === 1 ? "person matches" : "people match"} these filters.${shown}` };
  }
  if (typeof loaded === "number" && loaded > 0) return { value: formatCount(loaded), caption: `${loaded === 1 ? "person" : "people"} loaded.` };
  return { value: "0", caption: "Nobody matches these filters. Try fewer or broader ones." };
}

/** Clamp an import count to the screen's cap, treating anything unusable as the minimum of 1. */
export function clampImportCount(raw: string | number, max: number): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) return 1;
  return Math.min(Math.max(1, Math.floor(n)), max);
}

/** "Showing 50 of 12,400" or "Showing 50". */
export function showingText(shown: number, total?: number | null): string {
  if (typeof total === "number" && total > shown) return `Showing ${formatCount(shown)} of ${formatCount(total)}`;
  return `Showing ${formatCount(shown)}`;
}

/** "1 filter" / "6 filters". */
export function filterCountLabel(n: number): string {
  return `${n} ${n === 1 ? "filter" : "filters"}`;
}

/** First letters of up to two words, for an avatar with no picture. Empty names give "?". */
export function initialsFor(name: string | null | undefined): string {
  const parts = String(name ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

/** Shortens the middle of a long address so the start (host) and the end (query) both stay readable. */
export function middleTruncate(text: string, max = 64): string {
  if (text.length <= max) return text;
  const keep = max - 1;
  const head = Math.ceil(keep * 0.6);
  const tail = keep - head;
  return `${text.slice(0, head)}…${text.slice(text.length - tail)}`;
}

/** LinkedIn degree strings ("DISTANCE_2", "2", "FIRST_DEGREE") to "1st", "2nd", "3rd+"; unknown values are returned as is. */
export function degreeLabel(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const v = String(raw).replace("DISTANCE_", "");
  if (v === "1" || v === "1st" || /first/i.test(v)) return "1st";
  if (v === "2" || v === "2nd" || /second/i.test(v)) return "2nd";
  if (v === "3" || v === "3rd" || v === "3rd+" || /third/i.test(v)) return "3rd+";
  return String(raw);
}
