"use client";

/**
 * Xupy's face: a blobatar seeded from the workspace and Xupy's name, so it is the same every time for a workspace. The library loads
 * in its own chunk; until it arrives a plain circle of the same size holds the place, so nothing flashes empty or shifts. With "reduce motion" on,
 * the face is still and does not follow the pointer.
 */

import { lazy, Suspense, useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { copilotAvatarSeed } from "@/lib/copilot-avatar";

const CopilotBlobatar = lazy(() => import("./CopilotBlobatar"));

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

export function AvatarPlaceholder({ size, className }: { size: number; className?: string }) {
  return <span aria-hidden data-testid="copilot-avatar-placeholder" className={cn("block shrink-0 rounded-full bg-[#95e1ff]", className)} style={{ width: size, height: size }} />;
}

export function CopilotAvatar({ workspaceId, name, size = 48, thinking = false, live = true, className }: { workspaceId: string | null | undefined; name: string; size?: number; thinking?: boolean; live?: boolean; className?: string }) {
  const reduced = usePrefersReducedMotion();
  const seed = copilotAvatarSeed(workspaceId, name);
  return (
    <span data-testid="copilot-avatar" data-motion={reduced ? "reduced" : live ? "live" : "still"} data-seed={seed} data-thinking={thinking && !reduced ? "true" : undefined} className={cn("relative inline-flex aspect-square shrink-0 items-center justify-center overflow-hidden rounded-full", className)} style={{ width: size, height: size }}>
      <Suspense fallback={<AvatarPlaceholder size={size} />}>
        <CopilotBlobatar seed={seed} size={size} still={reduced || !live} thinking={thinking} />
      </Suspense>
    </span>
  );
}
