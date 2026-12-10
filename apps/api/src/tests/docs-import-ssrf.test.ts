/**
 * The import-by-link fetch: every refusal is proven without a network (injected resolver and transport), including redirects to
 * private hosts, a host name that resolves to a private address (also next to a public one: DNS rebinding style), and the size,
 * time and content-type limits. One test also checks that the connection goes to the address that was checked.
 */
import { Readable } from "node:stream";
import zlib from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import {
    FETCH_MAX_BYTES, checkUrlSyntax, fetchPublicPage, isBlockedIp, storableUrl,
    type Resolver, type Transport, type TransportResponse,
} from "../services/docs-brain/import/fetch-url.js";

const PUBLIC = "93.184.216.34";
const resolver = (map: Record<string, string[]>): Resolver => async (host) => {
    const ips = map[host];
    if (!ips) throw new Error("ENOTFOUND");
    return ips.map((address) => ({ address, family: (address.includes(":") ? 6 : 4) as 4 | 6 }));
};
const body = (...chunks: (string | Buffer)[]) => Readable.from(chunks.map((c) => Buffer.from(c)));
const reply = (status: number, headers: Record<string, string>, ...chunks: (string | Buffer)[]): TransportResponse => ({ status, headers, body: body(...chunks) });
const html = "<html><body><article><p>" + "hello ".repeat(80) + "</p></article></body></html>";

describe("isBlockedIp", () => {
    const blocked = [
        "127.0.0.1", "127.9.9.9", "0.0.0.0", "10.0.0.1", "10.255.255.255", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "169.254.0.1", "100.64.0.1", "100.127.255.255",
        "224.0.0.1", "255.255.255.255", "240.0.0.1", "192.0.2.1", "198.51.100.5", "203.0.113.9", "198.18.0.1",
        "::1", "::", "fe80::1", "fc00::1", "fd00:ec2::254", "fec0::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:10.1.2.3", "::ffff:169.254.169.254", "64:ff9b::7f00:1", "2002:a00:1::", "2001:db8::1", "2001:0:4136:e378:8000:63bf:3fff:fdd2",
        "not an ip", "",
    ];
    const open = ["93.184.216.34", "8.8.8.8", "1.1.1.1", "172.15.0.1", "172.32.0.1", "100.63.0.1", "2606:4700:4700::1111", "2a00:1450:4001:81b::200e", "::ffff:8.8.8.8"];
    it.each(blocked)("blocks %s", (ip) => expect(isBlockedIp(ip)).toBe(true));
    it.each(open)("allows %s", (ip) => expect(isBlockedIp(ip)).toBe(false));
});

describe("checkUrlSyntax", () => {
    it.each([
        ["http://example.com/a", "url_not_https"],
        ["ftp://example.com/a", "url_not_https"],
        ["file:///etc/passwd", "url_not_https"],
        ["javascript:alert(1)", "url_not_https"],
        ["https://user:pw@example.com/", "invalid_url"],
        ["https://example.com:8443/", "invalid_url"],
        ["https://localhost/", "url_blocked"],
        ["https://app.localhost/", "url_blocked"],
        ["https://printer.local/", "url_blocked"],
        ["https://db.internal/", "url_blocked"],
        ["https://intranet/", "url_blocked"],
        ["https://127.0.0.1/", "url_blocked"],
        ["https://10.0.0.5/", "url_blocked"],
        ["https://169.254.169.254/latest/meta-data/", "url_blocked"],
        ["https://[::1]/", "url_blocked"],
        ["https://[fd00:ec2::254]/", "url_blocked"],
        ["https://2130706433/", "url_blocked"],
        ["https://0x7f.1/", "url_blocked"],
        ["https://017700000001/", "url_blocked"],
        ["not a url", "invalid_url"],
        ["", "invalid_url"],
    ])("refuses %s", (url, code) => {
        expect(() => checkUrlSyntax(url)).toThrowError(expect.objectContaining({ code }));
    });
    it("accepts a normal https address and strips a trailing dot", () => {
        expect(checkUrlSyntax("https://Example.com./Policy?x=1").host).toBe("example.com");
    });
});

describe("fetchPublicPage", () => {
    it("fetches a page and connects to the address it checked", async () => {
        const transport = vi.fn<Transport>(async () => reply(200, { "content-type": "text/html; charset=utf-8" }, html));
        const page = await fetchPublicPage("https://acme.test/policy", { resolver: resolver({ "acme.test": [PUBLIC] }), transport });
        expect(page.contentType).toBe("text/html");
        expect(page.bytes.toString()).toContain("hello");
        expect(transport).toHaveBeenCalledTimes(1);
        expect(transport.mock.calls[0]![0]).toMatchObject({ address: PUBLIC, family: 4 });
    });

    it("refuses IP literals and local names before resolving or connecting", async () => {
        const transport = vi.fn<Transport>();
        const res = vi.fn<Resolver>();
        for (const u of ["https://localhost/x", "https://10.0.0.1/", "https://169.254.169.254/latest/meta-data/", "http://example.com/"]) {
            await expect(fetchPublicPage(u, { resolver: res, transport })).rejects.toMatchObject({ status: 400 });
        }
        expect(transport).not.toHaveBeenCalled();
        expect(res).not.toHaveBeenCalled();
    });

    it("refuses a host name that resolves to a private address (a normal looking name pointing at the metadata service)", async () => {
        const transport = vi.fn<Transport>();
        for (const ip of ["10.1.2.3", "127.0.0.1", "169.254.169.254", "192.168.0.10", "::1", "fd00:ec2::254"]) {
            await expect(fetchPublicPage("https://evil.example/doc", { resolver: resolver({ "evil.example": [ip] }), transport })).rejects.toMatchObject({ code: "url_blocked" });
        }
        expect(transport).not.toHaveBeenCalled();
    });

    it("DNS rebinding style: one private answer among public ones refuses the host, in any order", async () => {
        const transport = vi.fn<Transport>();
        for (const ips of [[PUBLIC, "169.254.169.254"], ["10.0.0.7", PUBLIC], [PUBLIC, "::1"]]) {
            await expect(fetchPublicPage("https://rebind.example/", { resolver: resolver({ "rebind.example": ips }), transport })).rejects.toMatchObject({ code: "url_blocked" });
        }
        expect(transport).not.toHaveBeenCalled();
    });

    it("the connection uses the address that was checked even if the name would resolve differently next time", async () => {
        let calls = 0;
        const flip: Resolver = async () => (++calls === 1 ? [{ address: PUBLIC, family: 4 }] : [{ address: "127.0.0.1", family: 4 }]);
        const transport = vi.fn<Transport>(async () => reply(200, { "content-type": "text/plain" }, "plain text"));
        await fetchPublicPage("https://flip.example/a", { resolver: flip, transport });
        expect(calls).toBe(1); // resolved once, never again for the connection
        expect(transport.mock.calls[0]![0].address).toBe(PUBLIC);
    });

    it("re-checks every redirect: to a private IP, to a name that resolves private, to http, and to a metadata address", async () => {
        const map = { "acme.test": [PUBLIC], "inner.example": ["10.0.0.9"] };
        for (const location of ["https://127.0.0.1/admin", "https://inner.example/secret", "http://acme.test/plain", "https://169.254.169.254/latest/meta-data/", "https://localhost/"]) {
            const transport = vi.fn<Transport>(async () => reply(302, { location }));
            await expect(fetchPublicPage("https://acme.test/start", { resolver: resolver(map), transport })).rejects.toMatchObject({ status: 400 });
            expect(transport).toHaveBeenCalledTimes(1); // the first hop only: the private hop was never requested
        }
    });

    it("follows up to 3 redirects and refuses a fourth", async () => {
        const map = { "acme.test": [PUBLIC] };
        let n = 0;
        const hops = vi.fn<Transport>(async () => (++n <= 3 ? reply(301, { location: `/hop${n}` }) : reply(200, { "content-type": "text/plain" }, "done")));
        const ok = await fetchPublicPage("https://acme.test/start", { resolver: resolver(map), transport: hops });
        expect(ok).toMatchObject({ redirects: 3, finalUrl: "https://acme.test/hop3" });
        const forever = vi.fn<Transport>(async () => reply(301, { location: "/again" }));
        await expect(fetchPublicPage("https://acme.test/start", { resolver: resolver(map), transport: forever })).rejects.toMatchObject({ code: "too_many_redirects" });
        expect(forever).toHaveBeenCalledTimes(4);
    });

    it("refuses a body over 5 MB, announced or not, and a decompressed body over the cap", async () => {
        const map = { "acme.test": [PUBLIC] };
        const announced: Transport = async () => reply(200, { "content-type": "text/html", "content-length": String(FETCH_MAX_BYTES + 1) }, "x");
        await expect(fetchPublicPage("https://acme.test/", { resolver: resolver(map), transport: announced })).rejects.toMatchObject({ code: "fetch_too_large" });
        const streamed: Transport = async () => ({ status: 200, headers: { "content-type": "text/plain" }, body: Readable.from((function* () { for (let i = 0; i < 6; i++) yield Buffer.alloc(1024 * 1024, 97); })()) });
        await expect(fetchPublicPage("https://acme.test/", { resolver: resolver(map), transport: streamed })).rejects.toMatchObject({ code: "fetch_too_large" });
        const bomb = zlib.gzipSync(Buffer.alloc(8 * 1024 * 1024, 97));
        expect(bomb.length).toBeLessThan(FETCH_MAX_BYTES);
        const gz: Transport = async () => reply(200, { "content-type": "text/plain", "content-encoding": "gzip" }, bomb);
        await expect(fetchPublicPage("https://acme.test/", { resolver: resolver(map), transport: gz })).rejects.toMatchObject({ code: "fetch_too_large" });
    });

    it("reads a gzip page and accepts only html, plain text and pdf", async () => {
        const map = { "acme.test": [PUBLIC] };
        const gz: Transport = async () => reply(200, { "content-type": "text/html", "content-encoding": "gzip" }, zlib.gzipSync(Buffer.from(html)));
        expect((await fetchPublicPage("https://acme.test/", { resolver: resolver(map), transport: gz })).bytes.toString()).toContain("hello");
        for (const ct of ["application/json", "image/png", "application/octet-stream", "text/css", "application/javascript", "image/svg+xml", ""]) {
            const t: Transport = async () => reply(200, { "content-type": ct }, "{}");
            await expect(fetchPublicPage("https://acme.test/", { resolver: resolver(map), transport: t })).rejects.toMatchObject({ code: "unsupported_content_type" });
        }
        for (const ct of ["text/html", "text/plain; charset=iso-8859-1", "application/pdf"]) {
            const t: Transport = async () => reply(200, { "content-type": ct }, "x");
            await expect(fetchPublicPage("https://acme.test/", { resolver: resolver(map), transport: t })).resolves.toBeTruthy();
        }
    });

    it("times out the whole fetch (a server that never answers, and a body that never ends)", async () => {
        const map = { "acme.test": [PUBLIC] };
        const never: Transport = ({ signal }) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
        await expect(fetchPublicPage("https://acme.test/", { resolver: resolver(map), transport: never, timeoutMs: 40 })).rejects.toMatchObject({ code: "fetch_timeout" });
        const slow: Transport = async () => ({ status: 200, headers: { "content-type": "text/plain" }, body: (async function* () { yield Buffer.from("a"); await new Promise((r) => setTimeout(r, 200)); yield Buffer.from("b"); })() });
        await expect(fetchPublicPage("https://acme.test/", { resolver: resolver(map), transport: slow, timeoutMs: 40 })).rejects.toMatchObject({ code: "fetch_timeout" });
    });

    it("answers a missing host, an error status and a login wall in plain words", async () => {
        const map = { "acme.test": [PUBLIC] };
        await expect(fetchPublicPage("https://nowhere.test/", { resolver: resolver(map), transport: vi.fn() })).rejects.toMatchObject({ code: "fetch_failed" });
        for (const [status, text] of [[404, /not found/], [403, /login/], [500, /could not be loaded/]] as const) {
            const t: Transport = async () => reply(status, {}, "no");
            await expect(fetchPublicPage("https://acme.test/", { resolver: resolver(map), transport: t })).rejects.toThrow(text);
        }
    });

    it("stores only scheme, host and path of a link (a query string can carry a token)", () => {
        expect(storableUrl("https://acme.test/policy?token=secret#frag")).toBe("https://acme.test/policy");
    });
});
