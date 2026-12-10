/**
 * Pinned pages and records: the user's own short list under "Pinned" in the sidebar. Kept per workspace in this browser
 * (a pin is a convenience, not data). A pin is a path (with its query) and the name it had when pinned.
 */

export interface Pin {
  url: string;
  title: string;
}

export const MAX_PINS = 8;
export const pinsKey = (workspaceId: string | null | undefined) => `gp_pins_${workspaceId ?? "none"}`;

/** Only in-app paths are accepted: a pin can never point off site. */
const isAppPath = (url: unknown): url is string => typeof url === "string" && url.startsWith("/") && !url.startsWith("//");

export function parsePins(raw: string | null): Pin[] {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value
      .filter((p): p is Pin => !!p && isAppPath(p.url) && typeof p.title === "string" && p.title.trim().length > 0)
      .map((p) => ({ url: p.url, title: p.title.trim().slice(0, 80) }))
      .slice(0, MAX_PINS);
  } catch {
    return [];
  }
}

export const isPinned = (pins: Pin[], url: string) => pins.some((p) => p.url === url);

/** Adds a pin at the end. A path that is already pinned is left alone; past the limit the oldest pin makes room. */
export function addPin(pins: Pin[], pin: Pin): Pin[] {
  if (!isAppPath(pin.url) || !pin.title.trim() || isPinned(pins, pin.url)) return pins;
  return [...pins, { url: pin.url, title: pin.title.trim().slice(0, 80) }].slice(-MAX_PINS);
}

export const removePin = (pins: Pin[], url: string): Pin[] => pins.filter((p) => p.url !== url);
