import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

const WIDTHS = {
  /** Dashboards and wide tables. */
  wide: "max-w-[1280px]",
  /** Lists and detail pages. */
  default: "max-w-5xl",
  /** Forms, settings, documents. */
  narrow: "max-w-3xl",
  /** Inbox, canvas, boards: the page manages its own width. */
  full: "max-w-none",
} as const;

export type PageWidth = keyof typeof WIDTHS;

/**
 * Centres a page at one of four widths. The app shell supplies the outer gutter, so this adds none; stack sections
 * with `gap-6` (the default here).
 */
export function PageContainer({ width = "default", className, children }: { width?: PageWidth; className?: string; children: ReactNode }) {
  return <div className={cn("mx-auto flex w-full min-w-0 flex-col gap-6", WIDTHS[width], className)}>{children}</div>;
}
