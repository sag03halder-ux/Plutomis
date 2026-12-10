// The Plutomis extension tools API (LinkedIn connect, people, lists, campaigns, notes, tasks, save a page). Same transport rules as
// core/api.js: the device token as a bearer header, never cookies, never cached. Pure: fetch and the token source are injected.
import { ApiError } from "./api.js";

export function createToolsApi({ origin, getToken, fetchImpl = (...a) => fetch(...a) }) {
  const base = `${origin.replace(/\/$/, "")}/api/v1/extension`;

  async function call(method, path, body) {
    const token = getToken ? await getToken() : null;
    const headers = { ...(token ? { authorization: `Bearer ${token}` } : {}) };
    let payload;
    if (body !== undefined) {
      headers["content-type"] = "application/json";
      payload = JSON.stringify(body);
    }
    let res;
    try {
      res = await fetchImpl(`${base}${path}`, { method, headers, body: payload, cache: "no-store", credentials: "omit" });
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
  const q = (params) => {
    const s = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== "")).toString();
    return s ? `?${s}` : "";
  };

  return {
    /** 404 when the workspace's server has the tools switched off; 403 tools_not_allowed when this browser was paired before. */
    features: () => call("GET", "/features"),
    linkedinAccounts: () => call("GET", "/linkedin/accounts"),
    /** The cookie goes in the body of this one request and nowhere else. */
    connectLinkedIn: ({ accessToken, premiumToken, userAgent, accountId }) =>
      call("POST", "/linkedin/connect", { access_token: accessToken, ...(premiumToken ? { premium_token: premiumToken } : {}), user_agent: userAgent, ...(accountId ? { linkedin_account_id: accountId } : {}) }),
    solveCheckpoint: (pendingId, code) => call("POST", "/linkedin/checkpoint", { pending_id: pendingId, ...(code ? { code } : { check: true }) }),
    person: ({ url }) => call("GET", `/people/lookup${q({ url })}`),
    lists: () => call("GET", "/lists"),
    campaigns: () => call("GET", "/campaigns"),
    addToList: (body) => call("POST", "/people/add-to-list", body),
    addToCampaign: (leadId, campaignId) => call("POST", `/people/${encodeURIComponent(leadId)}/campaign`, { campaign_id: campaignId }),
    addNote: (leadId, text) => call("POST", `/people/${encodeURIComponent(leadId)}/notes`, { text }),
    createTask: (body) => call("POST", "/tasks", body),
    savePage: (body) => call("POST", "/pages/save", body),
    forgetDevice: () => call("POST", "/device/revoke"),
  };
}
