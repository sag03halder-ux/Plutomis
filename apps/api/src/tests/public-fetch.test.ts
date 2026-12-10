import dns from "node:dns";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fetchPublicHtml, fetchPublicText, isPublicAddress, type FetchPolicy } from "../lib/public-fetch.js";

describe("isPublicAddress", () => {
    it("refuses everything that is not on the public internet", () => {
        for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255",
            "192.0.2.5", "198.18.0.1", "198.51.100.7", "203.0.113.9", "::1", "::", "fe80::1", "fd00::1", "ff02::1", "2001:db8::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "not-an-ip", ""]) {
            expect(isPublicAddress(ip), ip).toBe(false);
        }
    });
    it("allows public addresses", () => {
        for (const ip of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "100.63.0.1", "93.184.216.34", "2606:4700:4700::1111", "::ffff:8.8.8.8", "::ffff:808:808"]) expect(isPublicAddress(ip), ip).toBe(true);
    });
    it("refuses IPv4-mapped IPv6 in every spelling (the URL parser turns [::ffff:127.0.0.1] into ::ffff:7f00:1)", () => {
        for (const ip of ["::ffff:7f00:1", "[::ffff:7f00:1]", "0:0:0:0:0:ffff:7f00:1", "::FFFF:7F00:0001", "::ffff:ac11:1" /* docker gateway 172.17.0.1 */,
            "::ffff:a9fe:a9fe" /* 169.254.169.254 */, "::ffff:a00:1", "::ffff:6440:1" /* 100.64.0.1 */, "::ffff:0:7f00:1" /* translated */, "::7f00:1" /* compatible */]) {
            expect(isPublicAddress(ip), ip).toBe(false);
        }
        expect(new URL("http://[::ffff:127.0.0.1]/").hostname).toBe("[::ffff:7f00:1]");   // the form that used to slip through
    });
    it("refuses the other private and reserved ranges", () => {
        for (const ip of ["0.1.2.3", "100.64.0.1", "100.127.255.254", "172.17.0.1", "172.20.5.5", "169.254.1.1", "192.88.99.1", "240.1.1.1",
            "fc00::1", "fd12:3456::1", "fe80::1", "fe80::1%eth0", "febf::1", "fec0::1", "64:ff9b::7f00:1", "64:ff9b::808:808", "2002:7f00:1::1", "2001::1",
            "2001:0:4136:e378::1", "3fff::1", "100::1", "::", "::1"]) {
            expect(isPublicAddress(ip), ip).toBe(false);
        }
    });
});

describe("fetchPublicHtml", () => {
    let server: http.Server;
    let base = "";
    const loose: FetchPolicy = { guard: () => true, defaultPortsOnly: false };
    beforeAll(async () => {
        server = http.createServer((req, res) => {
            if (req.url === "/page") { res.setHeader("content-type", "text/html"); res.end("<html>hello</html>"); }
            else if (req.url === "/redirect") { res.statusCode = 302; res.setHeader("location", "/page"); res.end(); }
            else if (req.url === "/loop") { res.statusCode = 302; res.setHeader("location", "/loop"); res.end(); }
            else if (req.url === "/big") { res.setHeader("content-type", "text/html"); res.end("x".repeat(50_000)); }
            else if (req.url === "/json") { res.setHeader("content-type", "application/json"); res.end("{}"); }
            else if (req.url === "/slow") { res.setHeader("content-type", "text/html"); res.write("<html>"); /* never ends */ }
            else { res.statusCode = 404; res.setHeader("content-type", "text/html"); res.end("nope"); }
        });
        await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
        base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterAll(() => { server.closeAllConnections?.(); server.close(); });

    it("reads a page, follows a redirect, and cuts a big page at the limit", async () => {
        expect((await fetchPublicHtml(`${base}/page`, {}, loose))?.html).toBe("<html>hello</html>");
        expect((await fetchPublicHtml(`${base}/redirect`, {}, loose))?.finalUrl).toBe(`${base}/page`);
        expect((await fetchPublicHtml(`${base}/big`, { maxBytes: 1000 }, loose))?.html.length).toBe(1000);
    });
    it("gives nothing for errors, non-HTML, redirect loops and slow servers", async () => {
        expect(await fetchPublicHtml(`${base}/missing`, {}, loose)).toBeNull();
        expect(await fetchPublicHtml(`${base}/json`, {}, loose)).toBeNull();
        expect(await fetchPublicHtml(`${base}/loop`, {}, loose)).toBeNull();
        expect(await fetchPublicHtml(`${base}/slow`, { timeoutMs: 300 }, loose)).toBeNull();
    });
    it("with the real rules, never connects to the local server, whatever form the address takes", async () => {
        expect(await fetchPublicHtml(`${base}/page`)).toBeNull();                       // a port, and a loopback address
        expect(await fetchPublicHtml("http://127.0.0.1/page")).toBeNull();
        expect(await fetchPublicHtml("http://[::1]/page")).toBeNull();
        expect(await fetchPublicHtml("http://localhost/page")).toBeNull();               // a name that resolves to loopback
        expect(await fetchPublicHtml("http://169.254.169.254/latest/meta-data")).toBeNull();
        expect(await fetchPublicHtml("file:///etc/passwd")).toBeNull();
        expect(await fetchPublicHtml("http://user:pw@example.com/")).toBeNull();
    });
    it("checks the address a name resolves to when connecting, not only the name", async () => {
        // a real server is listening here; only the address check stands between the name and it
        const realRules: FetchPolicy = { guard: isPublicAddress, defaultPortsOnly: false };
        const port = new URL(base).port;
        expect(await fetchPublicHtml(`http://localhost:${port}/page`, {}, realRules)).toBeNull();
        expect(await fetchPublicHtml(`http://127.0.0.1:${port}/page`, {}, realRules)).toBeNull();
        expect((await fetchPublicHtml(`http://localhost:${port}/page`, {}, loose))?.html).toBe("<html>hello</html>");   // the same URL is reachable when the check is off
    });
    it("never connects to a mapped IPv6 spelling of a local address", async () => {
        const port = new URL(base).port;
        const realRules: FetchPolicy = { guard: isPublicAddress, defaultPortsOnly: false };
        expect(await fetchPublicHtml("http://[::ffff:7f00:1]/page")).toBeNull();
        expect(await fetchPublicHtml("http://[::ffff:127.0.0.1]/page")).toBeNull();
        expect(await fetchPublicHtml(`http://[::ffff:127.0.0.1]:${port}/page`, {}, realRules)).toBeNull();
        expect(await fetchPublicHtml(`http://[::ffff:7f00:1]:${port}/page`, {}, realRules)).toBeNull();
    });
    it("checks every address a name resolves to: one private answer among public ones refuses the host", async () => {
        const spy = vi.spyOn(dns, "lookup").mockImplementation(((_h: string, _o: any, cb: any) =>
            cb(null, [{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.5", family: 4 }])) as any);
        try {
            expect(await fetchPublicText("http://feeds.example.test/rss")).toBeNull();
            expect(spy).toHaveBeenCalled();
            spy.mockImplementation(((_h: string, _o: any, cb: any) => cb(null, [{ address: "::ffff:7f00:1", family: 6 }])) as any);
            expect(await fetchPublicText("https://rebind.example.test/")).toBeNull();
        } finally {
            spy.mockRestore();
        }
    });
    it("refuses non-http schemes and only returns the content types asked for", async () => {
        for (const u of ["javascript:alert(1)", "ftp://example.com/a", "gopher://127.0.0.1/", "data:text/html,hi", ""]) expect(await fetchPublicText(u), u).toBeNull();
        const loose: FetchPolicy = { guard: () => true, defaultPortsOnly: false };
        expect(await fetchPublicText(`${base}/json`, {}, loose)).toBeNull();                                  // HTML/XML by default
        expect((await fetchPublicText(`${base}/json`, { contentTypes: /json/ }, loose))?.body).toBe("{}");
    });
    it("a mapped IPv6 redirect target is refused like any private one", async () => {
        const hits: string[] = [];
        const internal = http.createServer((req, res) => { hits.push(req.url ?? ""); res.end("secret"); });
        await new Promise<void>((r) => internal.listen(0, "127.0.0.1", r));
        const bounce = http.createServer((_req, res) => { res.statusCode = 301; res.setHeader("location", `http://[::ffff:7f00:1]:${(internal.address() as AddressInfo).port}/metrics`); res.end(); });
        await new Promise<void>((r) => bounce.listen(0, "127.0.0.1", r));
        // the test server itself is allowed by name of its address; everything else gets the real check
        const policy: FetchPolicy = { guard: (ip) => ip === "127.0.0.1" || isPublicAddress(ip), defaultPortsOnly: false };
        expect(await fetchPublicText(`http://127.0.0.1:${(bounce.address() as AddressInfo).port}/feed`, {}, policy)).toBeNull();
        expect(hits).toEqual([]);
        bounce.close(); internal.close();
    });
    it("checks every redirect step: a public-looking start cannot bounce to a private address", async () => {
        const hits: string[] = [];
        const internal = http.createServer((req, res) => { hits.push(req.url ?? ""); res.end("secret"); });
        await new Promise<void>((r) => internal.listen(0, "127.0.0.1", r));
        const bounce = http.createServer((_req, res) => { res.statusCode = 302; res.setHeader("location", `http://127.0.0.1:${(internal.address() as AddressInfo).port}/admin`); res.end(); });
        await new Promise<void>((r) => bounce.listen(0, "127.0.0.1", r));
        // the first address is allowed, every later one is not: the redirect target is checked on its own
        let calls = 0;
        const policy: FetchPolicy = { guard: () => calls++ === 0, defaultPortsOnly: false };
        const start = `http://127.0.0.1:${(bounce.address() as AddressInfo).port}/`;
        expect(await fetchPublicHtml(start, {}, policy)).toBeNull();
        expect(calls).toBe(2);
        expect(hits).toEqual([]);
        bounce.close(); internal.close();
    });
});
