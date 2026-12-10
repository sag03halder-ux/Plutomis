import { useState } from "react";
import { cn } from "@/lib/utils";

/** Soft token-based tints, so initials still tell people apart without raw palette colours. */
const TINTS = ["bg-primary/10 text-primary", "bg-info-bg text-info-fg", "bg-success-bg text-success-fg", "bg-neutral-bg text-neutral-fg", "bg-warning-bg text-warning-fg"];

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

/**
 * A lead's picture, or their initials. The lists used to fall back to `https://ui-avatars.com/api/?name=...` for every lead
 * without a picture: 50 extra requests to a third-party site on every page of 50 leads (slow, and blocked in some networks).
 * Initials are drawn locally. A picture that fails to load (LinkedIn picture links expire) also falls back to initials.
 */
export default function LeadAvatar({ name, src, className = "w-10 h-10" }: { name: string; src?: string | null; className?: string }) {
  const [failed, setFailed] = useState(false);
  if (src && !failed) {
    return (
      <img
        src={src}
        alt=""
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
        className={cn(className, "shrink-0 rounded-full bg-muted object-cover")}
      />
    );
  }
  const tint = TINTS[Math.abs([...name].reduce((h, c) => h * 31 + c.charCodeAt(0), 7)) % TINTS.length];
  return (
    <div aria-hidden="true" className={cn(className, tint, "flex shrink-0 items-center justify-center rounded-full text-xs font-semibold")}>
      {initials(name)}
    </div>
  );
}
