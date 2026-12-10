import type { ReactNode } from "react";
import { useStickyRails } from "@/components/ds/useStickyRails";
import { cn } from "@/lib/utils";

/**
 * The frame of every "add people" screen. On a desktop: the setup (source and audience) and the preview on the left, the
 * audience rail on the right, sticky. Below `lg` the order is setup, rail, preview, one column, so the number and the
 * import buttons sit between the filters and the results and nothing is drawn twice.
 */
export function TargetingLayout({
  setup,
  rail,
  results,
  className,
}: {
  setup: ReactNode;
  rail?: ReactNode;
  results?: ReactNode;
  className?: string;
}) {
  // the audience rail stays in view beside a long setup and results list
  useStickyRails(!!rail);
  return (
    <div className={cn("grid gap-4", rail ? "lg:grid-cols-[minmax(0,1fr)_21rem] lg:gap-x-6 lg:items-start" : "", className)}>
      <div className="min-w-0 space-y-4">{setup}</div>
      {rail && <aside aria-label="Audience" className="min-w-0 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:sticky lg:top-4 lg:max-h-[calc(100svh-2rem)] lg:overflow-y-auto">{rail}</aside>}
      {results && <div className={cn("min-w-0", rail && "lg:col-start-1 lg:row-start-2")}>{results}</div>}
    </div>
  );
}
