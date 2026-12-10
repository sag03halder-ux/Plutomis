/** The browser Fullscreen API as an optional extra: feature-detected, never required. */
import { useCallback, useEffect, useState } from "react";

type FsDoc = Document & { webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => Promise<void>; webkitFullscreenEnabled?: boolean };
type FsEl = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> };

export function fullscreenSupported(doc: FsDoc | undefined = typeof document === "undefined" ? undefined : (document as FsDoc)): boolean {
  if (!doc) return false;
  return !!(doc.fullscreenEnabled || doc.webkitFullscreenEnabled);
}

const current = (doc: FsDoc) => doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;

export function useBrowserFullscreen(): { supported: boolean; active: boolean; toggle: () => void; exit: () => void } {
  const [supported] = useState(() => fullscreenSupported());
  const [active, setActive] = useState(false);
  useEffect(() => {
    if (!supported) return;
    const sync = () => setActive(!!current(document as FsDoc));
    sync();
    document.addEventListener("fullscreenchange", sync);
    document.addEventListener("webkitfullscreenchange", sync);
    return () => {
      document.removeEventListener("fullscreenchange", sync);
      document.removeEventListener("webkitfullscreenchange", sync);
    };
  }, [supported]);
  const exit = useCallback(() => {
    const d = document as FsDoc;
    if (!current(d)) return;
    void (d.exitFullscreen?.() ?? d.webkitExitFullscreen?.())?.catch?.(() => undefined);
  }, []);
  const toggle = useCallback(() => {
    const d = document as FsDoc;
    if (current(d)) return exit();
    const el = d.documentElement as FsEl;
    void (el.requestFullscreen?.() ?? el.webkitRequestFullscreen?.())?.catch?.(() => undefined); // refused (no user gesture, policy): nothing happens
  }, [exit]);
  // leaving the page leaves browser fullscreen too
  useEffect(() => exit, [exit]);
  return { supported, active, toggle, exit };
}
