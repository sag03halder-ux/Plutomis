import { describe, expect, it } from "vitest";
import { TOURS } from "@/content/guides";
import { placeCard, resolveTourKey, spotlightBox, tourReducer, type TourState } from "../tour";

const tour = TOURS.find((t) => t.id === "inbox")!;
const n = tour.steps.length;

describe("tourReducer", () => {
  it("starts at the first step", () => {
    expect(tourReducer(null, { type: "start", id: "inbox" }, tour)).toEqual({ id: "inbox", index: 0 });
  });
  it("moves forward and back, and does not go before the first step", () => {
    let s: TourState = { id: "inbox", index: 0 };
    s = tourReducer(s, { type: "next" }, tour);
    expect(s).toEqual({ id: "inbox", index: 1 });
    s = tourReducer(s, { type: "back" }, tour);
    s = tourReducer(s, { type: "back" }, tour);
    expect(s).toEqual({ id: "inbox", index: 0 });
  });
  it("finishes after the last step", () => {
    expect(tourReducer({ id: "inbox", index: n - 1 }, { type: "next" }, tour)).toBeNull();
  });
  it("closes from any step", () => {
    expect(tourReducer({ id: "inbox", index: 2 }, { type: "close" }, tour)).toBeNull();
  });
  it("ignores next and back when no tour is running", () => {
    expect(tourReducer(null, { type: "next" }, tour)).toBeNull();
    expect(tourReducer(null, { type: "back" }, tour)).toBeNull();
  });
});

describe("resolveTourKey", () => {
  it("Escape always closes, even while typing", () => {
    expect(resolveTourKey({ key: "Escape" }, false)).toBe("close");
    expect(resolveTourKey({ key: "Escape" }, true)).toBe("close");
  });
  it("arrows move between steps", () => {
    expect(resolveTourKey({ key: "ArrowRight" }, false)).toBe("next");
    expect(resolveTourKey({ key: "ArrowLeft" }, false)).toBe("back");
  });
  it("never takes a key while the person is typing, or with a modifier held", () => {
    expect(resolveTourKey({ key: "ArrowRight" }, true)).toBeNull();
    expect(resolveTourKey({ key: "ArrowLeft" }, true)).toBeNull();
    expect(resolveTourKey({ key: "ArrowRight", ctrlKey: true }, false)).toBeNull();
    expect(resolveTourKey({ key: "ArrowRight", metaKey: true }, false)).toBeNull();
    expect(resolveTourKey({ key: "ArrowRight", altKey: true }, false)).toBeNull();
    expect(resolveTourKey({ key: "ArrowRight", shiftKey: true }, false)).toBeNull();
  });
  it("leaves Enter, Space, Tab and letters alone", () => {
    for (const key of ["Enter", " ", "Tab", "j", "r", "?"]) expect(resolveTourKey({ key }, false)).toBeNull();
  });
  it("does nothing for a key something else already handled", () => {
    expect(resolveTourKey({ key: "Escape", defaultPrevented: true }, false)).toBeNull();
  });
});

describe("placeCard", () => {
  const vp = { width: 1000, height: 700 };
  const card = { width: 352, height: 200 };
  it("sits below the target when there is room", () => {
    const p = placeCard({ top: 100, left: 400, width: 200, height: 40 }, card, vp);
    expect(p.side).toBe("below");
    expect(p.top).toBe(152);
    expect(p.left).toBe(Math.round(500 - 176));
  });
  it("goes above when there is no room below", () => {
    const p = placeCard({ top: 560, left: 400, width: 200, height: 40 }, card, vp);
    expect(p.side).toBe("above");
    expect(p.top).toBe(560 - 12 - 200);
  });
  it("is centred with no target, and docked to the bottom when the target leaves no room on either side", () => {
    expect(placeCard(null, card, vp).side).toBe("center");
    const big = placeCard({ top: 100, left: 100, width: 800, height: 520 }, card, vp);
    expect(big.side).toBe("bottom");
    expect(big.top + card.height).toBeLessThanOrEqual(vp.height - 12);
  });
  it("never leaves the viewport sideways", () => {
    const left = placeCard({ top: 100, left: 0, width: 20, height: 20 }, card, vp);
    expect(left.left).toBeGreaterThanOrEqual(12);
    const right = placeCard({ top: 100, left: 990, width: 10, height: 20 }, card, vp);
    expect(right.left + card.width).toBeLessThanOrEqual(vp.width - 12);
  });
  it("fits a phone: the card is no wider than the screen minus its margins", () => {
    const p = placeCard({ top: 100, left: 300, width: 80, height: 30 }, { width: 352, height: 190 }, { width: 402, height: 874 });
    expect(p.left).toBeGreaterThanOrEqual(12);
    expect(p.left + Math.min(352, 402 - 24)).toBeLessThanOrEqual(402 - 12 + 1);
  });
});

describe("spotlightBox", () => {
  it("pads the target", () => {
    expect(spotlightBox({ top: 10, left: 20, width: 100, height: 30 }, 6)).toEqual({ top: 4, left: 14, width: 112, height: 42 });
  });
});
