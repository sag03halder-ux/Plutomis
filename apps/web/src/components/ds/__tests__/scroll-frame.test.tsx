// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { ScrollFrame } from "../ScrollFrame";

/** jsdom has no layout: the frame is measured from getBoundingClientRect, innerHeight and scrollY, so those are what the tests set. */
function setViewport({ innerHeight = 900, scrollY = 0 }: { innerHeight?: number; scrollY?: number } = {}) {
  Object.defineProperty(window, "innerHeight", { configurable: true, value: innerHeight });
  Object.defineProperty(window, "scrollY", { configurable: true, value: scrollY });
}
function setTop(top: number) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ top, bottom: top, left: 0, right: 0, width: 0, height: 0, x: 0, y: top, toJSON() {} }) as DOMRect);
}

/** what a banner appearing above the frame looks like in the app shell: <body> keeps the window height (it does not resize), a content-sized ancestor of the frame gets taller and its ResizeObserver fires (only if the frame asked to watch it) */
let fireAncestorResize: (() => void) | null = null;
beforeEach(() => {
  fireAncestorResize = null;
  globalThis.ResizeObserver = class {
    private watching: Element[] = [];
    constructor(cb: () => void) { fireAncestorResize = () => { if (this.watching.some((el) => el !== document.body && el !== document.documentElement && el.contains(document.querySelector("[data-scroll-frame]")))) cb(); }; }
    observe(el: Element) { this.watching.push(el); }
    unobserve() {}
    disconnect() { this.watching = []; }
  } as unknown as typeof ResizeObserver;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ScrollFrame", () => {
  it("is as tall as the room under where it starts, and publishes that as --frame-h", () => {
    setViewport({ innerHeight: 900 });
    setTop(48);
    const { container } = render(<ScrollFrame>content</ScrollFrame>);
    const frame = container.querySelector("[data-scroll-frame]") as HTMLElement;
    expect(frame.style.height).toBe("852px");
    expect(frame.style.getPropertyValue("--frame-h")).toBe("852px");
  });

  it("counts the part of the page that is scrolled away, so a banner above it is accounted for", () => {
    // the frame sits 48px + a 40px banner down the document, and the document is scrolled 10px: on screen it starts at 78
    setViewport({ innerHeight: 900, scrollY: 10 });
    setTop(78);
    const { container } = render(<ScrollFrame>content</ScrollFrame>);
    // 78 + 10 = 88 from the top of the document
    expect((container.querySelector("[data-scroll-frame]") as HTMLElement).style.height).toBe("812px");
  });

  it("never gets shorter than minHeight (a very short window)", () => {
    setViewport({ innerHeight: 300 });
    setTop(48);
    const { container } = render(<ScrollFrame minHeight={360}>content</ScrollFrame>);
    expect((container.querySelector("[data-scroll-frame]") as HTMLElement).style.height).toBe("360px");
  });

  it("measures again when the window is resized", () => {
    setViewport({ innerHeight: 900 });
    setTop(48);
    const { container } = render(<ScrollFrame>content</ScrollFrame>);
    const frame = container.querySelector("[data-scroll-frame]") as HTMLElement;
    expect(frame.style.height).toBe("852px");
    setViewport({ innerHeight: 700 });
    act(() => { window.dispatchEvent(new Event("resize")); });
    expect(frame.style.height).toBe("652px");
    expect(frame.style.getPropertyValue("--frame-h")).toBe("652px");
  });

  it("measures again when the page above it gets taller (a banner appears): it watches the ancestors, not only the window", () => {
    setViewport({ innerHeight: 900 });
    setTop(48);
    const { container } = render(<ScrollFrame>content</ScrollFrame>);
    const frame = container.querySelector("[data-scroll-frame]") as HTMLElement;
    setTop(96);
    act(() => { fireAncestorResize?.(); });
    expect(frame.style.height).toBe("804px");
  });

  it("stops listening when it unmounts", () => {
    setViewport({ innerHeight: 900 });
    setTop(48);
    const remove = vi.spyOn(window, "removeEventListener");
    const { unmount } = render(<ScrollFrame>content</ScrollFrame>);
    unmount();
    expect(remove).toHaveBeenCalledWith("resize", expect.any(Function));
  });

  it("cancels the shell padding, does not scroll itself and lets the panes scroll", () => {
    setViewport();
    setTop(48);
    const { container } = render(<ScrollFrame className="extra">content</ScrollFrame>);
    const frame = container.querySelector("[data-scroll-frame]") as HTMLElement;
    expect(frame).toHaveClass("-m-5", "flex", "overflow-hidden", "extra");
  });

  it("lets the caller override the style without losing the height", () => {
    setViewport();
    setTop(48);
    const { container } = render(<ScrollFrame style={{ background: "red" }}>content</ScrollFrame>);
    const frame = container.querySelector("[data-scroll-frame]") as HTMLElement;
    expect(frame.style.background).toBe("red");
    expect(frame.style.height).toBe("852px");
  });
});
