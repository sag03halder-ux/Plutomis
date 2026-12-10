import { useLayoutEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * A page frame that is exactly as tall as the room under the header, for a page of panes that each scroll on their own
 * (the Docs tree and the open doc). The page itself does not scroll, so the panes meet the screen edges: the frame cancels
 * the shell padding.
 *
 * Why it exists: in the app shell the document scrolls, not <main> (see PinnedBar), so a pane cannot be "as tall as the
 * screen" with plain CSS. The height is measured from where the frame starts, so a banner above it (billing, credits) is
 * accounted for, and is also published as `--frame-h` for a child that needs a `max-height` of its own.
 *
 * A side list that sits inside a page that scrolls normally does not need a frame: see `useStickyRails`.
 */
export function useFillViewport<T extends HTMLElement>(minHeight = 360) {
  const ref = useRef<T>(null);
  const [height, setHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    const measure = () => {
      const el = ref.current;
      if (!el) return;
      const top = el.getBoundingClientRect().top + window.scrollY;
      setHeight(Math.max(minHeight, Math.floor(window.innerHeight - top)));
    };
    measure();
    window.addEventListener("resize", measure);
    // a banner appearing above the frame moves it down without resizing it or the window (<body> keeps the window height), but it makes
    // the content-sized ancestors taller, so watch the whole chain up to <body>
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    if (observer) for (let n = ref.current?.parentElement; n; n = n.parentElement) observer.observe(n);
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, [minHeight]);
  return { ref, height };
}

export function ScrollFrame({
  minHeight,
  className,
  children,
  style,
  ...rest
}: { minHeight?: number; className?: string; children: ReactNode } & Omit<HTMLAttributes<HTMLDivElement>, "children">) {
  const { ref, height } = useFillViewport<HTMLDivElement>(minHeight);
  const frameStyle = { ...(height ? { height, ["--frame-h" as string]: `${height}px` } : {}), ...style } as CSSProperties;
  return (
    // -m-5 cancels the shell padding so the panes meet the edges; the panes scroll, the frame does not
    <div ref={ref} data-scroll-frame="" className={cn("-m-5 flex overflow-hidden", className)} style={frameStyle} {...rest}>
      {children}
    </div>
  );
}
