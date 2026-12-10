/** A LIKE pattern for a search text with the wildcard characters in it escaped, so a search for "100%" cannot match everything. */
export function likePattern(text: string, mode: "prefix" | "contains"): string {
    const escaped = text.replace(/[\\%_]/g, "\\$&");
    return mode === "prefix" ? `${escaped}%` : `%${escaped}%`;
}
