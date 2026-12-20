import { recordUnipileEvent, unipileAccountFromUrl } from "../services/ops-recorder.service.js";
import { LinkedInServiceError, plainLinkedInMessage, serviceOfPath } from "./provider-errors.js";

export function getUnipileConfig() {
    const apiKey = process.env.UNIPILE_API_KEY;
    const apiUrl = process.env.UNIPILE_API_URL?.replace(/\/$/, "");
    if (!apiKey || !apiUrl) {
        throw new Error("UNIPILE_API_KEY and UNIPILE_API_URL are required");
    }
    return { apiKey, apiUrl };
}
// Optional: serve Unipile's hosted auth page from your own domain (UNIPILE_AUTH_DOMAIN, for example https://auth.example.com,
// set up as a custom domain in your Unipile account). Unset: the link stays on account.unipile.com.
export function applyUnipileAuthDomain(url) {
    if (!url || typeof url !== "string")
        return url;
    const custom = (process.env.UNIPILE_AUTH_DOMAIN ?? "").trim().replace(/\/+$/, "");
    if (!custom || !url.includes("account.unipile.com"))
        return url;
    return url.replace("https://account.unipile.com", custom);
}
export async function unipileFetch(path, options = {}) {
    const { apiKey, apiUrl } = getUnipileConfig();
    const url = path.startsWith("http") ? path : `${apiUrl}${path.startsWith("/") ? path : `/${path}`}`;
    const res = await fetch(url, {
        ...options,
        headers: {
            accept: "application/json",
            "X-API-KEY": apiKey,
            ...(options.headers || {}),
        },
    });
    if (!res.ok) {
        const text = await res.text();
        // counted per account and day for the admin overview (429 = told to slow down); never blocks the error below
        void recordUnipileEvent(unipileAccountFromUrl(url), res.status);
        throw new LinkedInServiceError(res.status, text, serviceOfPath(url));
    }
    return res.json();
}
export async function fetchLinkedInProfile(profileId, unipileAccountId) {
    const { apiUrl } = getUnipileConfig();
    const url = `${apiUrl}/api/v1/users/${encodeURIComponent(profileId)}?linkedin_sections=*_preview&account_id=${encodeURIComponent(unipileAccountId)}`;
    return unipileFetch(url);
}
export async function checkLinkedInConnection(profileId, unipileAccountId) {
    try {
        const profile = await fetchLinkedInProfile(profileId, unipileAccountId);
        return profile.is_relationship === true;
    }
    catch {
        return false;
    }
}
export async function sendLinkedInInvite(params) {
    const { apiKey, apiUrl } = getUnipileConfig();
    const payload = {
        provider_id: params.profile_id,
        account_id: params.account_id,
    };
    if (params.message?.trim()) {
        payload.message = params.message.trim().slice(0, 300);
    }
    const res = await fetch(`${apiUrl}/api/v1/users/invite`, {
        method: "POST",
        headers: {
            accept: "application/json",
            "content-type": "application/json",
            "X-API-KEY": apiKey,
        },
        body: JSON.stringify(payload),
    });
    const text = await res.text();
    let body = text;
    try {
        body = JSON.parse(text);
    }
    catch {
        /* keep text */
    }
    if (!res.ok) {
        return { ok: false, status: res.status, body };
    }
    return { ok: true, data: body };
}
export async function sendLinkedInChatMessage(params) {
    const { apiKey, apiUrl } = getUnipileConfig();
    const form = new FormData();
    if (params.text)
        form.append("text", params.text);
    form.append("account_id", params.account_id);
    // files read from the Files store at send time (Unipile: multipart `attachments` parts)
    for (const f of params.files || [])
        form.append("attachments", new Blob([new Uint8Array(f.bytes)], { type: f.mime }), f.name);
    const res = await fetch(`${apiUrl}/api/v1/chats/${encodeURIComponent(params.chat_id)}/messages`, {
        method: "POST",
        headers: { accept: "application/json", "X-API-KEY": apiKey },
        body: form,
    });
    const text = await res.text();
    let body = text;
    try {
        body = JSON.parse(text);
    }
    catch {
        /* keep */
    }
    if (!res.ok) {
        return { ok: false, status: res.status, body };
    }
    return { ok: true, data: body };
}
export async function createLinkedInChat(params) {
    const { apiKey, apiUrl } = getUnipileConfig();
    const form = new FormData();
    form.append("attendees_ids", params.attendee_id);
    form.append("account_id", params.account_id);
    if (params.text)
        form.append("text", params.text);
    const res = await fetch(`${apiUrl}/api/v1/chats`, {
        method: "POST",
        headers: { accept: "application/json", "X-API-KEY": apiKey },
        body: form,
    });
    const text = await res.text();
    let body = text;
    try {
        body = JSON.parse(text);
    }
    catch {
        /* keep */
    }
    if (res.status === 422) {
        const err = typeof body === "object" && body !== null && "detail" in body
            ? String(body.detail)
            : "invalid_recipient";
        return { ok: false, skipped: true, error: err };
    }
    if (!res.ok) {
        return { ok: false, status: res.status, body };
    }
    return { ok: true, data: body };
}
export async function createLinkedInPost(params) {
    const { apiKey, apiUrl } = getUnipileConfig();
    if (!params.account_id) {
        return { ok: false, status: undefined, error: "account_id is required", body: null };
    }
    if (!params.text || !params.text.trim()) {
        return { ok: false, status: undefined, error: "text is required", body: null };
    }
    if (params.text.length > 3000) {
        return {
            ok: false,
            status: undefined,
            error: `text exceeds LinkedIn 3000-char limit (got ${params.text.length})`,
            body: null,
        };
    }
    if (params.external_link &&
        !/^https?:\/\//i.test(params.external_link)) {
        return {
            ok: false,
            status: undefined,
            error: "external_link must start with http:// or https://",
            body: null,
        };
    }
    // Unipile's /api/v1/posts only accepts multipart/form-data — even for
    // text-only posts it rejects a JSON body with "Expected object, received
    // array" because its validator matches the form branch that requires
    // `attachments` / `video_thumbnail` (multipart files). Sending as JSON
    // makes every cron publish fail. We use FormData unconditionally.
    const form = new FormData();
    form.append("account_id", params.account_id);
    form.append("text", params.text);
    if (params.external_link) {
        form.append("external_link", params.external_link);
    }
    if (params.mentions && params.mentions.length > 0) {
        for (const m of params.mentions) {
            form.append("mentions", String(m));
        }
    }
    // Image / video attachments — caller passes in-memory Blobs (or
    // { buffer, filename, contentType } shapes) since Unipile wants the
    // actual binary files in multipart `attachments` field.
    if (params.attachments && params.attachments.length > 0) {
        for (const file of params.attachments) {
            const blob = file instanceof Blob
                ? file
                : new Blob([file.buffer], { type: file.contentType ?? "application/octet-stream" });
            form.append("attachments", blob, file.filename ?? "attachment");
        }
    }
    let res;
    try {
        res = await fetch(`${apiUrl}/api/v1/posts`, {
            method: "POST",
            headers: {
                accept: "application/json",
                "X-API-KEY": apiKey,
                // Intentionally do NOT set content-type — fetch sets the
                // multipart boundary automatically.
            },
            body: form,
        });
    }
    catch (err) {
        return {
            ok: false,
            status: undefined,
            error: `Network error: ${err instanceof Error ? err.message : String(err)}`,
            body: null,
        };
    }
    const text = await res.text();
    let body = text;
    try {
        body = JSON.parse(text);
    }
    catch {
        /* keep as text */
    }
    if (!res.ok) {
        // Try to extract the provider's error fields for a friendly message.
        // Unipile returns either { detail, message } (validation errors) or
        // { type: "errors/invalid_credentials", title, status } (auth/provider
        // errors). Prefer the most descriptive field available.
        let friendly = plainLinkedInMessage(res.status);
        if (typeof body === "object" && body !== null) {
            const b = body;
            if (typeof b.detail === "string")
                friendly = b.detail;
            else if (typeof b.title === "string")
                friendly = b.title;
            else if (typeof b.message === "string")
                friendly = b.message;
            else if (typeof b.error_type === "string")
                friendly = b.error_type;
            else if (typeof b.type === "string")
                friendly = b.type;
        }
        return { ok: false, status: res.status, error: friendly, body };
    }
    // Success — 201. Pull out the IDs we need.
    const obj = (typeof body === "object" && body !== null
        ? body
        : {});
    const id = typeof obj.id === "string" ? obj.id : "";
    const social_id = typeof obj.social_id === "string" ? obj.social_id : "";
    // Unipile's /api/v1/posts returns {"object":"PostCreated","post_id":"..."}
    // — neither `id` nor `social_id` is populated. Accept `post_id` too.
    const post_id = typeof obj.post_id === "string" ? obj.post_id : "";
    if (!social_id && !id && !post_id) {
        // Defensive: Unipile returned 2xx but no IDs. Treat as failure.
        return {
            ok: false,
            status: res.status,
            error: "LinkedIn accepted the post but did not return its id.",
            body,
        };
    }
    return { ok: true, id: id || post_id, social_id: social_id || post_id, raw: obj };
}
