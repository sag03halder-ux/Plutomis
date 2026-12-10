import { describe, expect, it } from "vitest";
import { pickSides, sidePoint, type Box } from "../canvas/route";

const box = (x: number, y: number, w = 200, h = 100): Box => ({ x, y, w, h });

describe("pickSides", () => {
  it("joins right to left for a card that sits to the right", () => {
    expect(pickSides(box(0, 0), box(400, 0))).toEqual({ out: "r", in: "l" });
  });

  it("joins left to right for a card that sits to the left", () => {
    expect(pickSides(box(400, 0), box(0, 0))).toEqual({ out: "l", in: "r" });
  });

  it("joins bottom to top for a card below", () => {
    expect(pickSides(box(0, 0), box(0, 400))).toEqual({ out: "b", in: "t" });
  });

  it("joins top to bottom for a card above", () => {
    expect(pickSides(box(0, 400), box(0, 0))).toEqual({ out: "t", in: "b" });
  });

  it("prefers a side by side run for a diagonal that is not clearly vertical", () => {
    // dx 300, dy 200: 300 * 0.7 = 210 >= 200
    expect(pickSides(box(0, 0), box(300, 200))).toEqual({ out: "r", in: "l" });
    // dx 280, dy 200: 196 < 200, so vertical wins
    expect(pickSides(box(0, 0), box(280, 200))).toEqual({ out: "b", in: "t" });
  });

  it("treats the exact tie (0.7 * dx equal to dy) as horizontal", () => {
    // dx 100, dy 70 -> 70 >= 70
    expect(pickSides(box(0, 0, 100, 100), box(100, 70, 100, 100))).toEqual({ out: "r", in: "l" });
  });

  it("is a left to right line for two cards at exactly the same spot", () => {
    expect(pickSides(box(50, 50), box(50, 50))).toEqual({ out: "r", in: "l" });
  });

  it("uses the centres, so overlapping cards of different sizes still get a stable answer", () => {
    // the small card sits inside the big one, slightly right of its centre
    expect(pickSides(box(0, 0, 400, 300), box(220, 130, 40, 40))).toEqual({ out: "r", in: "l" });
    // and slightly below the centre
    expect(pickSides(box(0, 0, 400, 300), box(190, 200, 40, 40))).toEqual({ out: "b", in: "t" });
  });

  it("returns null while a size is unknown", () => {
    expect(pickSides(box(0, 0, 0, 0), box(400, 0))).toBeNull();
    expect(pickSides(box(0, 0), box(400, 0, 200, 0))).toBeNull();
    expect(pickSides(box(0, 0, Number.NaN, 100), box(400, 0))).toBeNull();
    expect(pickSides(box(0, 0), box(Number.POSITIVE_INFINITY, 0))).toBeNull();
    expect(pickSides(box(0, 0, -5, 100), box(400, 0))).toBeNull();
  });

  it("is symmetric: swapping the cards swaps the sides", () => {
    const a = box(10, 20, 220, 90);
    const b = box(500, 260, 180, 120);
    const ab = pickSides(a, b)!;
    const ba = pickSides(b, a)!;
    expect(ab.out).toBe(ba.in);
    expect(ab.in).toBe(ba.out);
  });
});

describe("sidePoint", () => {
  const b = box(100, 200, 80, 40);
  it("is the middle of each side", () => {
    expect(sidePoint(b, "t")).toEqual({ x: 140, y: 200 });
    expect(sidePoint(b, "b")).toEqual({ x: 140, y: 240 });
    expect(sidePoint(b, "l")).toEqual({ x: 100, y: 220 });
    expect(sidePoint(b, "r")).toEqual({ x: 180, y: 220 });
  });
});
