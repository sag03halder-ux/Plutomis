/** Errors of the integrations hub. Messages are secret-free and safe to log or show. */

export class IntegrationError extends Error {
    status: number;
    code: string;
    constructor(status: number, code: string, message: string) {
        super(message);
        this.name = "IntegrationError";
        this.status = status;
        this.code = code;
    }
}

/** The provider refused the refresh token (OAuth `invalid_grant`): the user has to reconnect. Never retried. */
export class GrantRevokedError extends Error {
    constructor(message = "invalid_grant") {
        super(message);
        this.name = "GrantRevokedError";
    }
}

/** A failure that may pass: network, timeout, 5xx, 429. Carries the provider's Retry-After when it sent one. */
export class TransientProviderError extends Error {
    retryAfterMs: number | null;
    constructor(message: string, retryAfterMs: number | null = null) {
        super(message);
        this.name = "TransientProviderError";
        this.retryAfterMs = retryAfterMs;
    }
}

/** Our own configuration is missing (client id, secret, token URL). Says nothing about the user's grant. */
export class AdapterConfigError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "AdapterConfigError";
    }
}
