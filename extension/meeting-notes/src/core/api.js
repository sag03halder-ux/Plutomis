// The Plutomis meeting notes API as the extension uses it (device token only). Pure: fetch and the token source are injected.

export class ApiError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
  /** Worth trying again later: the network, a busy server, a timeout. */
  get retryable() {
    return this.status === 0 || this.status === 408 || this.status === 429 || this.status >= 500;
  }
}

export function createApi({ origin, getToken, fetchImpl = (...a) => fetch(...a) }) {
  const base = `${origin.replace(/\/$/, "")}/api/v1/meeting-notes`;

  async function call(method, path, { body, headers = {}, raw } = {}) {
    const token = getToken ? await getToken() : null;
    const h = { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers };
    let payload;
    if (raw !== undefined) payload = raw;
    else if (body !== undefined) {
      h["content-type"] = "application/json";
      payload = JSON.stringify(body);
    }
    let res;
    try {
      res = await fetchImpl(`${base}${path}`, { method, headers: h, body: payload, cache: "no-store", credentials: "omit" });
    } catch {
      throw new ApiError(0, "network", "Cannot reach Plutomis");
    }
    let json = null;
    try {
      json = await res.json();
    } catch {
      /* not JSON */
    }
    if (!res.ok) {
      const { error, success, ...rest } = json || {};
      throw new ApiError(res.status, error?.code || `http_${res.status}`, error?.message || `Plutomis answered ${res.status}`, rest);
    }
    return json;
  }

  return {
    /** scopes ["tools"]: also ask for the LinkedIn and task tools (the server grants them only when the workspace's server has them on). */
    exchange: (code, deviceLabel, scopes) => call("POST", "/pairing/exchange", { body: { code, device_label: deviceLabel, ...(scopes?.length ? { scopes } : {}) } }),
    me: () => call("GET", "/device/me"),
    /** { calendar: true } also asks for the meetings on the person's Google Calendar (and the calendar status). */
    meetings: ({ calendar = false } = {}) => call("GET", `/device/meetings${calendar ? "?calendar=1" : ""}`),
    consent: (version) => call("POST", "/device/consent", { body: { version } }),
    createSession: (body) => call("POST", "/device/sessions", { body }),
    getSession: (id) => call("GET", `/device/sessions/${encodeURIComponent(id)}`),
    putChunk: (id, { index, channel, blob, sha256, startMs, durationMs }) =>
      call("PUT", `/device/sessions/${encodeURIComponent(id)}/chunks/${index}?channel=${channel}&start_ms=${Math.round(startMs)}&duration_ms=${Math.round(durationMs)}`, {
        raw: blob,
        headers: { "content-type": "audio/webm", "x-chunk-sha256": sha256 },
      }),
    finalize: (id, totalChunks, endedAt) => call("POST", `/device/sessions/${encodeURIComponent(id)}/finalize`, { body: { total_chunks: totalChunks, ended_at: endedAt } }),
    cancel: (id) => call("DELETE", `/device/sessions/${encodeURIComponent(id)}`),
  };
}
