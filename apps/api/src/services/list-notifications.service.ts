import { query, queryOne } from "@plutomis/db";
export async function listNotifications(_db, input, log) {
    const limit = Math.min(input.limit ?? 50, 100);
    const offset = input.offset ?? 0;
    const conditions = ["user_id = ?"];
    const params = [input.user_id];
    if (input.unread_only) {
        conditions.push("`read` = 0");
    }
    if (input.type) {
        conditions.push("type = ?");
        params.push(input.type);
    }
    if (input.channel) {
        conditions.push("channel = ?");
        params.push(input.channel);
    }
    const whereClause = `WHERE ${conditions.join(" AND ")}`;
    // Get total count for pagination
    const totalCountResult = await queryOne(`SELECT COUNT(*) as cnt FROM notifications ${whereClause}`, params);
    const total = totalCountResult ? Number(totalCountResult.cnt) : 0;
    // Get unread count (for read=0 vs read=false - matching v1 boolean semantics)
    const unreadParams = [...params];
    const unreadCountResult = await queryOne(`SELECT COUNT(*) as cnt FROM notifications ${whereClause} AND \`read\` = 0`, unreadParams);
    const unreadCount = unreadCountResult ? Number(unreadCountResult.cnt) : 0;
    // FIXED: Removed duplicate count query and fixed response structure
    const rows = await query(`SELECT * FROM notifications ${whereClause} ORDER BY created_at DESC LIMIT ? OFFSET ?`, [...params, limit, offset]);
    log.info({ user_id: input.user_id, count: rows.length, total, limit, offset }, "Notifications listed");
    // FIXED: Return field is `notifications` to match v1 (was `data`)
    return {
        success: true,
        notifications: rows,
        unread_count: unreadCount,
        total,
        limit,
        offset,
    };
}
