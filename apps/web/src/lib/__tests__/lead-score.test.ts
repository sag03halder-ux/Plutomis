import { describe, expect, it } from "vitest";
import { gradeForScore, resolveGrade, scoreBreakdown, SCORE_GRADES, SCORE_MAX, SCORE_PARTS } from "../lead-score";

describe("score scale", () => {
  it("the four parts add up to 100", () => {
    expect(SCORE_MAX).toBe(100);
    expect(SCORE_PARTS.map((p) => p.max)).toEqual([30, 30, 20, 20]);
  });

  it("grades follow the scoring service: elite 80+, hot 60+, warm 40+, cold below", () => {
    expect(gradeForScore(100).key).toBe("elite");
    expect(gradeForScore(80).key).toBe("elite");
    expect(gradeForScore(79).key).toBe("hot");
    expect(gradeForScore(60).key).toBe("hot");
    expect(gradeForScore(59).key).toBe("warm");
    expect(gradeForScore(40).key).toBe("warm");
    expect(gradeForScore(39).key).toBe("cold");
    expect(gradeForScore(0).key).toBe("cold");
    expect(SCORE_GRADES.map((g) => g.min)).toEqual([80, 60, 40, 0]);
  });
});

describe("scoreBreakdown", () => {
  it("shows each part against its own maximum, not as a percentage of 100", () => {
    const b = scoreBreakdown({ profile_score: 30, engagement_score: 0, activity_score: 0, intent_score: 0, total_score: 30, score_grade: "cold" })!;
    expect(b.total).toBe(30);
    expect(b.parts[0]).toMatchObject({ label: "Profile fit", value: 30, max: 30, percent: 100 }); // full, not 30%
    expect(b.parts[1]).toMatchObject({ value: 0, percent: 0 });
    expect(b.grade.key).toBe("cold");
  });

  it("the total equals the sum of the parts when no total is stored", () => {
    const b = scoreBreakdown({ profile_score: 20, engagement_score: 15, activity_score: 10, intent_score: 5 })!;
    expect(b.total).toBe(50);
    expect(b.grade.key).toBe("warm");
  });

  it("clamps a part to its maximum and the total to 100", () => {
    const b = scoreBreakdown({ profile_score: 99, engagement_score: 99, activity_score: 99, intent_score: 99, total_score: 400 })!;
    expect(b.parts.map((p) => p.value)).toEqual([30, 30, 20, 20]);
    expect(b.total).toBe(100);
    expect(b.grade.key).toBe("elite");
  });

  it("returns null when there is nothing to show, and tolerates missing parts", () => {
    expect(scoreBreakdown(null)).toBeNull();
    expect(scoreBreakdown({})).toBeNull();
    expect(scoreBreakdown({ total_score: 12 })!.total).toBe(12);
    expect(scoreBreakdown({ profile_score: 10, engagement_score: null })!.parts[1].value).toBe(0);
  });

  it("an unknown stored grade falls back to the grade the total earns", () => {
    expect(resolveGrade("A", 85).key).toBe("elite");
    expect(resolveGrade("HOT", 10).key).toBe("hot");
    expect(resolveGrade(undefined, 65).key).toBe("hot");
  });
});
