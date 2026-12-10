/**
 * TEST ONLY. A scriptable adapter for tests of the hub and of modules built on it. Never registered by the server.
 * Import from tests, not from production code.
 */
import { GrantRevokedError, TransientProviderError } from "./errors.js";
import type { HealthResult, IntegrationAdapter, ProviderRateLimits, RefreshInput, RefreshResult } from "./adapter.js";

export interface FakeAdapter extends IntegrationAdapter {
    refreshCalls: RefreshInput[];
    healthCalls: number;
    revokeCalls: number;
    /** what the next refresh calls do, in order; the last entry repeats. A function result may be async (to hold a refresh open). */
    script: Array<"ok" | "rotate" | "invalid_grant" | "transient" | ((n: number) => Promise<RefreshResult> | RefreshResult)>;
    health: HealthResult;
    expiresInSeconds: number;
}

export function createFakeAdapter(provider = "fake", rateLimits?: ProviderRateLimits): FakeAdapter {
    let n = 0;
    const a: FakeAdapter = {
        provider,
        rateLimits: rateLimits ?? { provider: [{ name: "1s", windowMs: 1000, limit: 50 }], account: [{ name: "1s", windowMs: 1000, limit: 10 }] },
        refreshCalls: [],
        healthCalls: 0,
        revokeCalls: 0,
        script: ["ok"],
        health: { status: "healthy" },
        expiresInSeconds: 3600,
        async refresh(input) {
            a.refreshCalls.push(input);
            n += 1;
            const step = a.script[Math.min(n - 1, a.script.length - 1)];
            if (typeof step === "function") return step(n);
            if (step === "invalid_grant") throw new GrantRevokedError();
            if (step === "transient") throw new TransientProviderError("fake transient", 1000);
            const base: RefreshResult = { accessToken: `fake-access-${n}`, expiresInSeconds: a.expiresInSeconds };
            return step === "rotate" ? { ...base, refreshToken: `fake-refresh-${n}` } : base;
        },
        async healthCheck() { a.healthCalls += 1; return a.health; },
        async revoke() { a.revokeCalls += 1; return true; },
    };
    return a;
}
