// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { SequenceRail } from "../flow/SequenceRail";
import { ModalShell } from "../flow/ModalShell";
import { stubRadixDom } from "./jsdom-setup";

// jsdom has no layout, so these tests pin the structure that makes the rail sticky and scrollable (classes, order,
// keyboard, scroll-into-view). The real layout (sticky position, own scrollbar, no double scrollbar) is measured in a
// browser: see the Playwright run in the PR description.

const scrollIntoView = vi.fn();
beforeAll(() => {
  stubRadixDom();
  Element.prototype.scrollIntoView = scrollIntoView;
});
afterEach(() => {
  cleanup();
  scrollIntoView.mockClear();
});

const items = (n: number) => Array.from({ length: n }, (_, i) => ({ title: `Message ${i + 1}`, meta: `${i + 1} days after the previous`, empty: false }));

function Rail({ n = 12, onAdd = vi.fn(), onRemove = vi.fn() }: { n?: number; onAdd?: () => void; onRemove?: (i: number) => void }) {
  const [selected, setSelected] = useState(0);
  return <SequenceRail heading="Sequence" items={items(n)} selected={selected} addLabel="Add message" onSelect={setSelected} onRemove={onRemove} onAdd={onAdd} />;
}

describe("SequenceRail: sticky with its own scroll", () => {
  it("keeps the heading and the Add button outside the scrolling list, inside a sticky box capped to the modal body", () => {
    render(<Rail />);
    const nav = screen.getByRole("navigation", { name: "Sequence" });
    const sticky = nav.firstElementChild as HTMLElement;
    expect(sticky.className).toContain("md:sticky");
    expect(sticky.className).toContain("md:top-0");
    expect(sticky.className).toContain("md:max-h-[100cqh]");
    const list = screen.getByRole("list");
    expect(list.className).toContain("md:overflow-y-auto");
    expect(list.className).toContain("md:min-h-0");
    expect(list.className).toContain("md:overscroll-contain");
    // The Add button is a sibling of the list, so it never scrolls away with the steps.
    expect(list.contains(screen.getByRole("button", { name: "Add message" }))).toBe(false);
    expect(sticky.contains(list)).toBe(true);
  });

  it("is reachable with the keyboard in reading order: Add, then each step and its remove button", async () => {
    const user = userEvent.setup();
    render(<Rail n={3} />);
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add message" }));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /^1Message 1/ }));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Remove Message 1" }));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /^2Message 2/ }));
  });

  it("selects on click and marks the current step", async () => {
    const user = userEvent.setup();
    render(<Rail n={4} />);
    await user.click(screen.getByRole("button", { name: /^3Message 3/ }));
    expect(screen.getByRole("button", { name: /^3Message 3/ }).getAttribute("aria-current")).toBe("true");
    expect(screen.getByRole("button", { name: /^1Message 1/ }).getAttribute("aria-current")).toBeNull();
  });

  it("scrolls the selected step into view inside the list when the selection or the list changes", async () => {
    const user = userEvent.setup();
    render(<Rail n={12} />);
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: "nearest", inline: "nearest" });
    scrollIntoView.mockClear();
    await user.click(screen.getByRole("button", { name: /^9Message 9/ }));
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView.mock.instances[0]).toBe(screen.getByRole("button", { name: /^9Message 9/ }));
  });
});

describe("ModalShell: the body is the one scroller", () => {
  const body = () => screen.getByText("content").parentElement as HTMLElement;

  it("tall (xl) size makes the body a size container so the rail can be 100cqh, and it is the only overflow-y-auto box", () => {
    render(
      <ModalShell open onOpenChange={() => {}} title="T" description="D">
        <div>content</div>
      </ModalShell>,
    );
    expect(body().className).toContain("overflow-y-auto");
    expect(body().className).toContain("[container-type:size]");
  });

  it("the short (md) size is NOT a size container (it would collapse to zero height)", () => {
    render(
      <ModalShell open onOpenChange={() => {}} title="T" description="D" size="md">
        <div>content</div>
      </ModalShell>,
    );
    expect(body().className).toContain("overflow-y-auto");
    expect(body().className).not.toContain("container-type");
  });
});
