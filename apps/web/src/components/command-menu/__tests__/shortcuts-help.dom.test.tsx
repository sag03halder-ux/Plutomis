// @vitest-environment jsdom
/**
 * The shortcuts panel is longer than a laptop or phone screen (7 groups). It sat in the middle of the window with no height limit, so its top and
 * bottom were cut off (2026-12-03). The panel must be capped to the window with the title pinned and the list scrolling; the real-browser
 * measurement (panel inside the window at 1366x700, 1280x560 and 390x700) was done by hand, this guards the classes that do it.
 */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import ShortcutsHelp from "@/components/command-menu/ShortcutsHelp";
import { SHORTCUTS } from "@/lib/shortcuts";

afterEach(() => cleanup());

describe("ShortcutsHelp", () => {
  it("caps the panel to the window and scrolls the list inside it", () => {
    render(<ShortcutsHelp open onOpenChange={() => {}} />);
    const panel = screen.getByRole("dialog");
    expect(panel.className).toContain("max-h-[calc(100dvh-2rem)]");
    expect(panel.className).toContain("flex-col");
    const list = screen.getByTestId("shortcuts-list");
    expect(list.className).toContain("overflow-y-auto");
    expect(list.className).toContain("min-h-0");
  });

  it("keeps the title outside the scrolling list", () => {
    render(<ShortcutsHelp open onOpenChange={() => {}} />);
    expect(screen.getByTestId("shortcuts-list").contains(screen.getByText("Keyboard shortcuts"))).toBe(false);
  });

  it("still lists every shortcut", () => {
    render(<ShortcutsHelp open onOpenChange={() => {}} />);
    const items = screen.getByTestId("shortcuts-list").querySelectorAll("li");
    expect(items.length).toBe(SHORTCUTS.length);
  });
});
