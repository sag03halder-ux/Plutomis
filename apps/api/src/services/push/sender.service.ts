/**
 * The Expo push sender. One HTTPS call to Expo's push service per batch of up to 100 messages (https://exp.host/--/api/v2/push/send).
 *
 *  - EXPO_ACCESS_TOKEN is optional: when set, it is sent as a bearer token (needed when "enhanced push security" is on for the Expo account).
 *  - A ticket that says DeviceNotRegistered revokes that token at once. Receipts are checked later by a delayed job (checkReceipts) and revoke the same way.
 *  - Never throws: a failed batch is logged and counted, the request that triggered the push is long finished (this runs in the mobile-push queue worker).
 *  - The messages are built in lib/mobile-push.ts (title and first line only), nothing here adds message text.
 */
import { chunk, EXPO_PUSH_URL, EXPO_RECEIPTS_URL, type ExpoMessage } from "../../lib/mobile-push.js";
import { revokeTokens } from "./devices.service.js";

type Log = { info?: (...a: any[]) => void; warn?: (...a: any[]) => void; error?: (...a: any[]) => void };
export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number; json: () => Promise<any> }>;

export type SendDeps = {
    fetchFn?: FetchLike;
    log?: Log;
    /** pause before the single retry of a batch (network error, 429, 5xx) */
    retryDelayMs?: number;
    sleep?: (ms: number) => Promise<void>;
    revoke?: (tokens: string[]) => Promise<number>;
    env?: NodeJS.ProcessEnv;
};

export type SendResult = { sent: number; failed: number; revoked: number; tickets: { id: string; token: string }[] };

function headers(env: NodeJS.ProcessEnv): Record<string, string> {
    const h: Record<string, string> = { Accept: "application/json", "Content-Type": "application/json" };
    const access = env.EXPO_ACCESS_TOKEN?.trim();
    if (access) h.Authorization = `Bearer ${access}`;
    return h;
}

const defaultFetch: FetchLike = (url, init) => fetch(url, init) as any;
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function post(url: string, body: unknown, deps: SendDeps): Promise<any | null> {
    const env = deps.env ?? process.env;
    const doFetch = deps.fetchFn ?? defaultFetch;
    const sleep = deps.sleep ?? defaultSleep;
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const res = await doFetch(url, { method: "POST", headers: headers(env), body: JSON.stringify(body) });
            if (res.ok) return await res.json();
            if (res.status === 429 || res.status >= 500) {
                deps.log?.warn?.({ status: res.status, attempt }, "[MOBILE_PUSH] Expo answered with a retryable status");
            } else {
                deps.log?.error?.({ status: res.status }, "[MOBILE_PUSH] Expo refused the request");
                return null;
            }
        } catch (err: any) {
            deps.log?.warn?.({ err: err?.message, attempt }, "[MOBILE_PUSH] Expo request failed");
        }
        if (attempt === 0) await sleep(deps.retryDelayMs ?? 1000);
    }
    return null;
}

/** Sends the messages in batches of 100 and handles every ticket. */
export async function sendMessages(messages: ExpoMessage[], deps: SendDeps = {}): Promise<SendResult> {
    const result: SendResult = { sent: 0, failed: 0, revoked: 0, tickets: [] };
    const revoke = deps.revoke ?? revokeTokens;
    const dead: string[] = [];
    for (const batch of chunk(messages)) {
        const json = await post(EXPO_PUSH_URL, batch, deps);
        const tickets: any[] | null = Array.isArray(json?.data) ? json.data : null;
        if (!tickets) {
            result.failed += batch.length;
            continue;
        }
        tickets.forEach((t, i) => {
            const token = batch[i]?.to;
            if (t?.status === "ok") {
                result.sent++;
                if (t.id && token) result.tickets.push({ id: String(t.id), token });
            } else {
                result.failed++;
                if (t?.details?.error === "DeviceNotRegistered" && token) dead.push(token);
                else deps.log?.warn?.({ error: t?.details?.error ?? t?.message }, "[MOBILE_PUSH] Expo rejected a message");
            }
        });
        // a short answer (fewer tickets than messages) leaves the rest unknown: counted as failed, never as sent
        if (tickets.length < batch.length) result.failed += batch.length - tickets.length;
    }
    if (dead.length > 0) {
        try {
            result.revoked = await revoke(dead);
        } catch (err: any) {
            deps.log?.error?.({ err: err?.message }, "[MOBILE_PUSH] could not revoke dead tokens");
        }
    }
    return result;
}

/** Looks up the receipts of earlier tickets (Expo keeps them for about a day) and revokes tokens whose device is gone. */
export async function checkReceipts(entries: { id: string; token: string }[], deps: SendDeps = {}): Promise<{ checked: number; revoked: number }> {
    const revoke = deps.revoke ?? revokeTokens;
    const tokenOf = new Map(entries.map((e) => [e.id, e.token]));
    const dead: string[] = [];
    let checked = 0;
    for (const batch of chunk(entries, 300)) {
        const json = await post(EXPO_RECEIPTS_URL, { ids: batch.map((e) => e.id) }, deps);
        const data = json?.data;
        if (!data || typeof data !== "object") continue;
        for (const [id, r] of Object.entries<any>(data)) {
            checked++;
            if (r?.status === "error" && r?.details?.error === "DeviceNotRegistered") {
                const token = tokenOf.get(id);
                if (token) dead.push(token);
            }
        }
    }
    let revoked = 0;
    if (dead.length > 0) {
        try {
            revoked = await revoke(dead);
        } catch (err: any) {
            deps.log?.error?.({ err: err?.message }, "[MOBILE_PUSH] could not revoke dead tokens from receipts");
        }
    }
    return { checked, revoked };
}
