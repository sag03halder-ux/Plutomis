// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { installBrowserStubs } from "./jsdom-stubs";
import { LeadQualityBreakdown } from "../LeadQualityBreakdown";

beforeAll(installBrowserStubs);
afterEach(cleanup);

const leads = [
  { score_grade: "A", location: "Berlin", industry: "Software" },
  { score_grade: "a", location: "Berlin", industry: "Software" },
  { score_grade: "B", location: "Paris", industry: "Finance" },
  { score_grade: "Z", location: "", industry: "" },
  {},
];

describe("LeadQualityBreakdown", () => {
  it("says so with no leads", () => {
    render(<LeadQualityBreakdown leads={[]} />);
    expect(screen.getByText("No lead data available.")).toBeTruthy();
  });
  it("counts grades (unknown grades count as F) and averages the score", () => {
    render(<LeadQualityBreakdown leads={leads} />);
    // A twice, B once, and F twice (the unknown grade "Z" and the lead with no grade)
    const legend = screen.getAllByText(/^Grade [A-F]$/).map((e) => e.parentElement!.textContent);
    expect(legend).toEqual(["Grade A2", "Grade B1", "Grade F2"]);
    expect(screen.getByText("Avg Score")).toBeTruthy();
    // (2*95 + 82 + 2*40) / 5 = 70.4
    expect(screen.getByText("70.4")).toBeTruthy();
  });
  it("lists the top locations and industries with counts, Unknown for missing", () => {
    render(<LeadQualityBreakdown leads={leads} />);
    expect(screen.getByText("Top Locations")).toBeTruthy();
    expect(screen.getByText("Top Industries")).toBeTruthy();
    expect(screen.getAllByText("Berlin").length).toBe(1);
    expect(screen.getAllByText("Unknown").length).toBe(2);
    expect(screen.getByText("Software")).toBeTruthy();
  });
});
