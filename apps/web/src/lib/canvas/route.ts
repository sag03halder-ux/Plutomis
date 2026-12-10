/**
 * Which two sides a connector should join when it was saved without handles (the agent's "connect", an import).
 * Pure and framework free, so the rule is tested without a browser. The editor draws from the returned sides and keeps following
 * the cards as they move; a connector that stores its own sides never goes through here.
 */

export type Side = "t" | "r" | "b" | "l";

/** a card's rectangle in board coordinates */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Route {
  /** the side of the first card the line leaves from */
  out: Side;
  /** the side of the second card the line arrives at */
  in: Side;
}

/**
 * A horizontal run wins while the horizontal gap, weighted by 0.7, is at least the vertical one. Cards are wider than they are tall,
 * so a pure `|dx| >= |dy|` would send a side by side pair out of the top and bottom. Equal distances therefore count as horizontal, and two cards
 * on exactly the same spot also come out left to right (the line is a dot either way, but the answer stays stable).
 * Returns null while either size is unknown (React Flow has not measured the card yet): the caller then falls back to the stored handles.
 */
export function pickSides(a: Box, b: Box): Route | null {
  if (![a.x, a.y, a.w, a.h, b.x, b.y, b.w, b.h].every(Number.isFinite)) return null;
  if (a.w <= 0 || a.h <= 0 || b.w <= 0 || b.h <= 0) return null;
  const dx = b.x + b.w / 2 - (a.x + a.w / 2);
  const dy = b.y + b.h / 2 - (a.y + a.h / 2);
  if (Math.abs(dx) * 0.7 >= Math.abs(dy)) return dx >= 0 ? { out: "r", in: "l" } : { out: "l", in: "r" };
  return dy >= 0 ? { out: "b", in: "t" } : { out: "t", in: "b" };
}

/** the middle of one side of a card */
export function sidePoint(box: Box, side: Side): { x: number; y: number } {
  switch (side) {
    case "t":
      return { x: box.x + box.w / 2, y: box.y };
    case "b":
      return { x: box.x + box.w / 2, y: box.y + box.h };
    case "l":
      return { x: box.x, y: box.y + box.h / 2 };
    default:
      return { x: box.x + box.w, y: box.y + box.h / 2 };
  }
}
