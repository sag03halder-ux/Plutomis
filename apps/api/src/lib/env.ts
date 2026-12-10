export const required = (keys) => {
    const missing = keys.filter((k) => !process.env[k] || process.env[k] === "");
    if (missing.length > 0) {
        throw new Error(`Missing required env vars: ${missing.join(", ")}`);
    }
};
export const env = (key, fallback) => {
    const val = process.env[key];
    if (val === undefined || val === "")
        return fallback;
    return val;
};
export const envNumber = (key, fallback) => {
    const val = process.env[key];
    if (val === undefined || val === "")
        return fallback;
    const n = parseInt(val, 10);
    return Number.isFinite(n) ? n : fallback;
};
export const envBool = (key, fallback) => {
    const val = process.env[key];
    if (val === undefined || val === "")
        return fallback;
    return val === "true" || val === "1";
};
