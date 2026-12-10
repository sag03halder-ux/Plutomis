"use client";

/**
 * The blobatar itself. This file is the only importer of the library, so it ends up in its own chunk (CopilotAvatar loads it lazily). The eyes
 * follow the pointer anywhere on the window: the hook listens once on the window and writes CSS variables on the SVG, so there is no React render per
 * mouse move, and it parks (no frames) when the pointer is still.
 */

import { useEffect, useLayoutEffect, useRef } from "react";
import { Blobatar } from "@blobatar/react";
import { useGaze } from "@blobatar/react/gaze";
import { thinking as thinkingFace } from "blobatar/expression";
import "blobatar/motion.css";
import "blobatar/gaze.css"; // required: without it the eyes hold still
import { COPILOT_FACE_NAME, COPILOT_GAZE, COPILOT_LOOK } from "@/lib/copilot-avatar";

type GazeRef = (node: SVGSVGElement | HTMLImageElement | null) => void;

/**
 * Hands the avatar's <svg> to the gaze hook. The adapter's Blobatar is a plain function component written for React 19, where `ref` is a prop; on
 * React 18 (this app) a ref on it never reaches the SVG, so the hook would never find the eyes. This looks the SVG up inside our own wrapper instead,
 * and only re-attaches when the element really changed (re-attaching restarts the driver and the eyes would snap to the centre).
 */
export function attachGaze(host: ParentNode | null, ref: GazeRef, last: { node: Element | null }): void {
  const node = host?.querySelector("svg") ?? null;
  if (node === last.node) return;
  last.node = node;
  ref(node as SVGSVGElement | null);
}

/** Moving avatar: idle animation plus eyes that look at the pointer. */
function LiveAvatar({ seed, size, thinking }: { seed: string; size: number; thinking: boolean }) {
  const { ref } = useGaze(COPILOT_GAZE);
  const host = useRef<HTMLSpanElement>(null);
  const last = useRef<{ node: Element | null }>({ node: null });
  useLayoutEffect(() => { attachGaze(host.current, ref, last.current); }); // every render: cheap, and a no-op while the SVG is the same element
  useLayoutEffect(() => () => { last.current.node = null; ref(null); }, [ref]);
  // "thinking" is blobatar's own loader face (eyes trading places); it only plays while Xupy is working
  return <span ref={host} className="contents"><Blobatar name={COPILOT_FACE_NAME} animate={thinking ? "always" : "hover"} size={size} expression={thinking ? thinkingFace : undefined} {...COPILOT_LOOK} aria-hidden focusable={false} /></span>;
}

/** Still avatar for people who asked for less motion (and for the first paint on devices without a fine pointer). */
function StillAvatar({ seed, size }: { seed: string; size: number }) {
  return <Blobatar name={COPILOT_FACE_NAME} size={size} {...COPILOT_LOOK} alt="" aria-hidden />;
}

export default function CopilotBlobatar({ seed, size, still, thinking = false }: { seed: string; size: number; still: boolean; thinking?: boolean }) {
  const host = useRef<HTMLSpanElement>(null);
  // A hidden tab pauses the idle animation (the browser already stops painting it; this also stops the animation clock).
  useEffect(() => {
    if (still) return;
    const el = host.current;
    if (!el) return;
    const sync = () => { el.dataset.paused = document.hidden ? "true" : "false"; };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, [still]);
  return (
    <span ref={host} data-copilot-blobatar className="contents">
      {still ? <StillAvatar seed={seed} size={size} /> : <LiveAvatar seed={seed} size={size} thinking={thinking} />}
    </span>
  );
}
