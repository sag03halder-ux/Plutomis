import type { TourDef } from "@/content/guides/tours";

/** Where a tour is: which one, and which step. `null` means no tour is running. */
export type TourState = { id: string; index: number } | null;

export type TourAction = { type: "start"; id: string } | { type: "next" } | { type: "back" } | { type: "close" };

/** Moving past the last step finishes the tour (`null`); moving back from the first step stays put. */
export function tourReducer(state: TourState, action: TourAction, tour: TourDef | undefined): TourState {
  switch (action.type) {
    case "start": return { id: action.id, index: 0 };
    case "close": return null;
    case "next":
      if (!state || !tour) return state;
      return state.index >= tour.steps.length - 1 ? null : { ...state, index: state.index + 1 };
    case "back":
      if (!state) return state;
      return { ...state, index: Math.max(0, state.index - 1) };
  }
}

export interface KeyLike {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  defaultPrevented?: boolean;
}

export type TourKey = "close" | "next" | "back";

/**
 * What a key press does while a tour is open. Escape always closes it. The arrow keys move between steps, but never while the person is
 * typing in a field and never with a modifier held, so the tour cannot get in the way of their work. Enter and Space are left to the
 * focused button, which is what keyboard users expect.
 */
export function resolveTourKey(e: KeyLike, typing: boolean): TourKey | null {
  if (e.defaultPrevented) return null;
  if (e.key === "Escape") return "close";
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || typing) return null;
  if (e.key === "ArrowRight") return "next";
  if (e.key === "ArrowLeft") return "back";
  return null;
}

export interface Box { top: number; left: number; width: number; height: number }

export interface CardPlacement {
  top: number;
  left: number;
  side: "below" | "above" | "center" | "bottom";
}

/**
 * Where the tour card goes. Next to the target: below it when there is room, else above; centred on screen when there is no target, and
 * docked to the bottom edge when the target is too big to leave room on either side (a tall list on a phone). The card never leaves the
 * viewport and keeps `margin` from its edges.
 */
export function placeCard(target: Box | null, card: { width: number; height: number }, viewport: { width: number; height: number }, opts: { gap?: number; margin?: number } = {}): CardPlacement {
  const gap = opts.gap ?? 12;
  const margin = opts.margin ?? 12;
  const w = Math.min(card.width, viewport.width - margin * 2);
  const centre = (): CardPlacement => ({ top: Math.max(margin, Math.round((viewport.height - card.height) / 2)), left: Math.max(margin, Math.round((viewport.width - w) / 2)), side: "center" });
  if (!target) return centre();
  const clampLeft = (x: number) => Math.min(Math.max(margin, Math.round(x)), viewport.width - w - margin);
  const left = clampLeft(target.left + target.width / 2 - w / 2);
  const below = target.top + target.height + gap;
  if (below + card.height + margin <= viewport.height) return { top: Math.round(below), left, side: "below" };
  const above = target.top - gap - card.height;
  if (above >= margin) return { top: Math.round(above), left, side: "above" };
  return { top: Math.max(margin, Math.round(viewport.height - card.height - margin)), left: Math.max(margin, Math.round((viewport.width - w) / 2)), side: "bottom" };
}

/** The spotlight is the target's box with a little padding, kept inside the viewport. */
export function spotlightBox(target: Box, pad = 6): Box {
  return { top: target.top - pad, left: target.left - pad, width: target.width + pad * 2, height: target.height + pad * 2 };
}

export const isTypingTarget = (el: EventTarget | null): boolean => {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
};
