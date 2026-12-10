/**
 * Notification text is written by the server, which prints a meeting time as "Mon 2026-11-09 11:00 (America/New_York)". People read
 * "Mon, Nov 9 at 11:00 (America/New_York)": the date part is rewritten here, the rest of the text is left exactly as it is.
 */
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const RAW = /\b(?:(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s+)?(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::\d{2})?/g;

export function friendlyDates(text: string | null | undefined): string {
  if (!text) return "";
  return text.replace(RAW, (whole, dow: string | undefined, _y: string, mo: string, d: string, h: string, mi: string) => {
    const month = MONTHS[Number(mo) - 1];
    const day = Number(d);
    if (!month || day < 1 || day > 31 || Number(h) > 23 || Number(mi) > 59) return whole;
    return `${dow ? `${dow}, ` : ""}${month} ${day} at ${h}:${mi}`;
  });
}
