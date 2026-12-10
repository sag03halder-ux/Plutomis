/** ownAppOrigin: payment return addresses go only to our own app (APP_URL). */
import { describe, expect, it } from "vitest";
import { ownAppOrigin } from "../lib/app-url.js";

const env = (APP_URL?: string) => ({ ...(APP_URL === undefined ? {} : { APP_URL }) }) as NodeJS.ProcessEnv;

describe("ownAppOrigin", () => {
    it("accepts any address on one of our app origins, as its origin", () => {
        const e = env("https://app.plutomis.com, https://app.plutomis.com/");
        expect(ownAppOrigin("https://app.plutomis.com/Billing?x=1", e)).toBe("https://app.plutomis.com");
        expect(ownAppOrigin("https://app.plutomis.com", e)).toBe("https://app.plutomis.com");
    });
    it("refuses other sites, look-alikes, other schemes and ports, and junk", () => {
        const e = env("https://app.plutomis.com");
        for (const bad of ["https://evil.example", "https://app.plutomis.com.evil.example", "http://app.plutomis.com", "https://app.plutomis.com:8443", "javascript:alert(1)", "not a url", "", null, undefined]) {
            expect(ownAppOrigin(bad, e)).toBeNull();
        }
    });
    it("with APP_URL unset (local development) any valid URL's origin is accepted, as before", () => {
        expect(ownAppOrigin("http://localhost:5173/x", env())).toBe("http://localhost:5173");
        expect(ownAppOrigin("nope", env())).toBeNull();
    });
});
