import { useId } from "react";
import type { CoverPreset } from "@/lib/api/booking-api";

export const COVER_PRESET_LABELS: Record<CoverPreset, string> = { waves: "Waves", grid: "Grid", dots: "Dots", blobs: "Blobs", rays: "Rays", plain: "Plain" };

const P = (a: number) => `hsl(var(--primary) / ${a})`;

/** A small drawing of one built-in cover, for the picker. The page itself draws the full size cover; these only hint at it. Uses the page's accent. */
export function CoverPresetThumb({ preset, className }: { preset: CoverPreset; className?: string }) {
  const id = useId().replace(/:/g, "");
  return (
    <svg viewBox="0 0 200 60" preserveAspectRatio="xMidYMid slice" className={className} aria-hidden focusable="false">
      <defs>
        <linearGradient id={`g${id}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={P(0.28)} />
          <stop offset="1" stopColor={P(0.08)} />
        </linearGradient>
        <pattern id={`d${id}`} width="12" height="12" patternUnits="userSpaceOnUse">
          <circle cx="6" cy="6" r="1.8" fill={P(0.45)} />
        </pattern>
        <pattern id={`r${id}`} width="20" height="20" patternUnits="userSpaceOnUse">
          <path d="M20 0H0V20" fill="none" stroke={P(0.28)} strokeWidth="1" />
        </pattern>
      </defs>
      <rect width="200" height="60" fill={`url(#g${id})`} />
      {preset === "waves" && (
        <>
          <path d="M0 38 C 30 22, 60 52, 100 36 S 170 18, 200 32 V60 H0Z" fill={P(0.3)} />
          <path d="M0 46 C 40 34, 70 58, 110 46 S 170 36, 200 46 V60 H0Z" fill={P(0.4)} />
        </>
      )}
      {preset === "grid" && <rect width="200" height="60" fill={`url(#r${id})`} />}
      {preset === "dots" && <rect width="200" height="60" fill={`url(#d${id})`} />}
      {preset === "blobs" && (
        <>
          <ellipse cx="42" cy="22" rx="30" ry="22" fill={P(0.35)} />
          <ellipse cx="150" cy="40" rx="42" ry="24" fill={P(0.25)} />
          <ellipse cx="108" cy="8" rx="22" ry="14" fill={P(0.3)} />
        </>
      )}
      {preset === "rays" && (
        <g fill={P(0.22)}>
          <path d="M100 70 L20 -10 L50 -10Z" />
          <path d="M100 70 L80 -10 L112 -10Z" />
          <path d="M100 70 L146 -10 L178 -10Z" />
          <path d="M100 70 L210 10 L210 40Z" />
        </g>
      )}
    </svg>
  );
}
