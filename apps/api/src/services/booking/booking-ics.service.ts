/** ICS for a stored booking. Confirmed: PUBLISH (add to calendar). Cancelled: CANCEL with STATUS:CANCELLED and the bumped SEQUENCE. */
import { fromDb } from "./common.js";
import { loadBooking } from "./bookings.service.js";
import { buildIcs } from "./ics.js";
import { loadMeetingType } from "./meeting-types.service.js";

export async function bookingIcs(workspaceId: string, bookingId: string): Promise<string> {
    const row = await loadBooking(workspaceId, bookingId);
    const mt = await loadMeetingType(workspaceId, row.meeting_type_id, { includeDeleted: true }).catch(() => null);
    const cancelled = row.status === "cancelled";
    const where = row.meet_url || (row.location_kind !== "meet" ? row.location_value : null);
    return buildIcs({
        uid: row.ics_uid,
        sequence: Number(row.ics_sequence),
        method: cancelled ? "CANCEL" : "PUBLISH",
        status: cancelled ? "CANCELLED" : "CONFIRMED",
        startsAtMs: fromDb(row.starts_at),
        endsAtMs: fromDb(row.ends_at),
        stampMs: fromDb(row.updated_at),
        summary: `${mt?.name ?? "Meeting"} with ${row.attendee_name}`,
        description: [row.meet_url ? `Join: ${row.meet_url}` : "", row.notes ?? ""].filter(Boolean).join("\n"),
        location: where,
        url: row.meet_url,
        attendeeEmail: row.attendee_email,
        attendeeName: row.attendee_name,
    });
}
