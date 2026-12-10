"use client";

import { useEffect, useRef, useState } from "react";
import { ExternalLinkIcon, LinkIcon, MapPinIcon, PhoneIcon, VideoIcon } from "lucide-react";
import { LOCATION_LABELS } from "@/lib/calendar-view";
import { cn } from "@/lib/utils";

/** One icon per kind of place a meeting happens (no per-meeting pictures: the icon is the picture). */
export function LocationIcon({ kind, className }: { kind: string; className?: string }) {
  const cls = cn("size-4 shrink-0", className);
  if (kind === "meet") return <VideoIcon className={cls} aria-hidden />;
  if (kind === "phone") return <PhoneIcon className={cls} aria-hidden />;
  if (kind === "in_person") return <MapPinIcon className={cls} aria-hidden />;
  if (kind === "external_link") return <ExternalLinkIcon className={cls} aria-hidden />;
  return <LinkIcon className={cls} aria-hidden />;
}

export const locationLabel = (kind: string) => LOCATION_LABELS[kind] ?? "Online";

/** The 150 ms transition, the 200 ms fade and slide between steps: all of it off when the visitor asks for less motion. */
export const STEP_IN = "animate-in fade-in-0 slide-in-from-bottom-1 duration-200 motion-reduce:animate-none";

/**
 * The heading of a step. It takes focus when the step changes (not on the first draw), so a screen reader or keyboard user lands
 * on what is new instead of staying on a button that is no longer there.
 */
export function StepHeading({ children, as: Tag = "h2", className, focusOnMount = false }: { children: React.ReactNode; as?: "h1" | "h2" | "h3"; className?: string; focusOnMount?: boolean }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focusOnMount) ref.current?.focus();
  }, [focusOnMount]);
  return (
    <Tag ref={ref} tabIndex={-1} className={cn("text-xl font-semibold tracking-tight outline-none", className)}>
      {children}
    </Tag>
  );
}

/** Whether the browser says it has a connection. */
export function useOnline(): boolean {
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine !== false));
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);
  return online;
}

/** Rules that the visual design needs and Tailwind cannot say: the self-drawing check and the entrance of the confirmed screen. */
export function BookingStyles() {
  return (
    <style>{`
@keyframes bk-draw { to { stroke-dashoffset: 0; } }
@keyframes bk-pop { 0% { transform: scale(.7); opacity: 0; } 60% { transform: scale(1.06); opacity: 1; } 100% { transform: scale(1); opacity: 1; } }
@keyframes bk-ring { 0% { transform: scale(.8); opacity: .5; } 100% { transform: scale(1.5); opacity: 0; } }
.bk-pop { animation: bk-pop 420ms cubic-bezier(.2,.8,.2,1) both; }
.bk-ring { animation: bk-ring 900ms 150ms ease-out both; }
.bk-check { stroke-dasharray: 34; stroke-dashoffset: 34; animation: bk-draw 380ms 260ms cubic-bezier(.4,0,.2,1) forwards; }
.bk-strip { scrollbar-width: none; }
.bk-strip::-webkit-scrollbar { display: none; }
@media (prefers-reduced-motion: reduce) {
  .bk-pop, .bk-ring { animation: none; }
  .bk-ring { opacity: 0; }
  .bk-check { animation: none; stroke-dashoffset: 0; }
}
`}</style>
  );
}
