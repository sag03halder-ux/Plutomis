// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { LeadIntelligence } from "../lead-intelligence";

afterEach(cleanup);

const grades = [
  { grade: "elite", label: "Elite Lead", count: 12, percent: 30, bar: "bg-emerald-500", text: "text-emerald-500" },
  { grade: "cold", label: "Cold Lead", count: 28, percent: 70, bar: "bg-muted-foreground", text: "text-muted-foreground" },
];

describe("LeadIntelligence", () => {
  it("says what is missing instead of drawing zeros", () => {
    render(<LeadIntelligence />);
    expect(screen.getByText("No at-risk leads detected.")).toBeTruthy();
    expect(screen.getByText("No graded leads yet.")).toBeTruthy();
    expect(screen.getByText("No recent leads.")).toBeTruthy();
    expect(screen.getByText("0 High Risk")).toBeTruthy();
  });
  it("shows the grade distribution with the counts it was given", () => {
    render(<LeadIntelligence gradeDistribution={grades} />);
    expect(screen.getByText("Elite Lead")).toBeTruthy();
    expect(screen.getByText("12")).toBeTruthy();
    expect(screen.getByText("28")).toBeTruthy();
    expect(screen.getByText("40")).toBeTruthy(); // total in the header chip
  });
  it("lists at-risk leads, counts the high ones, and gives each a chance from the churn score", () => {
    render(
      <LeadIntelligence
        atRiskLeads={[
          { id: "1", name: "Ada Lovelace", company: "Engines", riskLevel: "high", daysSinceContact: 14, churnScore: 0.8 },
          { id: "2", name: "Grace Hopper", company: "", riskLevel: "low", daysSinceContact: 0 },
        ]}
      />,
    );
    expect(screen.getByText("1 High Risk")).toBeTruthy();
    expect(screen.getByText("Ada Lovelace")).toBeTruthy();
    expect(screen.getByText("20%")).toBeTruthy(); // 1 - 0.8
    expect(screen.getByText("50%")).toBeTruthy(); // no churn score: 50
    expect(screen.getByText("2w ago")).toBeTruthy();
    expect(screen.getByText("Today")).toBeTruthy();
  });
  it("lists top scored leads with their grade as an accessible icon", () => {
    render(<LeadIntelligence recentLeads={[{ id: "r1", name: "Alan Turing", grade: "hot", company: "Bletchley" }]} />);
    expect(screen.getByText("Alan Turing")).toBeTruthy();
    expect(screen.getByRole("img", { name: "Hot Lead" })).toBeTruthy();
  });
});
