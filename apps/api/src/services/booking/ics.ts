/**
 * ICS (RFC 5545 / iTIP RFC 5546) for one booking.
 *
 *  - UID is stable for the life of the booking; SEQUENCE increases on every time change and on cancel, so calendars treat the
 *    newest as authoritative.
 *  - times are written in UTC ("...Z"): no floating times and no VTIMEZONE needed;
 *  - text values are escaped (backslash, semicolon, comma, line breaks) and lines are folded at 75 octets without splitting a
 *    UTF-8 character; line endings are CRLF;
 *  - ORGANIZER is only written when an organizer address is given, and ATTENDEE only when the attendee has an address: with
 *    no organizer address the file is a PUBLISH (add to calendar), because a REQUEST without a reachable organizer loses RSVPs.
 */
export type IcsMethod = "REQUEST" | "CANCEL" | "PUBLISH";

export interface IcsInput {
    uid: string;
    sequence: number;
    method: IcsMethod;
    status: "CONFIRMED" | "CANCELLED";
    startsAtMs: number;
    endsAtMs: number;
    /** DTSTAMP; pass a fixed value for reproducible output */
    stampMs: number;
    summary: string;
    description?: string | null;
    location?: string | null;
    url?: string | null;
    organizerEmail?: string | null;
    organizerName?: string | null;
    attendeeEmail?: string | null;
    attendeeName?: string | null;
}

export function icsEscape(text: string): string {
    return String(text)
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
        .replace(/\\/g, "\\\\")
        .replace(/;/g, "\\;")
        .replace(/,/g, "\\,")
        .replace(/\r\n|\r|\n/g, "\\n");
}

/** Parameter values may not contain double quotes, semicolons-in-the-clear or control characters: quote and strip. */
const paramText = (v: string) => `"${String(v).replace(/[\u0000-\u001f\u007f"]/g, "").trim()}"`;

export function icsUtc(ms: number): string {
    return new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

export function foldLine(line: string): string {
    const encoder = new TextEncoder();
    if (encoder.encode(line).length <= 75) return line;
    const out: string[] = [];
    let current = "";
    let bytes = 0;
    let limit = 75;
    for (const ch of line) {
        const size = encoder.encode(ch).length;
        if (bytes + size > limit) {
            out.push(current);
            current = " ";
            bytes = 1;
            limit = 75;
        }
        current += ch;
        bytes += size;
    }
    out.push(current);
    return out.join("\r\n");
}

export function buildIcs(input: IcsInput): string {
    if (!(input.endsAtMs > input.startsAtMs)) throw new RangeError("ICS end must be after start");
    const lines: string[] = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//Plutomis//Booking//EN",
        "CALSCALE:GREGORIAN",
        `METHOD:${input.method}`,
        "BEGIN:VEVENT",
        `UID:${icsEscape(input.uid)}`,
        `SEQUENCE:${Math.max(0, Math.trunc(input.sequence))}`,
        `DTSTAMP:${icsUtc(input.stampMs)}`,
        `DTSTART:${icsUtc(input.startsAtMs)}`,
        `DTEND:${icsUtc(input.endsAtMs)}`,
        `SUMMARY:${icsEscape(input.summary)}`,
    ];
    if (input.description) lines.push(`DESCRIPTION:${icsEscape(input.description)}`);
    if (input.location) lines.push(`LOCATION:${icsEscape(input.location)}`);
    if (input.url) lines.push(`URL:${input.url.replace(/[\r\n]/g, "")}`);
    lines.push(`STATUS:${input.status}`);
    lines.push("TRANSP:OPAQUE");
    if (input.organizerEmail) lines.push(`ORGANIZER${input.organizerName ? `;CN=${paramText(input.organizerName)}` : ""}:mailto:${input.organizerEmail}`);
    if (input.attendeeEmail) {
        lines.push(`ATTENDEE;${input.attendeeName ? `CN=${paramText(input.attendeeName)};` : ""}ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${input.attendeeEmail}`);
    }
    lines.push("END:VEVENT", "END:VCALENDAR");
    return lines.map(foldLine).join("\r\n") + "\r\n";
}
