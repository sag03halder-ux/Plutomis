import { describe, expect, it } from "vitest";
import { pathIntro } from "@/components/guides/PathCard";

describe("pathIntro", () => {
  it("counts the steps the same way as the done counter: optional ones apart (was: Seven steps beside '5 of 6 done')", () => {
    const steps = [{}, { optional: true }, {}, {}, {}, {}, {}];
    expect(pathIntro(steps)).toBe("Six steps, plus one optional step,");
  });
  it("has no tail when nothing is optional", () => {
    expect(pathIntro([{}, {}, {}])).toBe("Three steps");
    expect(pathIntro([{}])).toBe("One step");
  });
});
