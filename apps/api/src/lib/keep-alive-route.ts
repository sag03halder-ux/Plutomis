/**
 * For a route whose work can take minutes (a model that thinks). The web proxy in front of the API gives up on a request that has not started to answer
 * within 100 seconds (a 524, even though the work then finishes on the server). This wraps a route handler:
 *   - it finishes within `afterMs` (20 s): it answers normally, with its own status and body, exactly as before;
 *   - it takes longer: the answer is started at once with status 200 and a space is written every `everyMs` (15 s) to keep the connection alive; the
 *     result follows as the body. A space before JSON is valid JSON, so the browser reads it as usual.
 * Because the status is already sent in the second case, a failure then arrives as a 200 with `success: false` and its error (the app's request helper
 * treats `success: false` as an error whatever the status). The handler may either return its payload or send it with `reply.code(n).send(body)`.
 */
import { logSafeRequestUrl } from "./log-safe-url.js";
type Outcome = { status: number; body: unknown; thrown?: unknown };

export function withKeepAlive(
    handler: (request: any, reply: any) => Promise<unknown>,
    opts: { afterMs?: number; everyMs?: number } = {},
) {
    const afterMs = opts.afterMs ?? 20_000;
    const everyMs = opts.everyMs ?? 15_000;
    return async (request: any, reply: any) => {
        let status = 200;
        let sent = false;
        let settle!: (o: Outcome) => void;
        const done = new Promise<Outcome>((resolve) => { settle = resolve; });
        const shadow: any = {
            code(n: number) { status = n; return shadow; },
            status(n: number) { status = n; return shadow; },
            header() { return shadow; },
            headers() { return shadow; },
            type() { return shadow; },
            send(body?: unknown) {
                if (!sent) { sent = true; settle({ status, body }); }
                return shadow;
            },
            get sent() { return sent; },
        };
        void (async () => {
            try {
                const ret = await handler(request, shadow);
                if (!sent) { sent = true; settle({ status, body: ret === shadow ? undefined : ret }); }
            } catch (err) {
                if (!sent) { sent = true; settle({ status: 500, body: undefined, thrown: err }); }
            }
        })();

        let timer: NodeJS.Timeout | undefined;
        const early = await Promise.race([done, new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), afterMs); })]);
        if (timer) clearTimeout(timer);
        if (early) {
            if (early.thrown) throw early.thrown;
            return reply.code(early.status).send(early.body);
        }

        // slow: take over the response, keep it alive, send the result when it is there
        reply.hijack();
        const { "content-length": _drop, ...kept } = reply.getHeaders();
        reply.raw.writeHead(200, { ...kept, "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" });
        const beat = setInterval(() => { if (!reply.raw.writableEnded && !reply.raw.destroyed) reply.raw.write(" "); }, everyMs);
        reply.raw.on("close", () => clearInterval(beat));
        const out = await done;
        clearInterval(beat);
        let body: any = out.body;
        if (out.thrown) {
            request.log?.error?.({ err: String((out.thrown as any)?.message ?? out.thrown), url: logSafeRequestUrl(request) }, "[keep-alive-route] handler failed after the response had started");
            body = { success: false, error: { code: "internal_error", message: "Something went wrong on our side. Nothing was changed. Try again in a few minutes." } };
        } else if (out.status >= 400 && body && typeof body === "object" && (body as any).success === undefined) {
            body = { success: false, ...(body as object) };
        } else if (out.status >= 400 && (body === undefined || body === null)) {
            body = { success: false, error: { code: "failed", message: `The request failed (${out.status}).` } };
        }
        if (!reply.raw.writableEnded && !reply.raw.destroyed) reply.raw.end(JSON.stringify(body ?? null));
    };
}
