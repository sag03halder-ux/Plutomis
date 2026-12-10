function toIso(value) {
    if (!value)
        return value ?? null;
    return value instanceof Date ? value.toISOString() : String(value);
}
/** Appwrite-era snake_case shape expected by v2 agency-site pages. */
export function formatMessageTemplateForLegacy(row) {
    const createdAt = toIso(row.created_at);
    const updatedAt = toIso(row.updated_at);
    return {
        id: row.id,
        $id: row.id,
        workspace_id: row.workspace_id,
        name: row.name,
        type: row.type ?? "connection_request",
        subject: row.subject ?? null,
        message: row.message ?? "",
        is_default: Boolean(row.is_default),
        usage_count: row.usage_count ?? 0,
        current_version: row.current_version ?? 1,
        attachments: (() => {
            try {
                const v = typeof row.attachments_json === "string" ? JSON.parse(row.attachments_json) : row.attachments_json;
                return Array.isArray(v) ? v : [];
            }
            catch {
                return [];
            }
        })(),
        created_at: createdAt,
        updated_at: updatedAt,
        $createdAt: createdAt,
        $updatedAt: updatedAt,
    };
}
