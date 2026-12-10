/**
 * DIY JWT Auth Library
 *
 * - Sign JWT tokens with HS256
 * - Verify tokens and decode payload
 * - Hash passwords with bcrypt
 * - Verify Google OAuth ID tokens
 */
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import { OAuth2Client } from "google-auth-library";
import crypto from "crypto";
import { requiredSecret } from "../lib/required-secret.js";
const JWT_SECRET = requiredSecret("JWT_SECRET");
const JWT_EXPIRES_IN = "30d";
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || "";
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || "";
const NODE_ENV = process.env.NODE_ENV || "development";
// Build redirect URI based on the request origin (adapts to any frontend URL)
function getGoogleRedirectUri(origin) {
    return `${origin}/api/auth/google/callback`;
}
const googleClient = new OAuth2Client(GOOGLE_CLIENT_ID);
export function signToken(payload) {
    return jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN });
}
export function verifyToken(token) {
    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        return decoded;
    }
    catch {
        return null;
    }
}
// =====================================================
// Password Hashing
// =====================================================
export async function hashPassword(password) {
    return bcrypt.hash(password, 10);
}
export async function verifyPassword(password, hash) {
    return bcrypt.compare(password, hash);
}
/**
 * Verify a Google ID token (the credential returned by Google Sign-In on the client)
 * and extract the user profile.
 */
export async function verifyGoogleToken(idToken) {
    try {
        const ticket = await googleClient.verifyIdToken({
            idToken,
            audience: GOOGLE_CLIENT_ID,
        });
        const payload = ticket.getPayload();
        if (!payload || !payload.sub || !payload.email)
            return null;
        return {
            googleId: payload.sub,
            email: payload.email,
            name: payload.name || payload.email.split("@")[0],
            avatarUrl: payload.picture || "",
            emailVerified: payload.email_verified || false,
        };
    }
    catch (err) {
        console.error("Google token verification failed:", err);
        return null;
    }
}
// =====================================================
// Google OAuth Redirect Flow (replaces popup-based auth)
// =====================================================
/**
 * Generate the Google OAuth consent URL for redirect-based auth.
 * Uses access_type=offline to get a refresh token.
 * @param origin - the frontend origin (e.g. http://localhost:5173)
 */
export function getGoogleOAuthConsentUrl(state, origin) {
    const redirectUri = `${origin}/api/auth/google/callback`;
    const params = new URLSearchParams({
        client_id: GOOGLE_CLIENT_ID,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: "openid email profile",
        access_type: "offline",
        prompt: "consent",
        state,
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}
/**
 * Exchange an authorization code for tokens and return the user profile.
 * @param origin - the frontend origin (must match what was used in the consent URL)
 */
export async function exchangeGoogleCode(code, origin) {
    try {
        const redirectUri = `${origin}/api/auth/google/callback`;
        const response = await fetch("https://oauth2.googleapis.com/token", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
                client_id: GOOGLE_CLIENT_ID,
                client_secret: GOOGLE_CLIENT_SECRET,
                code,
                grant_type: "authorization_code",
                redirect_uri: redirectUri,
            }),
        });
        if (!response.ok) {
            const errText = await response.text();
            console.error("Google token exchange failed:", response.status, errText);
            return null;
        }
        const tokens = await response.json();
        if (!tokens.id_token) {
            console.error("No id_token in token exchange response");
            return null;
        }
        // Verify the returned ID token
        const profile = await verifyGoogleToken(tokens.id_token);
        return profile;
    }
    catch (err) {
        console.error("Google code exchange error:", err);
        return null;
    }
}
// =====================================================
// Session ID Generation
// =====================================================
export function generateSessionId() {
    return crypto.randomBytes(32).toString("hex");
}
