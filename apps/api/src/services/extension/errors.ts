/** Errors of the extension tools. The routes answer `{ success:false, error:{ code, message } }` with the status. Messages are plain English for the panel. */
export class ExtensionError extends Error {
    status: number;
    code: string;
    constructor(status: number, code: string, message: string) {
        super(message);
        this.name = "ExtensionError";
        this.status = status;
        this.code = code;
    }
}
