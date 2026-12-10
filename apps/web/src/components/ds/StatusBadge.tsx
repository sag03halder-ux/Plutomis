import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { toneSolid, toneSurface, type Tone } from "./tone";

/**
 * A status pill: tinted background, readable text, a leading dot, and always a word (colour is never the only signal).
 * Not interactive. For something clickable, put a Button or a link next to it.
 */
export function StatusBadge({
  tone = "neutral",
  children,
  dot = true,
  pulse = false,
  className,
}: {
  tone?: Tone;
  children: ReactNode;
  /** Leading dot. Turn off when an icon is passed as part of children. */
  dot?: boolean;
  /** Pulse the dot: for something that is happening right now. Honours reduced motion. */
  pulse?: boolean;
  className?: string;
}) {
  return (
    <span className={cn("inline-flex h-5 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 text-xs font-medium", toneSurface[tone], className)}>
      {dot && <span aria-hidden className={cn("size-1.5 rounded-full", toneSolid[tone], pulse && "pulse-dot")} />}
      {children}
    </span>
  );
}

/** Neutral label for a category or a type (list source, template category). Never a status colour. */
export function Tag({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span className={cn("inline-flex h-5 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border bg-muted/40 px-1.5 text-xs font-medium text-muted-foreground", className)}>
      {children}
    </span>
  );
}

/** A small count next to a label: "Replies 4". */
export function CountChip({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span className={cn("inline-flex min-w-5 items-center justify-center rounded-full bg-muted px-1.5 text-xs font-medium tabular-nums text-muted-foreground", className)}>
      {children}
    </span>
  );
}
