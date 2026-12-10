import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Whether a scrolling box has more below what is on screen. The sidebar's list sits above a pinned footer, so on a short window the
 * last items slid behind the footer with nothing to say there was more: the box gets a soft fade at the bottom while there is more.
 */
export function useScrollFade<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);
  const [moreBelow, setMoreBelow] = useState(false);
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    setMoreBelow(el.scrollHeight - el.scrollTop - el.clientHeight > 4);
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    measure();
    el.addEventListener("scroll", measure, { passive: true });
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    for (const child of Array.from(el.children)) ro?.observe(child);
    window.addEventListener("resize", measure);
    return () => {
      el.removeEventListener("scroll", measure);
      ro?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [measure]);
  return { ref, moreBelow, remeasure: measure };
}
