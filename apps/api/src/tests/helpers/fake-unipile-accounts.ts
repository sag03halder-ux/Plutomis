/**
 * A local HTTP stand-in for the four Unipile account endpoints the extension uses (shapes from unipile-node-sdk 1.9.3), so the REAL client
 * (services/extension/unipile-accounts.ts) runs against it. Records every request, including bodies, so tests can prove what was sent.
 * No real Unipile, no LinkedIn.
 */
import http from "node:http";

export type FakeAccount = { id: string; providerId: string; publicIdentifier: string; name: string; status?: string; premium?: string[] };
type Reply = { status: number; body: any };

export class FakeUnipileAccounts {
    server: http.Server | null = null;
    url = "";
    requests: { method: string; path: string; body: any; headers: http.IncomingHttpHeaders }[] = [];
    accounts = new Map<string, FakeAccount>();
    /** What POST /api/v1/accounts and POST /api/v1/accounts/:id answer next (a queue; empty = success). */
    nextConnect: Reply[] = [];
    nextReconnect: Reply[] = [];
    nextCheckpoint: Reply[] = [];
    /** Which LinkedIn identity a successful connect creates. */
    identityForNextConnect: Omit<FakeAccount, "id"> = { providerId: "ACoAAP-default", publicIdentifier: "default-person", name: "Default Person" };
    private counter = 0;
    /** Replies held back until released (to force an order between concurrent handlers). */
    holds: { method: string; match: RegExp; until: Promise<void> }[] = [];
    /** Holds the reply to the first matching request until the returned function is called (or 5 s pass). */
    hold(method: string, match: RegExp): () => void {
        let release!: () => void;
        const until = new Promise<void>((r) => { release = r; setTimeout(r, 5000); });
        this.holds.push({ method, match, until });
        return () => release();
    }
    /** Unipile account ids are unique everywhere: a per-run tag keeps them unique across runs on the same test database. */
    private readonly tag = Math.random().toString(36).slice(2, 8);
    peekNextId() {
        return `fake-acc-${this.tag}-${this.counter + 1}`;
    }

    async start() {
        this.server = http.createServer((req, res) => {
            let raw = "";
            req.on("data", (c) => (raw += c));
            req.on("end", async () => {
                let body: any = null;
                try {
                    body = raw ? JSON.parse(raw) : null;
                } catch {
                    body = raw;
                }
                const path = (req.url ?? "").split("?")[0]!;
                this.requests.push({ method: req.method ?? "", path, body, headers: req.headers });
                const held = this.holds.findIndex((h) => h.method === req.method && h.match.test(path));
                if (held >= 0) {
                    const h = this.holds.splice(held, 1)[0]!;
                    await h.until;
                }
                const r = this.route(req.method ?? "", path, body);
                res.writeHead(r.status, { "content-type": "application/json" });
                res.end(JSON.stringify(r.body));
            });
        });
        await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", () => resolve()));
        const addr = this.server.address() as any;
        this.url = `http://127.0.0.1:${addr.port}`;
        return this;
    }
    async stop() {
        await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
    }
    reset() {
        this.requests = [];
        this.nextConnect = [];
        this.nextReconnect = [];
        this.nextCheckpoint = [];
    }
    addAccount(a: FakeAccount) {
        this.accounts.set(a.id, a);
    }
    accountJson(a: FakeAccount) {
        return {
            object: "Account", id: a.id, name: a.name, type: "LINKEDIN",
            connection_params: { im: { id: a.providerId, publicIdentifier: a.publicIdentifier, username: a.name, premiumFeatures: a.premium ?? [] } },
            sources: [{ id: `${a.id}_MESSAGING`, status: a.status ?? "OK" }],
        };
    }
    private route(method: string, path: string, body: any): Reply {
        if (method === "GET") {
            const m = /^\/api\/v1\/accounts\/([^/]+)$/.exec(path);
            const a = m ? this.accounts.get(decodeURIComponent(m[1]!)) : null;
            return a ? { status: 200, body: this.accountJson(a) } : { status: 404, body: { status: 404, type: "errors/resource_not_found", title: "Not found" } };
        }
        if (method === "DELETE") {
            const dm = /^\/api\/v1\/accounts\/([^/]+)$/.exec(path);
            const id = dm ? decodeURIComponent(dm[1]!) : "";
            if (!this.accounts.delete(id)) return { status: 404, body: { status: 404, type: "errors/resource_not_found", title: "Not found" } };
            return { status: 200, body: { object: "AccountDeleted" } };
        }
        if (method === "POST" && path === "/api/v1/accounts/checkpoint") {
            const next = this.nextCheckpoint.shift();
            if (next) return next;
            const a = this.accounts.get(body?.account_id);
            if (a) a.status = "OK";
            return { status: 201, body: { object: "AccountCreated", account_id: body?.account_id } };
        }
        if (method === "POST" && path === "/api/v1/accounts") {
            const next = this.nextConnect.shift();
            const id = this.peekNextId();
            this.counter++;
            if (next && next.status >= 400) return next;
            this.addAccount({ id, ...this.identityForNextConnect, status: next?.body?.object === "Checkpoint" ? "CONNECTING" : "OK" });
            if (next) return { status: next.status, body: { ...next.body, account_id: id } };
            return { status: 201, body: { object: "AccountCreated", account_id: id } };
        }
        const m = /^\/api\/v1\/accounts\/([^/]+)$/.exec(path);
        if (method === "POST" && m) {
            const id = decodeURIComponent(m[1]!);
            const next = this.nextReconnect.shift();
            if (next) return next.status < 400 ? { status: next.status, body: { ...next.body, account_id: id } } : next;
            const a = this.accounts.get(id);
            if (!a) return { status: 404, body: { status: 404, type: "errors/resource_not_found", title: "Not found" } };
            a.status = "OK";
            return { status: 201, body: { object: "AccountReconnected", account_id: id } };
        }
        return { status: 404, body: { title: "unknown route" } };
    }
}
