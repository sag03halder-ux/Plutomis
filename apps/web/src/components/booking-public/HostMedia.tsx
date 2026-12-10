"use client";

import { useCallback, useId, useState } from "react";
import type { CoverPreset } from "@/lib/api/booking-api";
import { avatarArt, coverPresetOf, initialsOf, resolveImageUrl } from "@/lib/booking-public-media";
import { cn } from "@/lib/utils";

/**
 * The pictures of a booking page. Every one is optional: a missing or broken image is replaced by art drawn here from the page
 * accent (initials avatar, generated cover), so the page always looks finished and never shows a broken-image icon.
 */

const W = 1600;
const H = 480;
const WHITE = "#fff";

function wave(y: number, amp: number, phase: number, period: number): string {
  const pts: string[] = [];
  for (let x = 0; x <= W; x += 40) pts.push(`${x},${(y + Math.sin((x / period) * Math.PI * 2 + phase) * amp).toFixed(1)}`);
  return `M${pts.join(" L")} L${W},${H} L0,${H} Z`;
}

/** An SVG cover built from the accent token only. Six presets; each fills a 1600 x 480 canvas and survives being cropped. */
export function GeneratedCover({ preset, className }: { preset: CoverPreset | null | undefined; className?: string }) {
  const kind = coverPresetOf(preset);
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  const g = (n: string) => `${n}-${id}`;
  const accent = { stopColor: "hsl(var(--primary))" };
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid slice" className={cn("block size-full", className)} aria-hidden="true" focusable="false" data-cover={kind}>
      <defs>
        <linearGradient id={g("base")} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" style={accent} />
          <stop offset="1" style={accent} />
        </linearGradient>
        <linearGradient id={g("shade")} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#000" stopOpacity="0" />
          <stop offset="1" stopColor="#000" stopOpacity="0.38" />
        </linearGradient>
        <radialGradient id={g("glow")} cx="0.14" cy="0.1" r="0.7">
          <stop offset="0" stopColor={WHITE} stopOpacity="0.42" />
          <stop offset="1" stopColor={WHITE} stopOpacity="0" />
        </radialGradient>
        <radialGradient id={g("fade")} cx="0.78" cy="0.3" r="0.8">
          <stop offset="0" stopColor={WHITE} stopOpacity="1" />
          <stop offset="1" stopColor={WHITE} stopOpacity="0" />
        </radialGradient>
        <mask id={g("mask")}>
          <rect width={W} height={H} fill={`url(#${g("fade")})`} />
        </mask>
        <filter id={g("blur")} x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="70" />
        </filter>
        <pattern id={g("grid")} width="64" height="64" patternUnits="userSpaceOnUse">
          <path d="M64 0H0V64" fill="none" stroke={WHITE} strokeOpacity="0.5" strokeWidth="1.5" />
        </pattern>
      </defs>
      <rect width={W} height={H} fill={`url(#${g("base")})`} />
      <rect width={W} height={H} fill={`url(#${g("shade")})`} />

      {kind === "waves" && (
        <g>
          <rect width={W} height={H} fill={`url(#${g("glow")})`} />
          {[0, 1, 2, 3, 4].map((i) => (
            <path key={i} d={wave(190 + i * 55, 26 + i * 5, i * 1.3, 520 + i * 90)} fill={WHITE} fillOpacity={0.06 + i * 0.035} />
          ))}
          <path d={wave(430, 14, 0.4, 380)} fill="#000" fillOpacity="0.12" />
        </g>
      )}

      {kind === "grid" && (
        <g>
          <rect width={W} height={H} fill={`url(#${g("glow")})`} />
          <g mask={`url(#${g("mask")})`}>
            <rect width={W} height={H} fill={`url(#${g("grid")})`} opacity="0.55" />
            {[
              [1088, 64],
              [1216, 192],
              [960, 256],
              [1344, 128],
              [1152, 320],
              [1408, 256],
              [896, 128],
            ].map(([x, y]) => (
              <rect key={`${x}-${y}`} x={x} y={y} width="64" height="64" fill={WHITE} fillOpacity="0.16" />
            ))}
          </g>
        </g>
      )}

      {kind === "dots" && (
        <g>
          <rect width={W} height={H} fill={`url(#${g("glow")})`} />
          {Array.from({ length: 16 * 51 }, (_, n) => {
            const cx = 16 + (n % 51) * 32;
            const cy = 16 + Math.floor(n / 51) * 32;
            const d = Math.hypot(cx - 1180, cy - 110);
            const r = Math.max(0, 12.5 * (1 - d / 1050));
            return r > 1.2 ? <circle key={n} cx={cx} cy={cy} r={r.toFixed(1)} fill={WHITE} fillOpacity="0.5" /> : null;
          })}
        </g>
      )}

      {kind === "blobs" && (
        <g>
          <g filter={`url(#${g("blur")})`}>
            <circle cx="260" cy="120" r="260" fill={WHITE} fillOpacity="0.34" />
            <circle cx="760" cy="430" r="230" fill="#000" fillOpacity="0.26" />
            <circle cx="1220" cy="110" r="250" fill={WHITE} fillOpacity="0.3" />
            <circle cx="1500" cy="420" r="200" fill={WHITE} fillOpacity="0.2" />
          </g>
          <path d="M1010 480C1040 380 1130 340 1220 372 1310 404 1330 480 1330 480Z" fill={WHITE} fillOpacity="0.1" />
          <path d="M80 480C100 420 170 390 240 410 310 430 340 480 340 480Z" fill={WHITE} fillOpacity="0.1" />
        </g>
      )}

      {kind === "rays" && (
        <g>
          {Array.from({ length: 22 }, (_, i) => {
            const a0 = (-100 + i * 8.6) * (Math.PI / 180);
            const a1 = a0 + (4.3 * Math.PI) / 180;
            const ox = 1380;
            const oy = 620;
            const L = 1900;
            const p = (a: number) => `${(ox + Math.cos(a) * L).toFixed(0)},${(oy + Math.sin(a) * L).toFixed(0)}`;
            return <path key={i} d={`M${ox},${oy} L${p(a0)} L${p(a1)} Z`} fill={WHITE} fillOpacity={0.05 + (i % 3) * 0.035} />;
          })}
          <circle cx="1380" cy="620" r="320" fill={WHITE} fillOpacity="0.12" />
          <circle cx="1380" cy="620" r="190" fill={WHITE} fillOpacity="0.12" />
          <rect width={W} height={H} fill={`url(#${g("glow")})`} />
        </g>
      )}

      {kind === "plain" && (
        <g>
          <rect width={W} height={H} fill={`url(#${g("glow")})`} />
          <ellipse cx="1300" cy="520" rx="720" ry="260" fill={WHITE} fillOpacity="0.1" />
        </g>
      )}
    </svg>
  );
}

/**
 * The cover band: an uploaded picture, or the generated one when there is none or it will not load. A soft wash at the bottom
 * melts it into the card. The band has a fixed height, so nothing moves while the picture arrives.
 */
export function HostCover({ url, preset, apiBase, height, className }: { url: string | null | undefined; preset: CoverPreset | null | undefined; apiBase: string; height: number; className?: string }) {
  const src = resolveImageUrl(url, apiBase);
  const [failed, setFailed] = useState<string | null>(null);
  const showImage = !!src && failed !== src;
  return (
    <div className={cn("relative w-full overflow-hidden bg-muted", className)} style={{ height }} data-testid="host-cover">
      {showImage ? (
        <img src={src} alt="" width={1600} height={480} decoding="async" onError={() => setFailed(src)} className="absolute inset-0 size-full object-cover" />
      ) : (
        <GeneratedCover preset={preset} className="absolute inset-0" />
      )}
      <div className="pointer-events-none absolute inset-0 bg-black/0 dark:bg-black/25" aria-hidden />
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-2/5 bg-gradient-to-t from-card/45 via-card/10 to-transparent" aria-hidden />
    </div>
  );
}

/**
 * The host's face. An uploaded photo fades in over the generated initials avatar, so there is something drawn from the first frame
 * and a photo that fails to load simply leaves the avatar in place.
 */
export function HostAvatar({ name, url, apiBase, size, className }: { name: string; url?: string | null; apiBase: string; size: number; className?: string }) {
  const src = resolveImageUrl(url, apiBase);
  const [failed, setFailed] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<string | null>(null);
  const showImage = !!src && failed !== src;
  const art = avatarArt(name || "?");
  const ref = useCallback(
    (img: HTMLImageElement | null) => {
      if (img && img.complete && img.naturalWidth > 0) setLoaded(img.currentSrc || img.src);
    },
    [],
  );
  return (
    <div
      className={cn("relative shrink-0 overflow-hidden rounded-[28%] bg-card shadow-[0_6px_20px_-6px_rgb(0_0_0/0.35)] ring-4 ring-card", className)}
      style={{ width: size, height: size }}
      data-testid="host-avatar"
    >
      <div className="absolute inset-0 flex items-center justify-center font-semibold tracking-tight text-primary-foreground" style={{ background: art.background, fontSize: Math.round(size * 0.36) }} aria-hidden={showImage ? true : undefined} role={showImage ? undefined : "img"} aria-label={showImage ? undefined : name}>
        {showImage ? <span aria-hidden>{initialsOf(name)}</span> : initialsOf(name)}
      </div>
      {showImage && (
        <img
          ref={ref}
          src={src}
          alt={name}
          width={512}
          height={512}
          decoding="async"
          onLoad={(e) => setLoaded(e.currentTarget.currentSrc || e.currentTarget.src)}
          onError={() => setFailed(src)}
          className={cn("absolute inset-0 size-full object-cover transition-opacity duration-200 motion-reduce:transition-none", loaded ? "opacity-100" : "opacity-0")}
        />
      )}
    </div>
  );
}

/** The company logo as a small chip beside the headline. A logo that will not load is left out. */
export function LogoChip({ url, apiBase, label }: { url: string | null | undefined; apiBase: string; label: string }) {
  const src = resolveImageUrl(url, apiBase);
  const [failed, setFailed] = useState<string | null>(null);
  if (!src || failed === src) return null;
  return (
    <span className="inline-flex h-7 items-center rounded-lg border bg-white px-2 shadow-sm" data-testid="logo-chip">
      <img src={src} alt={label} height={20} style={{ height: 20, maxWidth: 96, width: "auto" }} decoding="async" onError={() => setFailed(src)} className="block object-contain" />
    </span>
  );
}
