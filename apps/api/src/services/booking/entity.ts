/**
 * The `booking` entity type: resolver (so bookings can be linked, shown on timelines and mentioned) and display data.
 * Imported for its side effect by every booking service that records activity or links.
 */
import { registerEntityResolver } from "../../lib/entity-resolvers.js";
import { query } from "@plutomis/db";
import { isMissingTable } from "./common.js";

let registered = false;
export function registerBookingEntityResolver(): void {
    if (registered) return;
    registered = true;
    registerEntityResolver("booking", async (workspaceId, ids) => {
        try {
            const rows = (await query(`SELECT id FROM bookings WHERE workspace_id = ? AND id IN (${ids.map(() => "?").join(",")})`, [workspaceId, ...ids])) as { id: string }[];
            return new Set(rows.map((r) => r.id));
        } catch (err) {
            if (isMissingTable(err)) return new Set<string>();
            throw err;
        }
    });
}
registerBookingEntityResolver();
