"use client";

import { createContext, useContext, useLayoutEffect, useRef, useState } from "react";

/**
 * The booking page lays itself out from the width of the box it sits in, not from the browser window. That is what lets the host's
 * settings screen show the phone and the desktop page side by side in a small frame, and it makes the page behave the same wherever
 * it is placed. Breakpoints follow the design: phone under 640, tablet to 1023, desktop above.
 */
export type PageLayout = "phone" | "tablet" | "desktop";

export const PHONE_MAX = 640;
export const TABLET_MAX = 1024;

export function layoutForWidth(width: number): PageLayout {
  if (!(width > 0)) return "desktop";
  return width < PHONE_MAX ? "phone" : width < TABLET_MAX ? "tablet" : "desktop";
}

const LayoutContext = createContext<PageLayout>("desktop");
export const LayoutProvider = LayoutContext.Provider;
export const usePageLayout = () => useContext(LayoutContext);

/** Measures an element and reports the layout for its width. `forced` wins (the preview's phone and desktop toggle). */
export function useContainerLayout<T extends HTMLElement>(forced?: PageLayout) {
  const ref = useRef<T | null>(null);
  const [measured, setMeasured] = useState<PageLayout>("desktop");
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setMeasured(layoutForWidth(el.getBoundingClientRect().width));
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return { ref, layout: forced ?? measured };
}
