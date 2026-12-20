// Copied unchanged from the website (GrowPython-Web-V2, src/lib/pluto/mind.ts at 5b03d0b3), so Pluto is the same on both. Change it there first, then copy it here.
import { FACE_Y, R, restBody, restEye, restFace, type Body, type Eye, type Face } from "@/lib/pluto/face"

/*
  What Pluto pays attention to, and how that looks. It is told four things: where the pointer is, where the caret is,
  that a tool was named (and where its logo is), and that a request has been understood. Each frame it picks the one
  thing worth looking at, moves its eyes there first and its body after, and lets its expression follow.

  Attention, most pressing first: a glance at something just named, text being typed by the visitor, the pointer while
  it moves, text the demo is typing, something passing by, and otherwise its own slow wandering. No DOM in here: positions come in as
  viewport pixels and a Face and a Body go out, so all of it can be tested.
*/

export interface Where {
  /** the middle of the body on the line it rises behind, and its radius, in viewport pixels */
  x: number
  y: number
  r: number
  /** how high the face sits above that line, in units of the body; the hero's when left out */
  face?: number
}
export interface Point {
  x: number
  y: number
}

type Look = "pointer" | "reading" | "glance" | "follow" | "wander"
type Mood = "calm" | "reading" | "noticing" | "pleased" | "curious"

const { abs, max, min, sin, tanh, PI } = Math
const clamp = (v: number, a: number, b: number) => min(b, max(a, v))

/** A critically damped spring: quick, and never past its mark unless it is pushed. */
class Spring {
  v = 0
  constructor(
    public x: number,
    private speed: number,
    private damping = 1,
  ) {}
  to(target: number, dt: number, speed = this.speed) {
    /* small steps, so a slow frame cannot make it ring */
    const n = Math.ceil(dt / 0.008)
    const h = dt / n
    for (let i = 0; i < n; i++) {
      this.v += (speed * speed * (target - this.x) - 2 * this.damping * speed * this.v) * h
      this.x += this.v * h
    }
    return this.x
  }
}

const MOODS: Record<Mood, { left: Partial<Eye>; right: Partial<Eye> }> = {
  calm: { left: {}, right: {} },
  /* narrowed a little: it is concentrating */
  reading: { left: { h: 12.6, w: 8.2 }, right: { h: 12.6, w: 8.2 } },
  noticing: { left: { h: 20.5, w: 8.6 }, right: { h: 20.5, w: 8.6 } },
  pleased: { left: { h: 4.3, w: 15, arch: 0.082 }, right: { h: 4.3, w: 15, arch: 0.082 } },
  curious: { left: { h: 11.5, w: 8.2, tilt: 0.12 }, right: { h: 20, w: 8.2, tilt: -0.1 } },
}

const EYE_KEYS = ["w", "h", "arch", "tilt"] as const
/* the height goes first, so one expression passes into the next through something like a blink */
const PACE: Record<keyof Eye, number> = { h: 30, w: 21, arch: 23, tilt: 17 }
const eyeSprings = () => Object.fromEntries(EYE_KEYS.map((k) => [k, new Spring(restEye()[k], PACE[k], 0.85)])) as Record<keyof Eye, Spring>

export class Mind {
  look: Look = "wander"
  mood: Mood = "calm"
  private face: Face = restFace()
  private body: Body = restBody()
  private yaw = new Spring(0, 8.5)
  private pitch = new Spring(0, 8.5)
  private roll = new Spring(0, 6)
  private ax = new Spring(0, 24)
  private ay = new Spring(0, 24)
  private lean = new Spring(0, 5.5, 0.75)
  private stretch = new Spring(0, 13, 0.34)
  private eyes = { left: eyeSprings(), right: eyeSprings() }

  private pointerAt: Point | null = null
  private pointerMoved = -1e9
  private caretAt: Point | null = null
  private caretMoved = -1e9
  private visitor = false
  private engaged = false
  private line: { from: Point; to: Point; start: number; ms: number } | null = null
  private glances: { at: Point; start: number; ms: number }[] = []
  private moods: { mood: Mood; start: number; end: number }[] = []
  private nodAt = -1e9
  private warm = false
  private passing: Point | null = null

  private blinkAt = 1600
  private blinkStart = -1e9
  private jitter: Point = { x: 0, y: 0 }
  private jitterAt = 0
  private wander: Point = { x: 0, y: 0 }
  private wanderAt = 0
  private aim: Point = { x: 0, y: 0 }

  constructor(private random: () => number = Math.random) {}

  /* ---------- what it is told ---------- */

  pointer(at: Point, now: number) {
    this.pointerAt = at
    this.pointerMoved = now
  }
  pointerGone() {
    this.pointerMoved = -1e9
  }
  /** the caret moved. `visitor` is true when a person is typing, false for the demo; a keystroke lands with a small give */
  caret(at: Point, now: number, visitor: boolean, typed = true) {
    this.caretAt = at
    this.caretMoved = now
    this.visitor = visitor
    this.line = null
    if (typed) this.stretch.v -= visitor ? 0.16 : 0.05
  }
  /** the prompt box has focus: the text is what matters, until the pointer moves again */
  focus(on: boolean) {
    this.engaged = on
  }
  /** goes over a finished line once, from its start, the way a careful reader does */
  reread(from: Point, to: Point, now: number, ms = 760) {
    this.line = { from, to, start: now, ms }
  }
  /** something was named: look at it, then come back */
  glance(at: Point, now: number, ms = 520) {
    this.glances = [...this.glances.filter((g) => now < g.start + g.ms).slice(-1)]
    const last = this.glances[this.glances.length - 1]
    this.glances.push({ at, start: last ? last.start + last.ms : now, ms })
    this.moods.push({ mood: "noticing", start: now, end: now + ms })
  }
  /** it knows what is wanted: a nod and a smile. `sure` is false when it would like to hear more */
  understood(now: number, sure = true) {
    this.moods = [{ mood: sure ? "pleased" : "curious", start: now + 60, end: now + (sure ? 1250 : 1700) }]
    if (sure) this.nodAt = now
  }
  /** something is going by: with nothing better to do, it keeps its eyes on it. Told again each frame, null to stop */
  follow(at: Point | null) {
    this.passing = at
  }
  /** a tap on the body: it gives, and springs back */
  poke(now: number) {
    this.stretch.v -= 1.1
    this.understood(now)
  }
  /** the visitor is about to say yes */
  warmTo(on: boolean) {
    this.warm = on
  }

  /* ---------- what it does about it ---------- */

  private target(now: number, where: Where): Point {
    const high = where.face ?? FACE_Y
    const face = { x: where.x, y: where.y - (high / R) * where.r }
    /* the lower the face sits on the body, the more room there is above it */
    const above = 0.25 + (0.2 * (FACE_Y - high)) / FACE_Y
    const toward = (p: Point): Point => {
      const x = (p.x - face.x) / where.r
      const y = (face.y - p.y) / where.r
      const up = y > 0 ? above * tanh(y * 1.1) : 0.3 * tanh(y * 1.5)
      /* the body is narrower higher up, so a look to a far top corner goes less far across */
      return { x: 0.64 * tanh(x * 0.95) * (1 - (0.35 / above) * max(0, up)), y: up }
    }

    this.glances = this.glances.filter((g) => now < g.start + g.ms)
    const g = this.glances.find((one) => now >= one.start)
    if (g) {
      this.look = "glance"
      return toward(g.at)
    }
    const typing = now - this.caretMoved < 1400
    const pointing = now - this.pointerMoved < 1500
    const byHand = this.visitor && (typing || (this.engaged && !pointing))
    if (this.pointerAt && pointing && !byHand) {
      this.look = "pointer"
      return toward(this.pointerAt)
    }
    if (this.line && now < this.line.start + this.line.ms) {
      /* eyes do not slide along a line: they stop on it a few times */
      const t = (now - this.line.start) / this.line.ms
      const stops = clamp(Math.round(abs(this.line.to.x - this.line.from.x) / 90), 3, 6)
      const k = min(stops, Math.floor(t * (stops + 1))) / stops
      this.look = "reading"
      return toward({ x: this.line.from.x + (this.line.to.x - this.line.from.x) * k, y: this.line.from.y + (this.line.to.y - this.line.from.y) * k })
    }
    if (this.caretAt && (byHand || now - this.caretMoved < 900)) {
      this.look = "reading"
      return toward(this.caretAt)
    }
    if (this.passing) {
      this.look = "follow"
      return toward(this.passing)
    }
    this.look = "wander"
    if (now > this.wanderAt) {
      const home = this.random() < 0.45
      this.wander = home ? { x: 0, y: 0.02 } : { x: (this.random() - 0.5) * 0.7, y: this.random() * 0.2 - 0.03 }
      this.wanderAt = now + 1100 + this.random() * 1900
    }
    return this.wander
  }

  private feel(now: number): Mood {
    this.moods = this.moods.filter((m) => now < m.end)
    const m = this.moods.find((one) => now >= one.start)
    if (m) return m.mood
    if (this.warm) return "pleased"
    return this.look === "reading" ? "reading" : "calm"
  }

  /** One frame. `dt` is in seconds, `now` in milliseconds. */
  step(now: number, dt: number, where: Where): { face: Face; body: Body } {
    const t = this.target(now, where)
    this.mood = this.feel(now)

    /* a big change of mind comes with a blink, as it does for us */
    if (abs(t.x - this.aim.x) > 0.5 && now - this.blinkStart > 900 && this.random() < 0.6) this.blinkStart = now
    this.aim = t

    /* eyes are never quite still */
    if (now > this.jitterAt) {
      const k = this.look === "wander" ? 1.2 : 0.7
      this.jitter = { x: (this.random() - 0.5) * k, y: (this.random() - 0.5) * k }
      this.jitterAt = now + 350 + this.random() * 900
    }

    const nodT = (now - this.nodAt) / 620
    const nod = nodT > 0 && nodT < 1 ? -0.13 * sin(nodT * PI * 2.6) * (1 - nodT) : 0
    const breath = sin(now / 1150)

    const f = this.face
    f.yaw = this.yaw.to(t.x * 0.86, dt)
    f.pitch = this.pitch.to(t.y * 0.86, dt) + nod
    f.roll = this.roll.to(this.mood === "curious" ? 0.13 : t.x * 0.1, dt)
    /* the eyes get there first; as the face catches up, they settle back to its middle */
    f.dx = this.ax.to(clamp((t.x - f.yaw) * 34, -9, 9) + this.jitter.x, dt)
    f.dy = this.ay.to(clamp((t.y - f.pitch) * 30, -7, 4.5) + this.jitter.y, dt)

    if (now > this.blinkAt) {
      this.blinkStart = now
      this.blinkAt = now + (this.random() < 0.16 ? 260 : 2200 + this.random() * 3400)
    }
    const b = (now - this.blinkStart) / 190
    const shut = b < 0 || b > 1 ? 0 : b < 0.4 ? b / 0.4 : 1 - (b - 0.4) / 0.6
    f.blink = this.mood === "pleased" ? 0 : shut * shut * (3 - 2 * shut)

    const rest = restEye()
    for (const side of ["left", "right"] as const)
      for (const k of EYE_KEYS) f[side][k] = this.eyes[side][k].to(MOODS[this.mood][side][k] ?? rest[k], dt)
    /* never let a spring take a size below nothing */
    for (const side of ["left", "right"] as const) {
      f[side].h = max(3, f[side].h)
      f[side].w = max(3, f[side].w)
    }

    const body = this.body
    body.lean = this.lean.to(t.x * 11, dt)
    body.stretch = clamp(this.stretch.to((this.mood === "noticing" ? 0.022 : this.look === "reading" ? -0.012 : 0) + 0.007 * breath + nod * 0.12, dt), -0.09, 0.09)
    body.ripple = 0.0022 + min(0.012, abs(this.stretch.v) * 0.02 + abs(this.lean.v) * 0.00012)
    body.phase = now / 900
    return { face: f, body }
  }
}
