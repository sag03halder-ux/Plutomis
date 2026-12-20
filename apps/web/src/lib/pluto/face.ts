// Copied unchanged from the website (GrowPython-Web-V2, src/lib/pluto/face.ts at 5b03d0b3), so Pluto is the same on both. Change it there first, then copy it here.
/*
  Pluto's face, as geometry. Pluto is a blob: one body and two pill eyes, and everything it feels is in how the pills
  sit, turn and change shape. The eyes are drawn on a sphere and turned with it, so they slide, narrow towards the
  edge and come back the way they would on something round. Pure functions from numbers to SVG paths, so the server
  draws the same resting face the browser starts from.

  Units: the body's radius is 100, x is to the right, y is up from the line it rises behind (the top of the prompt
  box). In the hero only the upper half of the body is seen; elsewhere Pluto is whole (ballPath) and the line runs
  through its middle.
*/

/** One eye. Sizes are halves: `w` and `h` from the middle to the edge. */
export interface Eye {
  w: number
  h: number
  /** bends the pill into an arch, as one over the bend's radius: a smile */
  arch: number
  /** turns it, inner end down when positive */
  tilt: number
}

export interface Face {
  /** the turn of the whole face: yaw to the right, pitch up, roll clockwise (radians) */
  yaw: number
  pitch: number
  roll: number
  /** the eyes run ahead of the face by this much, in units along its surface */
  dx: number
  dy: number
  /** 0 open, 1 shut */
  blink: number
  left: Eye
  right: Eye
}

export interface Body {
  /** how far the top leans sideways, in units */
  lean: number
  /** taller and narrower when positive, flatter and wider when negative */
  stretch: number
  /** the size and the moment of the ripple round the edge */
  ripple: number
  phase: number
}

export const R = 100
/** the middle of the face, above the line */
export const FACE_Y = 47
/** the same when the whole body shows: a little above its middle */
export const BALL_FACE_Y = 9
/** the radius of the sphere the eyes slide on */
const BALL = 88
const GAP = 20.5

export const restEye = (): Eye => ({ w: 7.6, h: 17.5, arch: 0, tilt: 0 })
export const restFace = (): Face => ({ yaw: 0, pitch: 0, roll: 0, dx: 0, dy: 0, blink: 0, left: restEye(), right: restEye() })
export const restBody = (): Body => ({ lean: 0, stretch: 0, ripple: 0, phase: 0 })

const f = (n: number) => (Math.round(n * 100) / 100).toString()
const path = (pts: [number, number][]) => `M${pts.map(([x, y]) => `${f(x)} ${f(-y)}`).join("L")}Z`

/**
 * Points round a pill, starting at the right: always the same number, so any shape can become any other. The straight
 * edges have points of their own, because a smile bends them.
 */
const ROUND = 14
const EDGE = 10
function pill(w: number, h: number): [number, number][] {
  const r = Math.min(w, h)
  const out: [number, number][] = []
  const middle = (q: number): [number, number] => [(q === 0 || q === 3 ? 1 : -1) * (w - r), (q < 2 ? 1 : -1) * (h - r)]
  for (let q = 0; q < 4; q++) {
    const [cx, cy] = middle(q)
    for (let i = 0; i <= ROUND; i++) {
      const a = (q + i / ROUND) * (Math.PI / 2)
      out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)])
    }
    const from = out[out.length - 1]
    const [nx, ny] = middle((q + 1) % 4)
    const a = (q + 1) * (Math.PI / 2)
    const to = [nx + r * Math.cos(a), ny + r * Math.sin(a)]
    for (let i = 1; i < EDGE; i++) out.push([from[0] + ((to[0] - from[0]) * i) / EDGE, from[1] + ((to[1] - from[1]) * i) / EDGE])
  }
  return out
}

/** `side` is -1 for the eye on the viewer's left, 1 for the right. `faceY` is how high the face sits. */
export function eyePath(face: Face, side: -1 | 1, faceY = FACE_Y): string {
  const eye = side < 0 ? face.left : face.right
  const open = 1 - face.blink
  const h = Math.max(1.5, eye.h * open)
  const w = eye.w * (1 + 0.22 * face.blink)
  /* only a low, wide pill bends: on the way into or out of a smile the eye flattens first */
  const arch = eye.arch * Math.min(1, Math.max(0, (w * 0.95 - h) / (w * 0.5)))
  const ct = Math.cos(eye.tilt * side)
  const st = Math.sin(eye.tilt * side)
  const cr = Math.cos(-face.roll)
  const sr = Math.sin(-face.roll)
  const cp = Math.cos(face.pitch)
  const sp = Math.sin(face.pitch)
  const cy = Math.cos(face.yaw)
  const sy = Math.sin(face.yaw)
  const pts = pill(w, h).map(([px, py]): [number, number] => {
    let x = px
    let y = py
    if (arch > 0.002) {
      /* bent round a circle, so the stroke keeps its thickness */
      const round = 1 / arch
      const turn = x * arch
      ;[x, y] = [(round + y) * Math.sin(turn), (round + y) * Math.cos(turn) - round + 0.22 * w * w * arch]
    }
    ;[x, y] = [x * ct - y * st, x * st + y * ct]
    x += side * GAP + face.dx
    y += face.dy
    ;[x, y] = [x * cr - y * sr, x * sr + y * cr]
    /* onto the sphere, then turned with it */
    const lon = x / BALL
    const lat = y / BALL
    const sx = Math.sin(lon) * Math.cos(lat)
    const sY = Math.sin(lat)
    const sz = Math.cos(lon) * Math.cos(lat)
    const y1 = sY * cp + sz * sp
    const z1 = sz * cp - sY * sp
    return [BALL * (sx * cy + z1 * sy), faceY + BALL * y1]
  })
  return path(pts)
}

/** The body: a dome that carries on below the line, so a lean or a hop never shows its edge. */
export function bodyPath(b: Body): string {
  const pts: [number, number][] = []
  const n = 84
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI
    const wob = 1 + b.ripple * (0.6 * Math.cos(3 * a + b.phase) + 0.4 * Math.cos(5 * a - b.phase * 1.4))
    const x = R * Math.cos(a) * wob * (1 - 0.45 * b.stretch)
    const y = R * Math.sin(a) * wob * (1 + b.stretch)
    const k = y / R
    pts.push([x + b.lean * k * k, y])
  }
  pts.push([-R, -14], [R, -14])
  return path(pts)
}

/** The whole body, all the way round: for where nothing hides the lower half. */
export function ballPath(b: Body): string {
  const pts: [number, number][] = []
  const n = 120
  for (let i = 0; i < n; i++) {
    const a = (i / n) * 2 * Math.PI
    /* seen whole and smaller, so the ripple has to be larger to be felt */
    const wob = 1 + 2.6 * b.ripple * (0.6 * Math.cos(3 * a + b.phase) + 0.4 * Math.cos(5 * a - b.phase * 1.4))
    const y = R * Math.sin(a) * wob * (1 + b.stretch)
    pts.push([R * Math.cos(a) * wob * (1 - 0.6 * b.stretch) + b.lean * 0.5 * (y / R), y])
  }
  return path(pts)
}

/** how far the face is carried by the body's lean and stretch, in units */
export const carried = (b: Body) => ({ x: b.lean * 0.3, y: FACE_Y * b.stretch })
