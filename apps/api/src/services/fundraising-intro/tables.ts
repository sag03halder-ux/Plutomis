import { queryOne } from "@plutomis/db";

/**
 * Whether a table exists, asked once. The warm intro reads tables owned by the funds and portfolio features, which may not be deployed yet.
 * A yes is kept for the life of the process; a no for a minute, so a migration is picked up without a restart.
 */
const cache = new Map<string, { exists: boolean; at: number }>();
const NO_TTL_MS = 60_000;

export async function tableExists(name: string, now = Date.now()): Promise<boolean> {
    const hit = cache.get(name);
    if (hit && (hit.exists || now - hit.at < NO_TTL_MS)) return hit.exists;
    const row = await queryOne<any>("SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?", [name]);
    const exists = Number(row?.n ?? 0) > 0;
    cache.set(name, { exists, at: now });
    return exists;
}

export function resetTableCache() {
    cache.clear();
}
