/**
 * Live docs: the memory guard. Open rooms hold whole documents in RAM, and this process also runs the API and the workers on a
 * machine shared with MariaDB and Redis. When the process is over a soft limit the guard says so, and the room manager then
 * refuses to open NEW rooms (the client falls back to the autosave editor). It never closes a room or drops an editor that is
 * already connected.
 *
 *   heapUsed over `softHeapMb`  or  rss over `softRssMb`  =>  over
 *
 * The reading is cached for a second (process.memoryUsage is cheap but rooms can be opened in bursts), and a refusal is logged
 * at most once a minute.
 */

export type MemoryReading = { rssMb: number; heapMb: number; externalMb: number };

export type MemoryGuardOptions = {
    softHeapMb: number;
    softRssMb: number;
    log?: { warn?: (...a: any[]) => void };
    /** injectable for tests */
    read?: () => { rss: number; heapUsed: number; external: number };
    now?: () => number;
};

const MB = 1024 * 1024;

export class MemoryGuard {
    private last: { at: number; reading: MemoryReading } | null = null;
    private lastLog = Number.NEGATIVE_INFINITY;
    refusedTotal = 0;
    constructor(private opts: MemoryGuardOptions) {}

    private now() { return (this.opts.now ?? Date.now)(); }

    reading(): MemoryReading {
        const t = this.now();
        if (this.last && t - this.last.at < 1000) return this.last.reading;
        const m = (this.opts.read ?? process.memoryUsage)();
        const reading = { rssMb: m.rss / MB, heapMb: m.heapUsed / MB, externalMb: m.external / MB };
        this.last = { at: t, reading };
        return reading;
    }

    /** Which limit is exceeded, or null. A limit of 0 switches that check off. */
    exceeded(): "heap" | "rss" | null {
        const r = this.reading();
        if (this.opts.softHeapMb > 0 && r.heapMb > this.opts.softHeapMb) return "heap";
        if (this.opts.softRssMb > 0 && r.rssMb > this.opts.softRssMb) return "rss";
        return null;
    }

    /** True when a new room must be refused. Counts and logs the refusal. */
    refuseNewRoom(docId: string): boolean {
        const which = this.exceeded();
        if (!which) return false;
        this.refusedTotal++;
        const t = this.now();
        if (t - this.lastLog >= 60_000) {
            this.lastLog = t;
            const r = this.reading();
            this.opts.log?.warn?.(
                { limit: which, heapMb: Math.round(r.heapMb), rssMb: Math.round(r.rssMb), softHeapMb: this.opts.softHeapMb, softRssMb: this.opts.softRssMb, refusedTotal: this.refusedTotal, doc: docId },
                "[DOCS-LIVE] memory over the soft limit: new live rooms are refused (docs open on the autosave editor); existing editors are untouched",
            );
        }
        return true;
    }

    /** Changes the limits at run time (tests, and an operator reaching for it from a console). */
    setLimits(l: Partial<{ softHeapMb: number; softRssMb: number }>) {
        this.opts = { ...this.opts, ...l };
        this.last = null;
    }

    limits() { return { softHeapMb: this.opts.softHeapMb, softRssMb: this.opts.softRssMb }; }
}
