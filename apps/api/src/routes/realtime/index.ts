/**
 * GET /api/v1/realtime/stream: one Server-Sent Events stream per browser tab, for the signed-in user and the
 * workspace in x-workspace-id (or ?workspace_id=, since the client uses fetch streaming and can send the header,
 * but a plain EventSource could not).
 *
 * Events are signals only ("message.created {conversation_id}"); the client refetches. The stream never carries
 * message text. Like routes/agent it owns the response (hijack) so Fastify's serializer and the compression hook
 * cannot buffer it. Heartbeat comment every 25 s; everything is released when the socket closes.
 */
import { subscribe } from "../../services/realtime.service.js";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";

export const HEARTBEAT_MS = 25_000;

/** Writes the stream; exported so the handler shape can be tested without the guards. */
export function openRealtimeStream(req: any, reply: any, opts: { heartbeatMs?: number } = {}) {
    const workspaceId = req.workspace.id as string;
    const userId = req.auth.userId as string;
    reply.hijack();
    reply.raw.writeHead(200, {
        ...reply.getHeaders(), // keeps the CORS headers set earlier in the request
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
    });
    let open = true;
    const write = (chunk: string) => {
        if (open && !reply.raw.writableEnded) reply.raw.write(chunk);
    };
    const finish = () => {
        if (!open) return;
        open = false;
        clearInterval(heartbeat);
        unsubscribe();
        if (!reply.raw.writableEnded) reply.raw.end();
    };
    const heartbeat = setInterval(() => write(": ping\n\n"), opts.heartbeatMs ?? HEARTBEAT_MS);
    const unsubscribe = subscribe(
        workspaceId,
        userId,
        (type, data) => write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`),
        finish,
    );
    reply.raw.on("close", finish);
    write(`retry: 3000\nevent: ready\ndata: {}\n\n`);
}

const realtimeRoutes = async (fastify: any) => {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);

    fastify.get("/api/v1/realtime/stream", async (req: any, reply: any) => {
        openRealtimeStream(req, reply);
    });
};

export default realtimeRoutes;
