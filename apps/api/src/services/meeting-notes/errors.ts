/** Errors of the meeting notes services. The routes turn them into `{ success:false, error:{ code, message } }`. */
import type { Violation } from "../../lib/limits-zod.js";

export class MeetingNotesError extends Error {
    status: number;
    code: string;
    violations?: Violation[];
    extra?: Record<string, unknown>;
    constructor(status: number, code: string, message: string, extra: { violations?: Violation[]; data?: Record<string, unknown> } = {}) {
        super(message);
        this.name = "MeetingNotesError";
        this.status = status;
        this.code = code;
        this.violations = extra.violations;
        this.extra = extra.data;
    }
}

export const notFound = (what = "Meeting note") => new MeetingNotesError(404, "not_found", `${what} not found`);
export const forbidden = (message: string) => new MeetingNotesError(403, "forbidden", message);
export const invalid = (field: string, message: string) => new MeetingNotesError(400, "invalid_request", message, { violations: [{ field, message }] });
export const conflict = (code: string, message: string, data?: Record<string, unknown>) => new MeetingNotesError(409, code, message, { data });
export const capReached = (usedMinutes: number, capMinutes: number) =>
    new MeetingNotesError(402, "minutes_cap_reached", `Your workspace has used its ${capMinutes} meeting note minutes for this month. An admin can raise the limit in Settings.`, {
        data: { used_minutes: usedMinutes, cap_minutes: capMinutes },
    });
export const unprocessable = (code: string, message: string, data?: Record<string, unknown>) => new MeetingNotesError(422, code, message, { data });
export const tooMany = (code: string, message: string, data?: Record<string, unknown>) => new MeetingNotesError(429, code, message, { data });
