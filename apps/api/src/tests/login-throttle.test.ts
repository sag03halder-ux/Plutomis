import { describe, expect, it } from "vitest";
import { LoginThrottle } from "../lib/login-throttle.js";

const make = () => { let t = 1_000_000; const th = new LoginThrottle({ maxFailures: 3, windowMs: 60_000, now: () => t }); return { th, tick: (ms: number) => { t += ms; } }; };
const keys = ["ip:1.2.3.4", "email:a@x.io"];

describe("LoginThrottle", () => {
    it("allows failures up to the limit, then says how long to wait", () => {
        const { th, tick } = make();
        for (let i = 0; i < 3; i++) { expect(th.retryAfterSeconds(keys)).toBe(0); th.recordFailure(keys); tick(1000); }
        expect(th.retryAfterSeconds(keys)).toBe(57);                 // the oldest failure leaves the window in 57 s
    });
    it("lets the caller back in once the window has passed", () => {
        const { th, tick } = make();
        for (let i = 0; i < 3; i++) th.recordFailure(keys);
        expect(th.retryAfterSeconds(keys)).toBeGreaterThan(0);
        tick(60_001);
        expect(th.retryAfterSeconds(keys)).toBe(0);
        expect(th.size).toBe(0);                                     // expired entries are not kept
    });
    it("blocks on either key: one address guessing many emails, or many addresses guessing one email", () => {
        const { th } = make();
        for (let i = 0; i < 3; i++) th.recordFailure(["ip:9.9.9.9", `email:user${i}@x.io`]);
        expect(th.retryAfterSeconds(["ip:9.9.9.9", "email:fresh@x.io"])).toBeGreaterThan(0);
        expect(th.retryAfterSeconds(["ip:8.8.8.8", "email:fresh@x.io"])).toBe(0);
        for (let i = 0; i < 3; i++) th.recordFailure([`ip:10.0.0.${i}`, "email:target@x.io"]);
        expect(th.retryAfterSeconds(["ip:7.7.7.7", "email:target@x.io"])).toBeGreaterThan(0);
    });
    it("a successful login clears the counters", () => {
        const { th } = make();
        for (let i = 0; i < 3; i++) th.recordFailure(keys);
        th.clear(keys);
        expect(th.retryAfterSeconds(keys)).toBe(0);
    });
});
