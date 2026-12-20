"use client";

/**
 * Pluto, drawn with the website's own face and attention (lib/pluto, the same files): the same white planet, pill eyes, blink, smile and wobble.
 * This is the website's src/components/PlutoBall.tsx with what an app that stays open all day needs on top:
 *  - `still`: one resting drawing, no frames and no listeners (reduced motion, older answers);
 *  - `thinking`: the eyes go round while it works;
 *  - it rests (no frames at all) once nobody has moved the pointer for a while, and wakes on the next move.
 * The frames write straight to the SVG, so there is no React render per frame.
 */

import { useEffect, useId, useRef } from "react";
import { cn } from "@/lib/utils";
import { ballPath, BALL_FACE_Y, eyePath, restBody, restFace } from "@/lib/pluto/face";
import { Mind } from "@/lib/pluto/mind";

/** How long Pluto goes on looking around after the last pointer move before it rests. */
export const PLUTO_REST_AFTER_MS = 12_000;
/** One turn of the eyes while it thinks. */
const THINK_TURN_MS = 1500;

const REST = { body: ballPath(restBody()), left: eyePath(restFace(), -1, BALL_FACE_Y), right: eyePath(restFace(), 1, BALL_FACE_Y) };

/** Nothing to do, nobody there, and not in the middle of a blink: the drawing can stay as it is. */
export function canRest(now: number, lastActive: number, thinking: boolean, blink: number): boolean {
  return !thinking && blink < 0.02 && now - lastActive > PLUTO_REST_AFTER_MS;
}

export function PlutoBall({ className, still = false, thinking = false }: { className?: string; still?: boolean; thinking?: boolean }) {
  const skin = `pluto-skin-${useId().replace(/[^\w-]/g, "")}`;
  const svg = useRef<SVGSVGElement>(null);
  const all = useRef<SVGGElement>(null);
  const body = useRef<SVGPathElement>(null);
  const left = useRef<SVGPathElement>(null);
  const right = useRef<SVGPathElement>(null);
  const busy = useRef(thinking);
  const wakeRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    busy.current = thinking;
    wakeRef.current();
  }, [thinking]);

  useEffect(() => {
    const el = svg.current;
    if (!el || still) return;
    const mind = new Mind();
    let raf = 0;
    let last = 0;
    let seen = false;
    let active = performance.now();

    const frame = (now: number) => {
      raf = 0;
      const dt = Math.min(0.05, last ? (now - last) / 1000 : 0.016);
      last = now;
      const box = el.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      const r = (box.width * 100) / 240;
      const turn = (now / THINK_TURN_MS) * 2 * Math.PI;
      if (busy.current) mind.pointerGone();
      mind.follow(busy.current ? { x: x + Math.cos(turn) * r * 0.9, y: y - Math.sin(turn) * r * 0.9 } : null);

      const { face, body: b } = mind.step(now, dt, { x, y, r, face: BALL_FACE_Y });
      body.current?.setAttribute("d", ballPath(b));
      left.current?.setAttribute("d", eyePath(face, -1, BALL_FACE_Y));
      right.current?.setAttribute("d", eyePath(face, 1, BALL_FACE_Y));
      all.current?.setAttribute("transform", `translate(${(1.6 * Math.sin(now / 2300)).toFixed(2)} ${(3.4 * Math.sin(now / 1500)).toFixed(2)})`);
      if (seen && !document.hidden && !canRest(now, active, busy.current, face.blink)) raf = requestAnimationFrame(frame);
    };
    const wake = () => {
      active = performance.now();
      if (raf || !seen || document.hidden) return;
      last = 0;
      raf = requestAnimationFrame(frame);
    };
    wakeRef.current = wake;

    const io = new IntersectionObserver((entries) => {
      seen = entries[entries.length - 1]!.isIntersecting;
      wake();
    });
    io.observe(el);
    const onMove = (e: PointerEvent) => {
      if (!seen) return;
      mind.pointer({ x: e.clientX, y: e.clientY }, performance.now());
      wake();
    };
    const onLeave = () => mind.pointerGone();
    const onOn = () => mind.warmTo(true);
    const onOff = () => mind.warmTo(false);
    const onPoke = () => mind.poke(performance.now());
    const skinEl = body.current;
    window.addEventListener("pointermove", onMove, { passive: true });
    document.documentElement.addEventListener("pointerleave", onLeave);
    skinEl?.addEventListener("pointerenter", onOn);
    skinEl?.addEventListener("pointerleave", onOff);
    skinEl?.addEventListener("pointerdown", onPoke);
    document.addEventListener("visibilitychange", wake);
    return () => {
      cancelAnimationFrame(raf);
      wakeRef.current = () => undefined;
      io.disconnect();
      window.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("pointerleave", onLeave);
      skinEl?.removeEventListener("pointerenter", onOn);
      skinEl?.removeEventListener("pointerleave", onOff);
      skinEl?.removeEventListener("pointerdown", onPoke);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [still]);

  return (
    <svg className={cn("pluto-ball", className)} ref={svg} viewBox="-120 -120 240 240" aria-hidden="true" focusable="false">
      <defs>
        <radialGradient id={skin} gradientUnits="userSpaceOnUse" cx="-30" cy="-42" r="150">
          <stop offset="0" stopColor="#ffffff" />
          <stop offset="0.5" stopColor="#f6f9ff" />
          <stop offset="0.8" stopColor="#dce9ff" />
          <stop offset="1" stopColor="#b4d2ff" />
        </radialGradient>
      </defs>
      <g ref={all}>
        <path ref={body} d={REST.body} fill={`url(#${skin})`} />
        <g fill="#080c16" pointerEvents="none">
          <path ref={left} d={REST.left} />
          <path ref={right} d={REST.right} />
        </g>
      </g>
    </svg>
  );
}
