// @vitest-environment jsdom
/** A profile picture whose link expired (LinkedIn links do) shows the initials, not a broken-image icon. */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PictureOrFallback } from "@/components/ds/PictureOrFallback";

afterEach(cleanup);
const fb = <span data-testid="initials">SO</span>;

describe("PictureOrFallback", () => {
  it("shows the picture while it loads fine", () => {
    render(<PictureOrFallback src="https://media.licdn.com/a.jpg" alt="Sam" fallback={fb} />);
    expect(screen.getByRole("img", { name: "Sam" })).toBeTruthy();
    expect(screen.queryByTestId("initials")).toBeNull();
  });
  it("falls back to the initials when the picture fails to load", () => {
    render(<PictureOrFallback src="https://media.licdn.com/expired.jpg" alt="Sam" fallback={fb} />);
    fireEvent.error(screen.getByRole("img", { name: "Sam" }));
    expect(screen.getByTestId("initials")).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
  });
  it("shows the initials when there is no address at all", () => {
    render(<PictureOrFallback src={null} fallback={fb} />);
    expect(screen.getByTestId("initials")).toBeTruthy();
  });
  it("tries again when the address changes", () => {
    const { rerender } = render(<PictureOrFallback src="https://x/old.jpg" alt="Sam" fallback={fb} />);
    fireEvent.error(screen.getByRole("img", { name: "Sam" }));
    expect(screen.getByTestId("initials")).toBeTruthy();
    rerender(<PictureOrFallback src="https://x/new.jpg" alt="Sam" fallback={fb} />);
    expect(screen.getByRole("img", { name: "Sam" }).getAttribute("src")).toBe("https://x/new.jpg");
  });
});
