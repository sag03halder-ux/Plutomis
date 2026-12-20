import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ballPath, BALL_FACE_Y, eyePath, restBody, restFace } from "@/lib/pluto/face";
import { Mind } from "@/lib/pluto/mind";
import { canRest, PLUTO_REST_AFTER_MS, PlutoBall } from "../PlutoBall";

describe("PlutoBall (the website's Pluto)", () => {
  it("draws the website's resting body and eyes in the first paint", () => {
    const out = renderToStaticMarkup(<PlutoBall still />);
    expect(out).toContain(ballPath(restBody()));
    expect(out).toContain(eyePath(restFace(), -1, BALL_FACE_Y));
    expect(out).toContain(eyePath(restFace(), 1, BALL_FACE_Y));
    expect(out).toContain('aria-hidden="true"');
  });
  it("rests only when nobody is there, it is not working and its eyes are open", () => {
    const later = PLUTO_REST_AFTER_MS + 1;
    expect(canRest(later, 0, false, 0)).toBe(true);
    expect(canRest(later, 0, true, 0)).toBe(false); // working
    expect(canRest(later, 0, false, 0.5)).toBe(false); // would stop with its eyes half shut
    expect(canRest(PLUTO_REST_AFTER_MS - 1, 0, false, 0)).toBe(false);
  });
  it("looks towards the pointer", () => {
    const look = (x: number) => {
      const mind = new Mind(() => 0.5);
      let yaw = 0;
      for (let t = 0; t < 900; t += 16) { mind.pointer({ x, y: 0 }, t); yaw = mind.step(t, 0.016, { x: 0, y: 0, r: 20, face: BALL_FACE_Y }).face.yaw; }
      return yaw;
    };
    expect(look(400)).toBeGreaterThan(0.2);
    expect(look(-400)).toBeLessThan(-0.2);
  });
  it.each([["face", "dbc224111542808cb9d0a8b935ad64207500176d178ac3b03cfbebc25fd7aa56"], ["mind", "f3b02e88e2e44112085225de9ab0470aa8804d0a5f502885c928791263f26c87"]])("lib/pluto/%s.ts is the website's file, unchanged below the first line", (name, hash) => {
    const source = readFileSync(join(__dirname, `../../../lib/pluto/${name}.ts`), "utf8");
    expect(createHash("sha256").update(source.slice(source.indexOf("\n") + 1)).digest("hex")).toBe(hash);
  });
});
