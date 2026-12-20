/**
 * Errors from the LinkedIn / email connection service, in words a person can read.
 *
 * The connection provider's own message and response body can be long, technical and name the provider. They stay in
 * `detail` (and so in the server log, where errors are logged with their own properties) and never go into `message`,
 * which is what reaches the browser, notifications and stored statuses. Code that used to read the old message text
 * reads `status` instead (see `upstreamStatus`).
 */

export type UpstreamService = "linkedin" | "email";

/** A plain message for an HTTP status from the connection service. Always contains the status in brackets. */
export function plainLinkedInMessage(status: number, service: UpstreamService = "linkedin"): string {
    const who = service === "email" ? "your email provider" : "LinkedIn";
    const Who = service === "email" ? "Your email provider" : "LinkedIn";
    if (status === 429) return `${Who} asked us to slow down (${status}). Try again in a few minutes.`;
    if (status === 401 || status === 403) return `${Who} did not accept this account's sign in (${status}). Reconnect the account and try again.`;
    if (status === 404) return `${Who} could not find what was asked for (${status}).`;
    if (status >= 500) return `${Who} is not responding right now (${status}). Try again in a few minutes.`;
    return `${Who} did not accept the request (${status}). Try again in a few minutes.`;
}

/** The connection service a request path belongs to: email calls go to /emails, everything else is LinkedIn. */
export function serviceOfPath(path: string): UpstreamService {
    return /\/api\/v1\/(emails|mails)(\/|\?|$)/.test(path) ? "email" : "linkedin";
}

export class LinkedInServiceError extends Error {
    readonly status: number;
    /** The provider's raw answer. For logs only: never put it in a response. */
    readonly detail: string;
    readonly service: UpstreamService;
    constructor(status: number, detail: unknown = "", service: UpstreamService = "linkedin") {
        super(plainLinkedInMessage(status, service));
        this.name = "Error";
        this.status = status;
        this.service = service;
        this.detail = typeof detail === "string" ? detail.slice(0, 2000) : JSON.stringify(detail ?? "").slice(0, 2000);
    }
}

/** The HTTP status of an error from the connection service, or null when it is some other error. */
export function upstreamStatus(err: unknown): number | null {
    if (err instanceof LinkedInServiceError) return err.status;
    const s = (err as { upstreamStatus?: unknown } | null)?.upstreamStatus;
    return typeof s === "number" ? s : null;
}

/** Writes the provider's raw answer to the server log (when a logger is at hand) and returns the plain error to throw. */
export function upstreamError(status: number, detail: unknown, log?: { error?: (o: object, m?: string) => void } | null, context = "upstream"): LinkedInServiceError {
    const err = new LinkedInServiceError(status, detail);
    try {
        log?.error?.({ context, status, detail: err.detail }, "connection service refused a request");
    } catch {
        /* logging never changes the outcome */
    }
    return err;
}

/** What a person may read about a failed call to the connection service: the plain message of a service error, otherwise a general one. */
export function plainUpstreamMessage(err: unknown): string {
    if (err instanceof LinkedInServiceError) return err.message;
    return "LinkedIn could not be reached right now. Try again in a few minutes.";
}
