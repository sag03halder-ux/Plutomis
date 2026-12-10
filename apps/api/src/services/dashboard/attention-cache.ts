/**
 * A very short cache for the attention list, per workspace, user and role. The list is cheap but the Today page asks for it
 * on every visit and the sidebar badge refreshes; 20 seconds keeps the database quiet without showing stale work for long.
 * In memory per process on purpose: a miss is only an extra read, never wrong data across tenants (the key holds all three ids).
 */
export const ATTENTION_TTL_MS = 20_000;
const MAX_ENTRIES = 500;

interface Entry<T> {
    at: number;
    value: T;
}

export class AttentionCache<T> {
    private entries = new Map<string, Entry<T>>();
    constructor(private ttlMs = ATTENTION_TTL_MS) {}

    static key(workspaceId: string, userId: string, role: string): string {
        return JSON.stringify([workspaceId, userId, role]);
    }

    get(key: string, now = Date.now()): T | undefined {
        const hit = this.entries.get(key);
        if (!hit) return undefined;
        if (now - hit.at >= this.ttlMs) {
            this.entries.delete(key);
            return undefined;
        }
        return hit.value;
    }

    set(key: string, value: T, now = Date.now()): void {
        if (this.entries.size >= MAX_ENTRIES) {
            // drop the oldest quarter: cheap, and the cache is only an optimisation
            const drop = [...this.entries.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, Math.ceil(MAX_ENTRIES / 4));
            for (const [k] of drop) this.entries.delete(k);
        }
        this.entries.set(key, { at: now, value });
    }

    /** Forget everything of one workspace (tests, and any write path that wants a fresh list at once). */
    clearWorkspace(workspaceId: string): void {
        for (const k of [...this.entries.keys()]) if (k.startsWith(`["${workspaceId}",`)) this.entries.delete(k);
    }

    clear(): void {
        this.entries.clear();
    }
}
