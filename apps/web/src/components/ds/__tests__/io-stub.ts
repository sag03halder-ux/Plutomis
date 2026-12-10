import { vi } from "vitest";

/**
 * An IntersectionObserver that jsdom lacks: it remembers the live observers, and `intersect()` tells each one that its element came into view
 * (what scrolling to the end of a list does). `live()` is how many observers are watching now.
 */
export function installIntersectionStub() {
  const observers = new Set<{ cb: IntersectionObserverCallback; els: Set<Element> }>();
  class IO {
    private rec = { cb: undefined as unknown as IntersectionObserverCallback, els: new Set<Element>() };
    constructor(cb: IntersectionObserverCallback) { this.rec.cb = cb; observers.add(this.rec); }
    observe(el: Element) { this.rec.els.add(el); }
    unobserve(el: Element) { this.rec.els.delete(el); }
    disconnect() { observers.delete(this.rec); }
    takeRecords() { return []; }
  }
  vi.stubGlobal("IntersectionObserver", IO);
  return {
    live: () => observers.size,
    intersect: () => {
      for (const o of [...observers]) o.cb([...o.els].map((target) => ({ isIntersecting: true, target }) as IntersectionObserverEntry), {} as IntersectionObserver);
    },
  };
}
