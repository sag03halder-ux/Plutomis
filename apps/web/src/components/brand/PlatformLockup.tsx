import { cn } from "@/lib/utils";
import { LOCKUP } from "./lockup-data";

/** The Plutomis palette as the logo uses it: Plutonic Blue rings always; letters and the dot Cosmic Black on light grounds, Frozen White on dark. */
export const PLUTOMIS_COLORS = { blue: "#008CFF", cosmic: "#080C16", frozen: "#F8FAFF" } as const;

const INK = "fill-[#080C16] dark:fill-[#F8FAFF]";
const RING = "stroke-[#008CFF]";
/** Optical sizing: below 48 px the rings get the brand's heavier weight (4.6) so thin anti-aliased strokes keep their contrast. */
const ringWeight = (px: number) => (px < 48 ? 4.6 : 3.6);

function Bloom({ px }: { px: number }) {
  const { rings, radius, dot } = LOCKUP.bloom;
  return (
    <>
      {rings.map(([cx, cy]) => (
        <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r={radius} fill="none" className={RING} strokeWidth={ringWeight(px)} />
      ))}
      <circle cx={50} cy={50} r={dot} className={INK} />
    </>
  );
}

/**
 * The Plutomis logo: the Bloom in front, then "plutomis" in the brand's own letterforms (see scripts/build-plutomis-lockup.mjs).
 * Vector, so it is sharp at every size; the `dark` class on <html> switches the ink. `height` is in px; the width follows.
 * Shown only for the platform's own default brand (see logoKind): a white-label brand never sees it.
 */
export function PlatformLockup({ height = 30, className }: { height?: number; className?: string }) {
  const width = Math.round((height * LOCKUP.width) / LOCKUP.height);
  return (
    <svg
      viewBox={LOCKUP.viewBox}
      width={width}
      height={height}
      role="img"
      aria-label="Plutomis"
      data-logo="lockup"
      className={cn("block shrink-0", className)}
    >
      <g transform={LOCKUP.bloom.transform}>
        <Bloom px={height} />
      </g>
      <g transform={LOCKUP.text.transform} className={INK}>
        <path d={LOCKUP.text.letters} />
        <path fillRule="evenodd" d={LOCKUP.text.o} />
      </g>
    </svg>
  );
}

/** The Bloom alone, in the same colours (the collapsed sidebar). `size` is in px. */
export function PlatformBloom({ size = 28, className }: { size?: number; className?: string }) {
  return (
    <svg viewBox="17 15 66 70" width={size} height={size} role="img" aria-label="Plutomis" data-logo="bloom" className={cn("block shrink-0", className)}>
      <Bloom px={size} />
    </svg>
  );
}
