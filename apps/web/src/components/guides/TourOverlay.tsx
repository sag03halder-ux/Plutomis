import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { TourDef } from "@/content/guides/tours";
import { isTypingTarget, placeCard, resolveTourKey, spotlightBox, type Box } from "@/lib/guides/tour";
import { cn } from "@/lib/utils";

const CARD_WIDTH = 352;

const reducedMotion = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function visibleBox(el: Element | null): Box | null {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return null;
  return { top: r.top, left: r.left, width: r.width, height: r.height };
}

/** Finds the step's target, and keeps looking for a moment: the screen may still be loading when the tour starts. */
function useTarget(selector: string | undefined, key: string): { box: Box | null; el: Element | null } {
  const [found, setFound] = useState<{ box: Box | null; el: Element | null }>({ box: null, el: null });
  const raf = useRef(0);
  const measure = useCallback(() => {
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(() => {
      const el = selector ? safeQuery(selector) : null;
      setFound((prev) => {
        const box = visibleBox(el);
        if (prev.el === el && sameBox(prev.box, box)) return prev;
        return { box, el: box ? el : null };
      });
    });
  }, [selector]);

  useEffect(() => {
    measure();
    if (!selector) return;
    // look again for up to three seconds while the page is still drawing
    const tries = window.setInterval(measure, 250);
    const stop = window.setTimeout(() => window.clearInterval(tries), 3000);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.clearInterval(tries);
      window.clearTimeout(stop);
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
      cancelAnimationFrame(raf.current);
    };
  }, [measure, selector, key]);
  return found;
}

const safeQuery = (selector: string): Element | null => {
  try { return document.querySelector(selector); } catch { return null; }
};
const sameBox = (a: Box | null, b: Box | null) => (a === b) || (!!a && !!b && Math.abs(a.top - b.top) < 0.5 && Math.abs(a.left - b.left) < 0.5 && Math.abs(a.width - b.width) < 0.5 && Math.abs(a.height - b.height) < 0.5);

/**
 * The spotlight and the card of a running tour. It sits above the page but takes no clicks itself: the dim layer ignores the pointer, so
 * the person can keep using the screen while the tour is open. Escape closes it, the arrow keys move between steps (not while typing), and
 * Skip is on every step. With reduced motion there is no movement or fade.
 */
export function TourOverlay({ tour, index, onNext, onBack, onClose }: { tour: TourDef; index: number; onNext: () => void; onBack: () => void; onClose: () => void }) {
  const step = tour.steps[index]!;
  const last = index === tour.steps.length - 1;
  const titleId = useId();
  const bodyId = useId();
  const card = useRef<HTMLDivElement>(null);
  const { box, el } = useTarget(step.target, `${tour.id}:${index}`);
  const [size, setSize] = useState({ width: CARD_WIDTH, height: 190 });
  const [viewport, setViewport] = useState({ width: window.innerWidth, height: window.innerHeight });
  const motion = !reducedMotion();

  // bring the target into view once it is found (instantly when motion is reduced)
  const scrolled = useRef<Element | null>(null);
  useEffect(() => {
    if (!el || scrolled.current === el) return;
    scrolled.current = el;
    const r = el.getBoundingClientRect();
    if (r.top < 72 || r.bottom > window.innerHeight - 24) el.scrollIntoView({ block: "center", behavior: motion ? "smooth" : "auto" });
  }, [el, motion]);
  useEffect(() => { scrolled.current = null; }, [index]);

  useLayoutEffect(() => {
    const c = card.current;
    if (c) setSize({ width: c.offsetWidth, height: c.offsetHeight });
  }, [index, box, viewport]);
  useEffect(() => {
    const on = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);

  // the card takes focus on each step, so a keyboard user lands on it; Tab then moves on through the page as usual
  useEffect(() => { card.current?.focus({ preventScroll: true }); }, [index]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const action = resolveTourKey(e, isTypingTarget(e.target));
      if (!action) return;
      if (action === "close") { onClose(); return; }
      if (action === "next") { e.preventDefault(); onNext(); return; }
      if (index > 0) { e.preventDefault(); onBack(); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [index, onBack, onClose, onNext]);

  const place = placeCard(box, size, viewport);
  const spot = box ? spotlightBox(box) : null;

  return createPortal(
    <div className="pointer-events-none fixed inset-0 z-[60]" data-testid="tour-overlay">
      {spot && (
        <div
          aria-hidden
          data-testid="tour-spotlight"
          className={cn("absolute rounded-lg ring-2 ring-primary", motion && "transition-[top,left,width,height] duration-200 ease-out")}
          style={{ top: spot.top, left: spot.left, width: spot.width, height: spot.height, boxShadow: "0 0 0 9999px rgb(0 0 0 / 0.42)" }}
        />
      )}
      <div
        ref={card}
        role="dialog"
        aria-modal="false"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        tabIndex={-1}
        data-testid="tour-card"
        data-side={place.side}
        className={cn(
          "pointer-events-auto absolute w-[min(22rem,calc(100vw-1.5rem))] rounded-xl border bg-popover p-4 text-popover-foreground shadow-xl outline-none focus-visible:ring-2 focus-visible:ring-ring",
          motion && "transition-[top,left] duration-200 ease-out",
        )}
        style={{ top: place.top, left: place.left }}
      >
        <div className="flex items-start justify-between gap-3">
          <p className="text-xs font-medium text-muted-foreground" aria-live="polite">{tour.title}: step {index + 1} of {tour.steps.length}</p>
          <Button type="button" variant="ghost" size="icon" className="-mr-1.5 -mt-1.5 size-7 text-muted-foreground" aria-label="Close tour" onClick={onClose}><XIcon /></Button>
        </div>
        <h2 id={titleId} className="mt-1 text-base font-semibold leading-snug">{step.title}</h2>
        <p id={bodyId} className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{step.body}</p>
        <div className="mt-4 flex items-center justify-between gap-2">
          <Button type="button" variant="ghost" size="sm" className="text-muted-foreground" onClick={onClose}>Skip tour</Button>
          <div className="flex items-center gap-2">
            {index > 0 && <Button type="button" variant="outline" size="sm" onClick={onBack}>Back</Button>}
            <Button type="button" size="sm" onClick={onNext}>{last ? "Done" : "Next"}</Button>
          </div>
        </div>
        <div className="mt-3 flex justify-center gap-1.5" aria-hidden>
          {tour.steps.map((_, i) => <span key={i} className={cn("h-1.5 rounded-full", i === index ? "w-4 bg-primary" : "w-1.5 bg-muted-foreground/30")} />)}
        </div>
      </div>
    </div>,
    document.body,
  );
}
