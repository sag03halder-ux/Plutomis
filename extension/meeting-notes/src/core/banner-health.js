// Is the "Plutomis is recording this meeting" banner really there, visible and readable? The content script measures the banner and asks
// this function; when the answer is "no" for two checks in a row the recording stops. Pure: it only reads a plain measurement object.

export const MIN_BANNER_W = 150;
export const MIN_BANNER_H = 24;

/**
 * m: { connected, display, visibility, opacity, hostW, hostH, innerW, innerH, innerDisplay, innerVisibility, innerOpacity,
 *      left, top, right, bottom, vw, vh, covered, hasStop }
 * Returns { ok, reason }.
 */
export function bannerHealth(m) {
  if (!m) return { ok: false, reason: "missing" };
  if (!m.connected) return { ok: false, reason: "removed" };
  if (m.display === "none" || m.innerDisplay === "none") return { ok: false, reason: "display_none" };
  if (m.visibility !== "visible" || m.innerVisibility !== "visible") return { ok: false, reason: "not_visible" };
  if (Number(m.opacity) < 0.95 || Number(m.innerOpacity) < 0.95) return { ok: false, reason: "transparent" };
  if (m.innerW < MIN_BANNER_W || m.innerH < MIN_BANNER_H || m.hostW < 1 || m.hostH < 1) return { ok: false, reason: "too_small" };
  if (!m.hasStop) return { ok: false, reason: "no_stop_button" };
  // at least 90 percent of the banner must be inside the window
  const w = Math.max(0, Math.min(m.right, m.vw) - Math.max(m.left, 0));
  const h = Math.max(0, Math.min(m.bottom, m.vh) - Math.max(m.top, 0));
  if (m.vw > 0 && m.vh > 0 && (w * h) / Math.max(1, (m.right - m.left) * (m.bottom - m.top)) < 0.9) return { ok: false, reason: "off_screen" };
  if (m.covered) return { ok: false, reason: "covered" };
  return { ok: true, reason: "ok" };
}

/** Counts consecutive failed checks; the recording stops at `limit` (default 2) so one frame of a fullscreen change does not end it. */
export class BannerWatch {
  constructor(limit = 2) {
    this.limit = limit;
    this.fails = 0;
    this.last = null;
  }
  /** Returns the stop reason when the banner has failed `limit` checks in a row, else null. */
  check(measurement) {
    const h = bannerHealth(measurement);
    this.last = h;
    if (h.ok) {
      this.fails = 0;
      return null;
    }
    this.fails += 1;
    // a removed banner is never a flicker
    return h.reason === "removed" || this.fails >= this.limit ? h.reason : null;
  }
}
