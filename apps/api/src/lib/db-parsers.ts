/**
 * db-parsers.ts
 *
 * Shared helpers for parsing MySQL JSON columns that may be stored as
 * JSON-encoded strings in TEXT/VARCHAR fields.
 *
 * MySQL's TEXT columns return strings when read — even if the column was
 * written with JSON.stringify(). We must JSON.parse() on read.
 */
export function parseJsonStringArray(value) {
    if (value === null || value === undefined)
        return [];
    if (Array.isArray(value))
        return value;
    if (typeof value === "string") {
        try {
            const parsed = JSON.parse(value);
            if (Array.isArray(parsed))
                return parsed;
        }
        catch { /* fall through */ }
    }
    return [];
}
export function parseJsonObjectOrArray(value) {
    if (value === null || value === undefined)
        return null;
    if (Array.isArray(value) || typeof value === "object")
        return value;
    if (typeof value === "string") {
        try {
            return JSON.parse(value);
        }
        catch {
            return null;
        }
    }
    return null;
}
