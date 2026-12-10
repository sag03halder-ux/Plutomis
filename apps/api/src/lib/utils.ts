import { HttpError } from "./errors.js";
import { env, required } from "./env.js";
export const parseJsonBody = (body, opts = {}) => {
    if (opts.allowEmpty === undefined) {
        opts.allowEmpty = true;
    }
    if (!body || (typeof body === "string" && body.length === 0)) {
        if (opts.allowEmpty)
            return {};
        throw new HttpError(400, "Request body cannot be empty");
    }
    try {
        if (typeof body === "string") {
            return JSON.parse(body);
        }
        return body;
    }
    catch {
        throw new HttpError(400, "Invalid JSON body");
    }
};
export const requireFields = (obj, fields) => {
    const missing = fields.filter((f) => obj[f] === undefined);
    if (missing.length) {
        throw new Error(`Missing fields: ${missing.join(", ")}`);
    }
};
export const getRequiredEnv = (key) => {
    required([key]);
    return env(key);
};
export const json = (res, data, status = 200) => {
    return res.code(status).header("Access-Control-Allow-Origin", "*").header("Access-Control-Allow-Methods", "GET, POST, OPTIONS").header("Access-Control-Allow-Headers", "authorization, content-type").send(data);
};
export const error = (res, message, status = 500) => {
    return res.code(status).header("Access-Control-Allow-Origin", "*").header("Access-Control-Allow-Methods", "GET, POST, OPTIONS").header("Access-Control-Allow-Headers", "authorization, content-type").send({ error: message });
};
