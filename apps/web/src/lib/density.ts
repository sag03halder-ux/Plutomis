/**
 * Table and control density: "comfortable" (default) or "compact". One attribute on <html> (data-density) drives the
 * --control-h, --row-h and --cell-py variables in index.css; the choice is kept per browser. Touch devices ignore compact.
 */
import { useCallback, useSyncExternalStore } from "react";

export type Density = "comfortable" | "compact";
export const DENSITY_STORAGE_KEY = "gp_density";

export const parseDensity = (value: unknown): Density => (value === "compact" ? "compact" : "comfortable");

function read(): Density {
  try {
    return parseDensity(localStorage.getItem(DENSITY_STORAGE_KEY));
  } catch {
    return "comfortable";
  }
}

const listeners = new Set<() => void>();
let current: Density | null = null;

export function applyDensity(density: Density): void {
  if (typeof document !== "undefined") document.documentElement.dataset.density = density;
}

/** Called once at startup so the first paint already has the right sizes. */
export function initDensity(): void {
  current = read();
  applyDensity(current);
}

export function setDensity(next: Density): void {
  current = next;
  applyDensity(next);
  try {
    localStorage.setItem(DENSITY_STORAGE_KEY, next);
  } catch {
    /* private window: the choice lasts until reload */
  }
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const snapshot = (): Density => (current ??= read());

export function useDensity(): [Density, (d: Density) => void] {
  const value = useSyncExternalStore(subscribe, snapshot, () => "comfortable" as Density);
  const set = useCallback((d: Density) => setDensity(d), []);
  return [value, set];
}
