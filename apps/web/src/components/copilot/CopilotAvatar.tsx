"use client";

/**
 * Pluto's face in the app: the website's Pluto (PlutoBall, lib/pluto) on the website's blue sky, the same for every workspace. It is an inline SVG,
 * so it is there on the first paint. With "reduce motion" on, the face is still and does not follow the pointer.
 */

import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { PlutoBall } from "./PlutoBall";

const QUERY = "(prefers-reduced-motion: reduce)";

/** True when the person asked the system for less motion; follows changes while the page is open. */
export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => (typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(QUERY).matches : false));
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(QUERY);
    const on = () => setReduced(mq.matches);
    on();
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);
  return reduced;
}

export function CopilotAvatar({ size = 48, thinking = false, live = true, className }: { size?: number; thinking?: boolean; live?: boolean; className?: string }) {
  const reduced = usePrefersReducedMotion();
  return (
    <span data-testid="copilot-avatar" data-motion={reduced ? "reduced" : live ? "live" : "still"} data-thinking={thinking && !reduced ? "true" : undefined} className={cn("pluto-sky relative inline-flex aspect-square shrink-0 items-center justify-center overflow-hidden rounded-full", className)} style={{ width: size, height: size }}>
      <PlutoBall className="size-full" still={reduced || !live} thinking={thinking} />
    </span>
  );
}
