/** An error the public API and the key/webhook routes translate to a status and a { success: false, error: { code, message } } body. */
export class PublicApiError extends Error {
    constructor(
        public status: number,
        public code: string,
        message: string,
        public extra?: Record<string, unknown>,
    ) {
        super(message);
        this.name = "PublicApiError";
    }
}

export const notFound = (what: string) => new PublicApiError(404, "not_found", `${what} not found`);
export const badRequest = (message: string, extra?: Record<string, unknown>) => new PublicApiError(400, "invalid_request", message, extra);
