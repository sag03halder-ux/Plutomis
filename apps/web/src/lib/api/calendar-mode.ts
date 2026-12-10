/**
 * What this session knows about the Google connector. While it is switched off on the server (`calendar_disabled`, or
 * `calendar_not_configured` / `encryption_unavailable` while it has no OAuth client or key) every /api/v1/calendar route answers
 * 503 and nothing changes by asking again. The first 503 is remembered for the browser session (memory plus sessionStorage, so a
 * reload does not ask again either) and every later call answers "local mode" without a request: no retries, no repeated
 * requests, no console noise. The memory expires after half an hour, so a server that gets the connector switched on is noticed
 * without signing out.
 */

const KEY = "gp.calendar.connector-off";
const TTL_MS = 30 * 60 * 1000;

let offAt: number | null = null;

function readStored(): number | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    const at = raw ? Number(raw) : NaN;
    return Number.isFinite(at) ? at : null;
  } catch {
    return null;
  }
}

/** True while this session knows the connector is off (no request is needed to find out). */
export function isCalendarConnectorKnownOff(now = Date.now()): boolean {
  const at = offAt ?? readStored();
  if (at === null) return false;
  if (now - at > TTL_MS) {
    forgetCalendarConnectorOff();
    return false;
  }
  offAt = at;
  return true;
}

export function rememberCalendarConnectorOff(now = Date.now()): void {
  offAt = now;
  try {
    sessionStorage.setItem(KEY, String(now));
  } catch {
    /* private window or blocked storage: the in-memory flag still holds for this page */
  }
}

export function forgetCalendarConnectorOff(): void {
  offAt = null;
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* nothing to clear */
  }
}

/**
 * Whether the page should ask for Google busy time at all. It waits for the connection list (one request, shared with the status banner)
 * and asks only when somebody has an active Google connection: in local mode (nothing connected, or the connector switched off on the
 * server) there is no Google to read, so no request is sent and nothing lands in the console.
 */
export function shouldFetchGoogleBusy(connections: { isPending: boolean; isError: boolean; data?: ReadonlyArray<{ status: string }> | null }): boolean {
  if (isCalendarConnectorKnownOff()) return false;
  if (connections.isPending || connections.isError) return false;
  return (connections.data ?? []).some((c) => c.status === "active");
}
