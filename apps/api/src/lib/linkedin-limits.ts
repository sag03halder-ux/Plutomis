import { LinkedInServiceError, upstreamStatus } from "./provider-errors.js";

/** LinkedIn (through Unipile) answers 429 when an account has done too much. A run must stop there, not push on. */
export class LinkedInRateLimited extends Error {
    constructor(message = "LinkedIn rate limit reached") {
        super(message);
        this.name = "LinkedInRateLimited";
    }
}

/** Turns an error from the connection service into LinkedInRateLimited when it is a 429; otherwise returns the error as it was. */
export function classifyUnipileError(err: unknown): unknown {
    const message = err instanceof Error ? err.message : String(err);
    const detail = err instanceof LinkedInServiceError ? err.detail : "";
    if (upstreamStatus(err) === 429 || /too_many_requests|Too many requests/i.test(`${message} ${detail}`)) return new LinkedInRateLimited(message.slice(0, 200));
    return err;
}

/** This LinkedIn account used up the calls we allow the daily leads feature in one day. A run must stop and continue tomorrow. */
export class LinkedInBudgetExhausted extends Error {
    constructor(message = "Daily LinkedIn call budget for this account is used up") {
        super(message);
        this.name = "LinkedInBudgetExhausted";
    }
}
