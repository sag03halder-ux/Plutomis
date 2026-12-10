/** The public id in a LinkedIn profile URL (linkedin.com/in/<id>), lower-cased, or null. Curated people and founders are matched to the workspace's leads by it. */
export function linkedinPublicId(url: unknown): string | null {
    if (typeof url !== "string") return null;
    const m = url.trim().split("?")[0].split("#")[0].match(/linkedin\.com\/in\/([^/\s]+)/i);
    if (!m) return null;
    let id = m[1];
    try {
        id = decodeURIComponent(id);
    } catch {
        /* keep the raw text */
    }
    id = id.trim().toLowerCase();
    return id ? id.slice(0, 255) : null;
}

/** A plain id that is safe to put in a regular expression as is (letters, digits, hyphen, underscore). */
export const isPlainId = (id: string) => /^[a-z0-9_-]{1,255}$/.test(id);
