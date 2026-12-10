import { describe, expect, it } from "vitest";
import { LIMITS } from "@plutomis/shared-constants";
import {
  DEFAULT_DELAYS,
  EMAIL_DAILY,
  KIND_KEY,
  LINKEDIN_KINDS,
  clampEmailDaily,
  emailNeedsRiskConfirm,
  emailPresetValue,
  emailSafetyNote,
  levelFor,
  linkedInNeedsRiskConfirm,
  linkedInPreset,
  linkedInSafetyNote,
  matchingEmailPreset,
  matchingPreset,
  pacingSentence,
  perDayEstimate,
  presetValue,
  raisedBeyondSafe,
  resolveDelays,
  sameDelays,
  sameWeekly,
  type WeeklyLimits,
} from "../limits-model";

const w = (c: number, m: number, i: number): WeeklyLimits => ({ connection: c, message: m, inmail: i });

describe("presets", () => {
  it("are drawn from the registry: half the default, the default, halfway to the maximum", () => {
    expect(linkedInPreset("gentle")).toEqual(w(50, 50, 50));
    expect(linkedInPreset("balanced")).toEqual(w(100, 100, 100));
    expect(linkedInPreset("faster")).toEqual(w(150, 150, 150));
  });
  it("never go outside the range the server enforces", () => {
    for (const k of LINKEDIN_KINDS) {
      const { min, max } = LIMITS[KIND_KEY[k]];
      for (const id of ["gentle", "balanced", "faster"] as const) {
        const v = presetValue(KIND_KEY[k], id);
        expect(v).toBeGreaterThanOrEqual(min);
        expect(v).toBeLessThanOrEqual(max);
        expect(Number.isInteger(v)).toBe(true);
      }
    }
  });
  it("rise from Gentle to Balanced to Faster", () => {
    for (const k of LINKEDIN_KINDS) {
      const key = KIND_KEY[k];
      expect(presetValue(key, "gentle")).toBeLessThan(presetValue(key, "balanced"));
      expect(presetValue(key, "balanced")).toBeLessThan(presetValue(key, "faster"));
    }
  });
  it("match exactly or are custom", () => {
    expect(matchingPreset(w(100, 100, 100))).toBe("balanced");
    expect(matchingPreset(w(50, 50, 50))).toBe("gentle");
    expect(matchingPreset(w(100, 100, 110))).toBeNull();
  });
  it("email presets are 25, 50 and 100 a day", () => {
    expect([emailPresetValue("gentle"), emailPresetValue("balanced"), emailPresetValue("faster")]).toEqual([25, 50, 100]);
    expect(matchingEmailPreset(50)).toBe("balanced");
    expect(matchingEmailPreset(51)).toBeNull();
  });
});

describe("safety note thresholds", () => {
  it("is steady up to the default, raised to halfway to the maximum, high beyond", () => {
    expect(levelFor(100, 100, 200)).toBe("steady");
    expect(levelFor(101, 100, 200)).toBe("raised");
    expect(levelFor(150, 100, 200)).toBe("raised");
    expect(levelFor(151, 100, 200)).toBe("high");
    expect(levelFor(200, 100, 200)).toBe("high");
  });
  it("takes the worst of the three limits", () => {
    expect(linkedInSafetyNote(w(50, 50, 50)).level).toBe("steady");
    expect(linkedInSafetyNote(w(100, 100, 100)).level).toBe("steady");
    expect(linkedInSafetyNote(w(100, 120, 100)).level).toBe("raised");
    expect(linkedInSafetyNote(w(100, 100, 200)).level).toBe("high");
  });
  it("changes tone with the level and never claims a measurement", () => {
    expect(linkedInSafetyNote(w(100, 100, 100)).tone).toBe("success");
    expect(linkedInSafetyNote(w(150, 100, 100)).tone).toBe("warning");
    expect(linkedInSafetyNote(w(200, 200, 200)).tone).toBe("danger");
    for (const n of [w(50, 50, 50), w(150, 150, 150), w(200, 200, 200)].map(linkedInSafetyNote)) {
      expect(n.detail).toContain("not a measurement");
      expect(n.detail + n.title).not.toMatch(/—|–/);
    }
  });
  it("is steady for email up to 50 a day and escalates past 50 and 75", () => {
    expect(emailSafetyNote(50).level).toBe("steady");
    expect(emailSafetyNote(51).level).toBe("raised");
    expect(emailSafetyNote(75).level).toBe("raised");
    expect(emailSafetyNote(76).level).toBe("high");
  });
});

describe("raising a limit past the safe range", () => {
  it("asks only when a value ends above the default AND was raised by this edit", () => {
    expect(linkedInNeedsRiskConfirm(w(100, 100, 100), w(110, 100, 100))).toBe(true);
    expect(linkedInNeedsRiskConfirm(w(100, 100, 100), w(90, 100, 100))).toBe(false);
    expect(linkedInNeedsRiskConfirm(w(100, 100, 100), w(100, 100, 100))).toBe(false);
  });
  it("does not ask again for an account that already sat above the range, unless it goes higher", () => {
    expect(linkedInNeedsRiskConfirm(w(150, 100, 100), w(150, 60, 100))).toBe(false);
    expect(linkedInNeedsRiskConfirm(w(150, 100, 100), w(160, 100, 100))).toBe(true);
    expect(raisedBeyondSafe(w(150, 100, 100), w(160, 120, 100))).toEqual(["connection", "message"]);
  });
  it("works the same for email (above 50 a day)", () => {
    expect(emailNeedsRiskConfirm(50, 60)).toBe(true);
    expect(emailNeedsRiskConfirm(50, 50)).toBe(false);
    expect(emailNeedsRiskConfirm(80, 70)).toBe(false);
    expect(emailNeedsRiskConfirm(10, 40)).toBe(false);
  });
});

describe("pacing", () => {
  it("estimates the day from the weekly limit the way the server does", () => {
    expect(perDayEstimate(100)).toBe(14);
    expect(perDayEstimate(10)).toBe(1);
    expect(perDayEstimate(200)).toBe(28);
  });
  it("says the range in plain words", () => {
    expect(pacingSentence("connection", [10, 200])).toContain("Waits a random 10 to 200 seconds between invitations");
    expect(pacingSentence("message", [30, 30])).toBe("Waits 30 seconds between messages.");
    expect(pacingSentence("inmail", [1, 1])).toBe("Waits 1 second between InMails.");
  });
  it("fills missing stored delays with the defaults and puts min before max", () => {
    expect(resolveDelays({})).toEqual(DEFAULT_DELAYS);
    expect(resolveDelays({ connection_min_delay: 30, connection_max_delay: 90 })).toMatchObject({ connection_min_delay: 30, connection_max_delay: 90, message_min_delay: 10 });
    expect(resolveDelays({ message_min_delay: 120, message_max_delay: 20 })).toMatchObject({ message_min_delay: 20, message_max_delay: 120 });
  });
});

describe("dirty checks and email clamp", () => {
  it("compare numbers one by one", () => {
    expect(sameWeekly(w(1, 2, 3), w(1, 2, 3))).toBe(true);
    expect(sameWeekly(w(1, 2, 3), w(1, 2, 4))).toBe(false);
    expect(sameDelays(DEFAULT_DELAYS, { ...DEFAULT_DELAYS })).toBe(true);
    expect(sameDelays(DEFAULT_DELAYS, { ...DEFAULT_DELAYS, inmail_max_delay: 199 })).toBe(false);
  });
  it("clamps the daily email limit into 1 to 500 and falls back to 50 for junk", () => {
    expect(clampEmailDaily(0)).toBe(EMAIL_DAILY.min);
    expect(clampEmailDaily(9999)).toBe(EMAIL_DAILY.max);
    expect(clampEmailDaily("abc")).toBe(50);
    expect(clampEmailDaily(42.9)).toBe(42);
  });
});
