"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

interface Props {
  children: ReactNode;
  /** Classes of the outer box (border, radius, background). */
  className?: string;
  /** Classes of the scrolling element. */
  scrollClassName?: string;
}

/**
 * A horizontally scrolling box that says so: a soft shadow shows on each edge that has more content behind it, and the
 * scrollbar stays visible. Used for the CRM tables and the deals board, so they scroll inside themselves and never
 * widen the page.
 */
export function ScrollHint({ children, className, scrollClassName }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });

  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setEdges((cur) => (cur.left === left && cur.right === right ? cur : { left, right }));
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    // the content changes size when rows load or columns change
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, [measure]);

  return (
    <div className={cn("relative min-w-0", className)}>
      <div ref={ref} onScroll={measure} className={cn("w-full overflow-x-auto", scrollClassName)}>
        {children}
      </div>
      <div aria-hidden="true" className={cn("pointer-events-none absolute inset-y-0 left-0 w-5 bg-gradient-to-r from-foreground/15 to-transparent transition-opacity", edges.left ? "opacity-100" : "opacity-0")} />
      <div aria-hidden="true" className={cn("pointer-events-none absolute inset-y-0 right-0 w-5 bg-gradient-to-l from-foreground/15 to-transparent transition-opacity", edges.right ? "opacity-100" : "opacity-0")} />
    </div>
  );
}
