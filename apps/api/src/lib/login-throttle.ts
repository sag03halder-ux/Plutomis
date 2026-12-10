/**
 * Slows down password guessing on the admin login: a limited number of failed attempts per address and per email in a window, then a wait.
 * In memory (one API process), which is enough to stop a script; a successful login clears the counters. Pure apart from the clock it is given.
 */

export interface ThrottleOptions {
    /** Failed attempts allowed per window for one key. */
    maxFailures: number;
    windowMs: number;
    now?: () => number;
}

export class LoginThrottle {
    private readonly failures = new Map<string, number[]>();
    private readonly now: () => number;

    constructor(private readonly opts: ThrottleOptions) {
        this.now = opts.now ?? Date.now;
    }

    private recent(key: string): number[] {
        const cutoff = this.now() - this.opts.windowMs;
        const list = (this.failures.get(key) ?? []).filter((t) => t > cutoff);
        if (list.length > 0) this.failures.set(key, list);
        else this.failures.delete(key);
        return list;
    }

    /** Seconds the caller must wait for any of these keys, or 0 when none is blocked. */
    retryAfterSeconds(keys: string[]): number {
        let wait = 0;
        for (const key of keys) {
            const list = this.recent(key);
            if (list.length >= this.opts.maxFailures) wait = Math.max(wait, Math.ceil((list[0] + this.opts.windowMs - this.now()) / 1000));
        }
        return wait;
    }

    recordFailure(keys: string[]): void {
        for (const key of keys) this.failures.set(key, [...this.recent(key), this.now()]);
    }

    clear(keys: string[]): void {
        for (const key of keys) this.failures.delete(key);
    }

    /** Keys held right now, for tests and to keep the map from growing. */
    get size(): number {
        return this.failures.size;
    }
}
