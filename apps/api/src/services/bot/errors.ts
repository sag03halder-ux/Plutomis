/** Errors of the bot configuration and knowledge services. The routes turn them into the shared `{ success:false, error }` body. */
import type { Violation } from "../../lib/limits-zod.js";

export class BotError extends Error {
    status: number;
    code: string;
    violations?: Violation[];
    extra?: Record<string, unknown>;
    constructor(status: number, code: string, message: string, extra: { violations?: Violation[]; data?: Record<string, unknown> } = {}) {
        super(message);
        this.name = "BotError";
        this.status = status;
        this.code = code;
        this.violations = extra.violations;
        this.extra = extra.data;
    }
}

export const notFound = (what: string) => new BotError(404, "not_found", `${what} not found`);
export const forbidden = (message: string) => new BotError(403, "forbidden", message);
export const invalid = (field: string, message: string) => new BotError(400, "invalid_request", message, { violations: [{ field, message }] });
export const invalidMany = (violations: Violation[]) =>
    new BotError(400, "invalid_request", violations.map((v) => v.message).join("; "), { violations });
