/**
 * The origins Better Auth trusts: the web apps from CORS_ORIGIN (unchanged), plus the native app's deep link scheme.
 *
 * - `plutomis://` is the scheme of the Plutomis mobile app (Expo). Better Auth checks the `expo-origin` header and OAuth callback URLs
 *   against this list, so sign in from the app (email and password, Google) works.
 * - `exp://` is Expo Go during development only; it is never trusted in production.
 *
 * CORS (lib/cors-origin.ts) is a separate list for browsers: a native app does not send CORS preflights.
 *
 * In production a localhost web origin is dropped even when CORS_ORIGIN lists it (the compose file lists the local dev servers):
 * Better Auth uses this list for redirect and callback URLs too, and nothing in production legitimately lives on localhost.
 */
import { isLocalhost } from "../lib/cors-origin.js";
export const MOBILE_APP_SCHEME_ORIGIN = "plutomis://";
export const EXPO_GO_DEV_ORIGIN = "exp://";
export const DEFAULT_WEB_ORIGINS = "http://localhost:5173,http://localhost:3000";

export function buildTrustedOrigins(env: NodeJS.ProcessEnv = process.env): string[] {
    const web = (env.CORS_ORIGIN || DEFAULT_WEB_ORIGINS)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .filter((o) => !(env.NODE_ENV === "production" && isLocalhost(o)));
    const native = [MOBILE_APP_SCHEME_ORIGIN];
    if (env.NODE_ENV !== "production") native.push(EXPO_GO_DEV_ORIGIN);
    return [...new Set([...web, ...native])];
}
