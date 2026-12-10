import { useEffect, useState } from "react";

/** The four shapes of the inbox (design doc section 3). */
export type InboxLayout = "desktop" | "laptop" | "tablet" | "phone";

export function layoutForWidth(width: number): InboxLayout {
  if (width >= 1280) return "desktop";
  if (width >= 1024) return "laptop";
  if (width >= 768) return "tablet";
  return "phone";
}

/**
 * The shape for the room the inbox really has. The app sidebar sits beside it, so a 1024 px window leaves about 770 px: the design doc widths
 * are about the window, and these are the same four shapes measured on the room that is left. Until the room is measured the window decides.
 */
export function layoutForRoom(room: number): InboxLayout {
  if (room >= 1100) return "desktop";
  if (room >= 860) return "laptop";
  if (room >= 660) return "tablet";
  return "phone";
}

export function useInboxLayout(room: number): InboxLayout {
  return room > 0 ? layoutForRoom(room) : layoutForWidth(typeof window === "undefined" ? 1440 : window.innerWidth);
}

/** A value kept in localStorage as a per-browser convenience; the screen works when storage is unavailable. */
export function usePersistedState<T>(key: string, initial: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? initial : (JSON.parse(raw) as T);
    } catch {
      return initial;
    }
  });
  const set = (v: T) => {
    setValue(v);
    try {
      localStorage.setItem(key, JSON.stringify(v));
    } catch {
      /* not remembered */
    }
  };
  return [value, set];
}

/** The width of an element, kept current with a ResizeObserver (the inbox sits beside the app sidebar, so the window is wider than the room it has). */
export function useElementWidth(ref: React.RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return width;
}
