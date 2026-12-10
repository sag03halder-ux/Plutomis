import { useLayoutEffect } from "react";

const ATTR = "data-sticky-rails";

/**
 * Lets a side list, nav or preview rail stay in view (`position: sticky`) from the `lg` breakpoint up, while the page keeps
 * scrolling the way it always did.
 *
 * Why it is needed: the shell's <main> has `overflow: auto`, which makes it the scroll container of everything inside it, so a
 * sticky child sticks to <main>. <main> never scrolls (the document does), so the child never sticks. While a page that
 * wants a sticky rail is open, this marks <main> and the shell switches it to `overflow: clip` (from `lg` up). Clip clips the
 * same way but is not a scroll container, so sticky then measures against the window, which is what the rails are written for
 * (`top-4`, `max-h-[calc(100svh-2rem)]`). Below `lg` nothing changes. Browsers without `overflow: clip` ignore it and the rail
 * simply scrolls with the page as before.
 *
 * Call it in the component that owns the rail. Several callers on one page are counted, and the mark is removed when the last
 * one unmounts. It also needs every element between <main> and the rail to be free of its own `overflow` (auto, scroll, hidden).
 */
export function useStickyRails(enabled = true) {
  useLayoutEffect(() => {
    if (!enabled) return;
    const main = document.getElementById("main");
    if (!main) return;
    main.setAttribute(ATTR, String(Number(main.getAttribute(ATTR) ?? 0) + 1));
    return () => {
      const left = Number(main.getAttribute(ATTR) ?? 1) - 1;
      if (left > 0) main.setAttribute(ATTR, String(left));
      else main.removeAttribute(ATTR);
    };
  }, [enabled]);
}
