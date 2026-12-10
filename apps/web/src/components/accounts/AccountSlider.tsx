"use client";

import * as SliderPrimitive from "@radix-ui/react-slider";
import { cn } from "@/lib/utils";

/**
 * A slider with one thumb (a limit) or two (a range). Each thumb has its own accessible name, the keyboard works the way a
 * native slider does (arrows, Page Up and Down, Home and End), and the thumb is large enough to grab on a phone.
 * It only reports the value; it never saves.
 */
export function AccountSlider({
  value,
  onValueChange,
  min,
  max,
  step = 1,
  thumbLabels,
  valueText,
  minStepsBetweenThumbs,
  className,
}: {
  value: number[];
  onValueChange: (v: number[]) => void;
  min: number;
  max: number;
  step?: number;
  /** One accessible name per thumb. */
  thumbLabels: string[];
  /** Spoken value for a thumb, for example "100 connection requests a week". */
  valueText?: (v: number, index: number) => string;
  minStepsBetweenThumbs?: number;
  className?: string;
}) {
  return (
    <SliderPrimitive.Root
      value={value}
      onValueChange={onValueChange}
      min={min}
      max={max}
      step={step}
      minStepsBetweenThumbs={minStepsBetweenThumbs}
      className={cn("relative flex h-8 w-full touch-none select-none items-center", className)}
    >
      <SliderPrimitive.Track className="relative h-2 w-full grow overflow-hidden rounded-full bg-muted">
        <SliderPrimitive.Range className="absolute h-full rounded-full bg-primary" />
      </SliderPrimitive.Track>
      {value.map((v, i) => (
        <SliderPrimitive.Thumb
          key={i}
          aria-label={thumbLabels[i]}
          aria-valuetext={valueText?.(v, i)}
          className="block size-5 rounded-full border-2 border-primary bg-background shadow-sm transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none"
        />
      ))}
    </SliderPrimitive.Root>
  );
}
