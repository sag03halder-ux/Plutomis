/**
 * One shared read of GET /api/v1/me.
 *
 * Every page load used to call /me five times (the auth provider, the workspace provider, the subscription hook, the billing
 * banner, the accounts page each asked on their own). Callers now ask here: a request that is already on its way is shared, and
 * the answer is reused for a few seconds. Anything that changed the profile (a seat change, a name change, signing in or out)
 * calls `invalidateMe()` or asks with `{ force: true }`, so nobody reads a stale profile after their own change.
 */
import { API_URL } from "@/lib/auth-api";
import { getAuthHeader, onActiveWorkspaceChange } from "@/lib/api/api-context";

/** How long an answer is reused. Short on purpose: it only has to cover the providers that mount together. */
export const ME_REUSE_MS = 15_000;

type MeBody = { success?: boolean; data?: any; error?: { message?: string } } & Record<string, any>;

let inflight: Promise<MeBody> | null = null;
let cached: { at: number; body: MeBody } | null = null;
let generation = 0;

export function invalidateMe(): void {
  cached = null;
  inflight = null;
  generation += 1;
}

/** The parsed JSON body of /api/v1/me (`{ success, data, tenant }`). Rejects on a network failure; a non-2xx answer is returned, not cached. */
export function fetchMe(opts: { force?: boolean; now?: number } = {}): Promise<MeBody> {
  const now = opts.now ?? Date.now();
  if (!opts.force) {
    if (cached && now - cached.at < ME_REUSE_MS) return Promise.resolve(cached.body);
    if (inflight) return inflight;
  } else {
    invalidateMe();
  }
  const gen = generation;
  const p = fetch(`${API_URL}/api/v1/me`, { credentials: "include", headers: { ...getAuthHeader() } })
    .then(async (res) => {
      const body = (await res.json().catch(() => ({ success: false }))) as MeBody;
      if (res.ok && body?.success !== false && gen === generation) cached = { at: Date.now(), body };
      return body;
    })
    .finally(() => {
      if (inflight === p) inflight = null;
    });
  inflight = p;
  return p;
}

// A different active workspace is a different request (the header changes): never reuse the answer across it.
onActiveWorkspaceChange(() => invalidateMe());
