export class HttpError extends Error {
    statusCode;
    constructor(status, message) {
        super(message);
        this.statusCode = status;
    }
}
export const tryCatch = async (fn) => {
    try {
        const result = await fn();
        return { success: true, data: result };
    }
    catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return { success: false, error: message };
    }
};
