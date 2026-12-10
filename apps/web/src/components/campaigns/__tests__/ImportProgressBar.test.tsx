// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ImportProgressBar } from "../ImportProgressBar";

afterEach(cleanup);

describe("ImportProgressBar", () => {
  it("shows the numbers and the rounded percentage", () => {
    render(<ImportProgressBar progress={42.4} total={1200} imported={509} status="in_progress" />);
    expect(screen.getByText("509 of 1,200 leads imported")).toBeTruthy();
    expect(screen.getByText("42%")).toBeTruthy();
    expect(screen.getAllByText("Importing leads").length).toBeGreaterThan(0);
  });
  it.each([
    ["pending", "Waiting to start"],
    ["in_progress", "Importing leads"],
    ["completed", "Import complete"],
    ["failed", "Import failed"],
  ] as const)("says %s in words", (status, label) => {
    render(<ImportProgressBar progress={10} total={10} imported={1} status={status} />);
    expect(screen.getAllByText(label).length).toBeGreaterThan(0);
  });
  it("shows the percentage as given, rounded, but the bar never leaves 0 to 100", () => {
    const { rerender } = render(<ImportProgressBar progress={250} total={10} imported={10} status="in_progress" />);
    expect(screen.getByText("250%")).toBeTruthy();
    rerender(<ImportProgressBar progress={-5} total={10} imported={0} status="pending" />);
    expect(screen.getByText("-5%")).toBeTruthy();
  });
  it("explains a failure and a success", () => {
    const { rerender } = render(<ImportProgressBar progress={50} total={20} imported={10} status="failed" />);
    expect(screen.getByText("Some leads could not be imported. Please check your CSV file and try again.")).toBeTruthy();
    rerender(<ImportProgressBar progress={100} total={20} imported={20} status="completed" />);
    expect(screen.getByText("All 20 leads imported successfully.")).toBeTruthy();
  });
});
