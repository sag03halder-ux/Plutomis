"use client";

/**
 * Keeps an action bar (unsaved changes, setup steps, turn on) in view at the bottom of the screen over the page's content column.
 * `position: sticky` cannot do it here: the shell's <main> has overflow set but does not itself scroll (the document does), so a
 * sticky child never sticks. The bar is fixed to the viewport instead, placed over the column it belongs to (measured from an
 * in-flow spacer, so it follows the sidebar opening and closing), and the spacer keeps the last content clear of it.
 */
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

export function PinnedBar({ show = true, children }: { show?: boolean; children: ReactNode }) {
  const anchor = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ left: number; width: number } | null>(null);

  useLayoutEffect(() => {
    if (!show) return;
    const el = anchor.current;
    if (!el) return;
    const update = () => {
      const r = el.getBoundingClientRect();
      setBox((b) => (b && b.left === r.left && b.width === r.width ? b : { left: r.left, width: r.width }));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    ro.observe(document.body);
    window.addEventListener("resize", update);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [show]);

  if (!show) return null;
  return (
    <div ref={anchor} className="h-24" data-pinned-bar-spacer>
      <div className="fixed z-30" style={{ left: box?.left ?? 0, width: box?.width ?? "100%", bottom: "max(1rem, env(safe-area-inset-bottom))" }}>
        {children}
      </div>
    </div>
  );
}
