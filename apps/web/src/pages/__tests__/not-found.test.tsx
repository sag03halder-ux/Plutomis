// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import NotFoundPage from "@/pages/NotFound";

afterEach(cleanup);

describe("NotFoundPage", () => {
  it("says the page is not found, names the address and offers the way back (was: silently sent to Today)", () => {
    render(<MemoryRouter initialEntries={["/this-page-does-not-exist"]}><NotFoundPage /></MemoryRouter>);
    expect(screen.getByText("Page not found")).toBeTruthy();
    expect(screen.getByText("/this-page-does-not-exist")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Go to Today" }).getAttribute("href")).toBe("/today");
  });
  it("shortens a very long address", () => {
    const long = "/" + "a".repeat(120);
    render(<MemoryRouter initialEntries={[long]}><NotFoundPage /></MemoryRouter>);
    expect(screen.queryByText(long)).toBeNull();
    expect(screen.getByText(/\.\.\.$/)).toBeTruthy();
  });
});
