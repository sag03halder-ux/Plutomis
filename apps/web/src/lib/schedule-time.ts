// Date / time helpers for scheduling posts.

const MONTHS = ["January","February","March","April","May","June","July","August","September","October","November","December"];
const SHORT_MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const DAYS = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];

function _pad(n: number) { return n < 10 ? "0" + n : "" + n; }

const FULL_DAYS = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];

// One pass over the pattern, longest token first. Chained .replace() calls corrupted each other
// ("MMM d" printed "10M 29") and only ever replaced the first "d".
export function fmt(date: Date, pattern: string): string {
  const y = date.getFullYear();
  const M = date.getMonth();
  const d = date.getDate();
  const h = date.getHours();
  const m = date.getMinutes();
  const ampm = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 || 12;
  return pattern.replace(/yyyy|MMMM|MMM|MM|EEEE|EEE|h:mm a|dd|d/g, (token) => {
    switch (token) {
      case "yyyy": return String(y);
      case "MMMM": return MONTHS[M];
      case "MMM": return SHORT_MONTHS[M];
      case "MM": return _pad(M + 1);
      case "EEEE": return FULL_DAYS[date.getDay()];
      case "EEE": return DAYS[date.getDay()];
      case "h:mm a": return `${h12}:${_pad(m)} ${ampm}`;
      case "dd": return _pad(d);
      default: return String(d);
    }
  });
}

/** The browser's own UTC offset as "UTC+05:30", so the default matches the clock the user is looking at. */
export const browserTimezone = (() => {
  const offset = -new Date().getTimezoneOffset();
  const sign = offset < 0 ? "-" : "+";
  const abs = Math.abs(offset);
  return `UTC${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
})();

/** "UTC+05:30" -> minutes east of UTC. */
export function tzOffsetMinutes(tz: string): number {
  const m = /^UTC([+-])(\d{2}):(\d{2})$/.exec(tz);
  if (!m) return 0;
  return (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
}

/**
 * The instant for "this calendar day at HH:mm on the clock of `tz`". The timezone picker used to be a
 * label only: the time was always read on the browser's clock, so a post set to "9:00 (UTC+05:30)"
 * from New York went out at 9:00 New York time.
 */
export function wallClockToInstant(day: Date, time: string, tz: string): Date {
  const [hours, minutes] = time.split(":").map(Number);
  return new Date(Date.UTC(day.getFullYear(), day.getMonth(), day.getDate(), hours, minutes) - tzOffsetMinutes(tz) * 60000);
}

