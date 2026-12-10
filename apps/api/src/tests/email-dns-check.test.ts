import { beforeEach, describe, expect, it, vi } from "vitest";
import { checkEmailDns, clearEmailDnsCache, DnsCheckInputError, evaluateDmarc, evaluateSpf, normaliseDomain, REFRESH_COOLDOWN_MS, sendingDomainOf, type DnsResolver } from "../services/email-dns-check.service.js";

type Zone = Record<string, string[] | "timeout">;
const resolverFor = (zone: Zone): DnsResolver & { calls: string[] } => {
    const calls: string[] = [];
    return {
        calls,
        async resolveTxt(name: string) {
            calls.push(name);
            const v = zone[name];
            if (v === "timeout") throw Object.assign(new Error("timeout"), { code: "ETIMEOUT" });
            if (!v) throw Object.assign(new Error("nx"), { code: "ENOTFOUND" });
            return v.map((s) => [s]);
        },
    };
};
const KEY = "v=DKIM1; k=rsa; p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC7abcdefghijklmnopqrstuvwxyz0123456789";

describe("normaliseDomain", () => {
    it("accepts domains and addresses, rejects everything else", () => {
        expect(normaliseDomain("Jane@Example.COM")).toBe("example.com");
        expect(normaliseDomain("mail.example.co.uk.")).toBe("mail.example.co.uk");
        for (const bad of ["", "localhost", "1.2.3.4", "a b.com", "http://x.com", "-x.com"]) expect(() => normaliseDomain(bad)).toThrow(DnsCheckInputError);
    });
    it("takes the sending domain from the from-address first", () => {
        expect(sendingDomainOf({ email_address: "login@one.test", settings_json: JSON.stringify({ fromEmail: "hi@two.test" }) })).toBe("two.test");
        expect(sendingDomainOf({ email_address: "login@one.test", settings_json: "not json" })).toBe("one.test");
    });
});

describe("SPF", () => {
    const l = (...records: string[]) => ({ records, error: null });
    it("fails with no record, with two records and with +all", () => {
        expect(evaluateSpf(l(), "x.test").status).toBe("fail");
        expect(evaluateSpf(l("v=spf1 -all", "v=spf1 ~all"), "x.test").status).toBe("fail");
        expect(evaluateSpf(l("v=spf1 +all"), "x.test").status).toBe("fail");
        expect(evaluateSpf(l(), "x.test").fix).toMatch(/Add a TXT record/);
    });
    it("warns on ?all, a missing all and a DNS error; passes on ~all and -all", () => {
        expect(evaluateSpf(l("v=spf1 include:a.test ?all"), "x.test").status).toBe("warn");
        expect(evaluateSpf(l("v=spf1 include:a.test"), "x.test").status).toBe("warn");
        expect(evaluateSpf({ records: [], error: "ETIMEOUT" }, "x.test").status).toBe("warn");
        expect(evaluateSpf(l("v=spf1 include:a.test ~all"), "x.test")).toMatchObject({ status: "pass", all_qualifier: "~", dns_lookups: 1 });
        expect(evaluateSpf(l("v=spf1 include:a.test -all"), "x.test").status).toBe("pass");
    });
    it("counts the DNS lookup limit", () => {
        const many = `v=spf1 ${Array.from({ length: 11 }, (_, i) => `include:i${i}.test`).join(" ")} ~all`;
        expect(evaluateSpf(l(many), "x.test").status).toBe("fail");
        const nine = `v=spf1 ${Array.from({ length: 9 }, (_, i) => `include:i${i}.test`).join(" ")} ~all`;
        expect(evaluateSpf(l(nine), "x.test").status).toBe("warn");
    });
});

describe("DMARC", () => {
    const l = (...records: string[]) => ({ records, error: null });
    it("fails with no record or no valid policy", () => {
        expect(evaluateDmarc(l(), "x.test").status).toBe("fail");
        expect(evaluateDmarc(l("v=DMARC1; rua=mailto:a@x.test"), "x.test").status).toBe("fail");
        expect(evaluateDmarc(l("v=DMARC1; p=banana"), "x.test").status).toBe("fail");
    });
    it("warns on p=none and on a partial pct, and parses the policy", () => {
        expect(evaluateDmarc(l("v=DMARC1; p=none; rua=mailto:r@x.test"), "x.test")).toMatchObject({ status: "warn", policy: "none", reporting: true });
        expect(evaluateDmarc(l("v=DMARC1; p=quarantine; pct=25"), "x.test")).toMatchObject({ status: "warn", policy: "quarantine", pct: 25 });
    });
    it("passes on quarantine and reject", () => {
        expect(evaluateDmarc(l("v=DMARC1; p=reject; sp=quarantine; rua=mailto:r@x.test"), "x.test")).toMatchObject({ status: "pass", policy: "reject", subdomain_policy: "quarantine" });
        expect(evaluateDmarc(l("v=DMARC1;p=quarantine"), "x.test").status).toBe("pass");
    });
});

describe("checkEmailDns", () => {
    beforeEach(() => clearEmailDnsCache());
    it("passes a fully configured domain and finds a DKIM selector among the common ones", async () => {
        const r = resolverFor({ "x.test": ["v=spf1 include:_spf.p.test -all"], "_dmarc.x.test": ["v=DMARC1; p=reject; rua=mailto:r@x.test"], "google._domainkey.x.test": [KEY] });
        const rep = await checkEmailDns("x.test", { resolver: r });
        expect(rep.overall).toBe("pass");
        expect(rep.dkim.selectors_found.map((s) => s.selector)).toEqual(["google"]);
    });
    it("tries a user selector first and fails when that one is missing", async () => {
        const r = resolverFor({ "x.test": ["v=spf1 -all"], "_dmarc.x.test": ["v=DMARC1; p=reject"] });
        const rep = await checkEmailDns("x.test", { resolver: r, selector: "mysel" });
        expect(r.calls).toContain("mysel._domainkey.x.test");
        expect(rep.dkim.status).toBe("fail");
        expect(rep.overall).toBe("fail");
    });
    it("only warns about DKIM when no selector was named and none was found", async () => {
        const rep = await checkEmailDns("x.test", { resolver: resolverFor({ "x.test": ["v=spf1 -all"], "_dmarc.x.test": ["v=DMARC1; p=reject"] }) });
        expect(rep.dkim.status).toBe("warn");
        expect(rep.overall).toBe("warn");
    });
    it("treats a revoked key (empty p=) as a failure", async () => {
        const rep = await checkEmailDns("x.test", { resolver: resolverFor({ "default._domainkey.x.test": ["v=DKIM1; p="] }) });
        expect(rep.dkim.status).toBe("fail");
    });
    it("a lookup timeout is a warning, not a crash", async () => {
        const rep = await checkEmailDns("x.test", { resolver: resolverFor({ "x.test": "timeout", "_dmarc.x.test": "timeout" }) });
        expect(rep.spf.status).toBe("warn");
        expect(rep.dmarc.status).toBe("warn");
    });
    it("rejects a bad domain or selector before any lookup", async () => {
        const r = resolverFor({});
        await expect(checkEmailDns("not a domain", { resolver: r })).rejects.toThrow(DnsCheckInputError);
        await expect(checkEmailDns("x.test", { resolver: r, selector: "bad selector!" })).rejects.toThrow(DnsCheckInputError);
        expect(r.calls).toEqual([]);
    });
    it("refuses names that only exist on a private network", async () => {
        const r = resolverFor({});
        for (const bad of ["db.internal", "printer.local", "host.lan", "x.corp", "nas.home", "a.localhost", "svc.intranet", "me@box.internal"]) await expect(checkEmailDns(bad, { resolver: r })).rejects.toThrow(DnsCheckInputError);
        expect(r.calls).toEqual([]);
    });
    it("honours a forced refresh once per domain per 10 minutes and says when it did not", async () => {
        const r = resolverFor({ "x.test": ["v=spf1 -all"] });
        let t = 5_000;
        const first = await checkEmailDns("x.test", { resolver: r, refresh: true, now: () => t });
        expect(first.refresh_ignored).toBeUndefined();
        t += 60_000;
        expect((await checkEmailDns("x.test", { resolver: r, refresh: true, now: () => t })).refresh_ignored).toBe(true);
        t += REFRESH_COOLDOWN_MS;
        expect((await checkEmailDns("x.test", { resolver: r, refresh: true, now: () => t })).refresh_ignored).toBeUndefined();
        // another domain has its own cooldown
        expect((await checkEmailDns("y.test", { resolver: r, refresh: true, now: () => t })).refresh_ignored).toBeUndefined();
    });
    it("caches the system-resolver result for hours and refresh bypasses it", async () => {
        const { Resolver } = await import("node:dns/promises");
        const spy = vi.spyOn(Resolver.prototype, "resolveTxt").mockImplementation(async (name: string) => {
            if (name === "c.test") return [["v=spf1 -all"]];
            throw Object.assign(new Error("nx"), { code: "ENOTFOUND" });
        });
        let t = 1_000;
        const first = await checkEmailDns("c.test", { now: () => t });
        const calls = spy.mock.calls.length;
        expect(first.cached).toBe(false);
        t += 3 * 3_600_000;
        expect((await checkEmailDns("c.test", { now: () => t })).cached).toBe(true);
        expect(spy.mock.calls.length).toBe(calls);
        t += 2 * 3_600_000;
        expect((await checkEmailDns("c.test", { now: () => t })).cached).toBe(false);
        expect((await checkEmailDns("c.test", { now: () => t, refresh: true })).cached).toBe(false);
        spy.mockRestore();
    });
});
