import { z } from "zod";
import { query, queryOne, execute } from "@plutomis/db";
import { randomUUID } from "node:crypto";
import { workspaceIdSchema } from "../../lib/ids.js";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { ContentAutomationError } from "../../services/content-automation.service.js";
import { runAgentTurn } from "../../services/agent/agent.service.js";
import { createAgentClient } from "../../services/agent/openai-client.js";
import { planAgentTurn } from "../../services/agent/turn-plan.js";
import { ProposalError, applyProposal, dismissProposal } from "../../services/agent/proposals.service.js";
import { actionStates } from "../../services/agent/suite/actions.service.js";
import agentSuiteRoutes from "./suite.js";
import { realDb } from "../../services/business-profile/profile.service.js";
import { CopilotError, assertCopilotAvailable, consumeModelCall } from "../../services/copilot/settings.service.js";
import { verifyPageContext } from "../../services/copilot/context.service.js";
import { CHOICE, ChoiceError, resolveAnswers } from "../../services/agent/answers.js";
import { setupFlowEnabled } from "../../services/agent/setup-flow.js";
import { EXHAUSTED_MESSAGE, recordUsage, reserveCredits, type Reservation } from "../../services/ai-credits/meter.js";

const db = realDb;
const DAILY_MESSAGE_LIMIT = Number(process.env.AGENT_DAILY_MESSAGE_LIMIT) || 200;
const HISTORY_MESSAGES = 40;
const PING_MS = 15000;
// a person cannot fire more than this many messages a minute (the workspace has a daily budget on top)
const PER_USER_PER_MINUTE = Number(process.env.AGENT_PER_USER_PER_MINUTE) || 15;
const recent = new Map();
function rateLimited(userId, now = Date.now()) {
    const hits = (recent.get(userId) ?? []).filter((t) => now - t < 60000);
    if (hits.length >= PER_USER_PER_MINUTE) {
        recent.set(userId, hits);
        return true;
    }
    hits.push(now);
    recent.set(userId, hits);
    return false;
}

const CHAT_BODY = z.object({
    workspace_id: workspaceIdSchema,
    conversation_id: z.string().uuid().optional(),
    message: z.string().trim().min(1).max(4000),
    // where the person is and which record is open: structured, verified against the workspace on the server, never page text
    page_context: z.object({ page: z.string().max(40), entity_type: z.string().max(32).nullish(), entity_id: z.string().max(64).nullish() }).strict().optional(),
    // the answer to a question card (ask_choice, XUPY_SETUP_FLOW): option ids that the server checks against the workspace and turns into the message
    choices: z.array(CHOICE).min(1).max(4).optional(),
    question_id: z.string().max(64).optional(),
});
const WS_ONLY = z.object({ workspace_id: workspaceIdSchema });
const WITH_CONVERSATION = z.object({ workspace_id: workspaceIdSchema, conversation_id: z.string().uuid() });
const WITH_PROPOSAL = z.object({ workspace_id: workspaceIdSchema, proposal_id: z.string().uuid() });

/**
 * safeParse + a clean 400. The app's global error handler turns a thrown ZodError
 * into a 500 (it only reads error.statusCode), so invalid input would be logged as
 * an unhandled server error.
 */
function parse(schema, data, reply) {
    const result = schema.safeParse(data);
    if (result.success)
        return result.data;
    const issue = result.error.issues[0];
    reply.code(400).send({ success: false, error: { code: "bad_request", message: `${issue.path.join(".") || "request"}: ${issue.message}` } });
    return null;
}

const parseJson = (v, fallback) => {
    if (!v) return fallback;
    try { return JSON.parse(v); } catch { return fallback; }
};

function friendlyError(err) {
    const status = err?.status ?? err?.response?.status;
    if (status === 429) return "The AI service is busy or out of quota right now. Try again in a moment.";
    if (status === 401 || status === 403) return "The AI service rejected our credentials. Please tell support.";
    return "Something went wrong while I was working on that. Please try again.";
}

function sendError(reply, err) {
    if (err instanceof ProposalError) {
        return reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message } });
    }
    if (err instanceof ContentAutomationError) {
        return reply.code(400).send({ success: false, error: { code: err.code, message: err.message } });
    }
    if (err?.code === "ER_NO_SUCH_TABLE" && /agent_|content_automation_settings/.test(String(err.message))) {
        return reply.code(503).send({
            success: false,
            error: { code: "migration_missing", message: "The agent needs database migrations 31 and 32 (content_automation_settings, agent_*)." },
        });
    }
    throw err;
}

const agentRoutes = async (fastify) => {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);

    // ── Chat (Server-Sent Events) ────────────────────────────────────────────
    fastify.post("/api/v1/agent/chat", async (req, reply) => {
        const body = parse(CHAT_BODY, req.body, reply);
        if (!body) return reply;
        const userId = req.auth.userId;

        const client = createAgentClient();
        if (!client) {
            return reply.code(503).send({ success: false, error: { code: "ai_unavailable", message: "The AI service is not configured." } });
        }

        // Pluto switch and the daily model call budget, checked on the server before any work
        let copilot;
        try {
            copilot = await assertCopilotAvailable(db, body.workspace_id);
        }
        catch (err) {
            if (err instanceof CopilotError) return reply.code(err.status).send({ success: false, error: { code: err.code, message: err.message } });
            throw err;
        }
        if (rateLimited(userId)) {
            return reply.code(429).send({ success: false, error: { code: "rate_limited", message: "You are sending messages very fast. Wait a few seconds and try again." } });
        }
        const verified = await verifyPageContext(db, body.workspace_id, body.page_context);

        // an answer to a question card: every id is checked against the workspace and the message is written here, from the records
        let choiceParts: any[] = [];
        if (body.choices) {
            if (!setupFlowEnabled()) return reply.code(400).send({ success: false, error: { code: "bad_request", message: "choices: not available" } });
            try {
                const resolved = await resolveAnswers(db, { workspaceId: body.workspace_id, userId }, body.choices);
                body.message = resolved.text;
                choiceParts = [{ type: "choice", question_id: body.question_id ?? null, answers: resolved.answers }];
            }
            catch (err) {
                if (err instanceof ChoiceError) return reply.code(400).send({ success: false, error: { code: err.code, message: err.message } });
                throw err;
            }
        }

        let conversationId = body.conversation_id;
        let history = [];
        try {
            const today = await queryOne(`SELECT COUNT(*) AS c FROM agent_messages WHERE workspace_id = ? AND role = 'user' AND created_at >= CURDATE()`, [body.workspace_id]);
            if (Number(today?.c ?? 0) >= DAILY_MESSAGE_LIMIT) {
                return reply.code(429).send({ success: false, error: { code: "daily_limit", message: `Your workspace reached today's limit of ${DAILY_MESSAGE_LIMIT} agent messages. It resets tomorrow.` } });
            }
            if (conversationId) {
                const owned = await queryOne(`SELECT id FROM agent_conversations WHERE id = ? AND workspace_id = ? AND user_id = ? LIMIT 1`, [conversationId, body.workspace_id, userId]);
                if (!owned)
                    return reply.code(404).send({ success: false, error: { code: "not_found", message: "Conversation not found." } });
                const rows = await query(`SELECT openai_json FROM agent_messages WHERE conversation_id = ? ORDER BY seq DESC LIMIT ${HISTORY_MESSAGES}`, [conversationId]);
                history = rows.reverse().map((r) => parseJson(r.openai_json, null)).filter(Boolean);
            }
            else {
                conversationId = randomUUID();
                await execute(`INSERT INTO agent_conversations (id, workspace_id, user_id, title) VALUES (?, ?, ?, ?)`, [conversationId, body.workspace_id, userId, body.message.replace(/\s+/g, " ").slice(0, 60)]);
            }
            await execute(`INSERT INTO agent_messages (id, conversation_id, workspace_id, role, openai_json, parts_json) VALUES (?, ?, ?, 'user', ?, ?)`, [
                randomUUID(), conversationId, body.workspace_id, JSON.stringify({ role: "user", content: body.message }), JSON.stringify([{ type: "text", text: body.message }, ...choiceParts]),
            ]);
        }
        catch (err) {
            return sendError(reply, err);
        }

        // From here on we own the response: Fastify's serializer, onSend hooks (compression)
        // and error handler are bypassed, so nothing below may throw out of this function.
        reply.hijack();
        reply.raw.writeHead(200, {
            ...reply.getHeaders(), // keeps the CORS headers set earlier in the request
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            Connection: "keep-alive",
            "X-Accel-Buffering": "no",
        });
        let open = true;
        const emit = (event, data) => {
            if (open && !reply.raw.writableEnded)
                reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        };
        const abort = new AbortController();
        reply.raw.on("close", () => { open = false; abort.abort(); });
        const ping = setInterval(() => open && !reply.raw.writableEnded && reply.raw.write(": ping\n\n"), PING_MS);

        emit("conversation", { id: conversationId });
        let lastCharge: Reservation | null = null;
        try {
            // model, output budget and the token diet (off unless the workspace or the server switched it on; see services/agent/token-diet.ts)
            const plan = planAgentTurn(body.message, history, !!copilot.settings.efficient_mode);
            // AI credits (off unless switched on): every step of the turn is one charge, at the build rate for a setup and the chat rate for a question
            // (decided by plan.building, so with build routing on the rate follows the model actually used); the steps of one turn show as one line.
            // A step after the first may use the small overdraft so a setup in progress can finish.
            const creditAction = plan.building ? "xupy.build_step" : "xupy.chat_step";
            const creditTurn = randomUUID();
            let creditStep = 0;
            await runAgentTurn({
                client,
                model: plan.model,
                maxOutputTokens: plan.maxOutputTokens,
                diet: plan.diet,
                reasoningEffort: plan.reasoningEffort,
                history,
                userMessage: body.message,
                promptOptions: { name: copilot.settings.name, pageContext: verified.context, record: verified.record },
                beforeModelCall: async () => {
                    if (!(await consumeModelCall(db, body.workspace_id, copilot.settings.daily_call_budget))) return false;
                    const charge = await reserveCredits({
                        workspaceId: body.workspace_id, userId, action: creditAction, idempotencyKey: `xupy:${creditTurn}:${creditStep}`,
                        group: `xupy:${creditTurn}`, entity: { type: "conversation", id: conversationId }, continuing: creditStep > 0,
                    }, { log: req.log });
                    creditStep++;
                    lastCharge = charge;
                    if (!charge.blocked) void recordUsage({ workspaceId: body.workspace_id, action: creditAction }, charge, { provider: "agent", model: plan.model });
                    return charge.blocked ? EXHAUSTED_MESSAGE : true;
                },
                signal: abort.signal,
                emit,
                ctx: { db, pool: fastify.db, workspaceId: body.workspace_id, userId, role: req.workspace?.role, conversationId, queues: fastify.queues, log: req.log },
                persist: ({ role, openai, parts }) =>
                    execute(`INSERT INTO agent_messages (id, conversation_id, workspace_id, role, openai_json, parts_json) VALUES (?, ?, ?, ?, ?, ?)`, [
                        randomUUID(), conversationId, body.workspace_id, role, JSON.stringify(openai), JSON.stringify(parts),
                    ]),
            });
            await execute(`UPDATE agent_conversations SET updated_at = NOW(3) WHERE id = ?`, [conversationId]);
            emit("done", {});
        }
        catch (err) {
            req.log.error({ err: String(err), status: err?.status }, "[agent] turn failed");
            await (lastCharge as Reservation | null)?.refund("The answer was not produced");
            emit("error", { message: friendlyError(err) });
        }
        finally {
            clearInterval(ping);
            if (!reply.raw.writableEnded)
                reply.raw.end();
        }
    });

    // ── Conversations ────────────────────────────────────────────────────────
    fastify.post("/api/v1/agent/conversations/list", async (req, reply) => {
        const body = parse(WS_ONLY, req.body, reply);
        if (!body) return reply;
        try {
            const rows = await query(`SELECT id, title, updated_at FROM agent_conversations WHERE workspace_id = ? AND user_id = ? ORDER BY updated_at DESC LIMIT 30`, [body.workspace_id, req.auth.userId]);
            return reply.send({ success: true, data: rows.map((r) => ({ id: r.id, title: r.title, updated_at: new Date(r.updated_at).toISOString() })) });
        }
        catch (err) { return sendError(reply, err); }
    });

    fastify.post("/api/v1/agent/conversations/get", async (req, reply) => {
        const body = parse(WITH_CONVERSATION, req.body, reply);
        if (!body) return reply;
        try {
            const convo = await queryOne(`SELECT id, title FROM agent_conversations WHERE id = ? AND workspace_id = ? AND user_id = ? LIMIT 1`, [body.conversation_id, body.workspace_id, req.auth.userId]);
            if (!convo)
                return reply.code(404).send({ success: false, error: { code: "not_found", message: "Conversation not found." } });
            const rows = await query(`SELECT role, parts_json FROM agent_messages WHERE conversation_id = ? ORDER BY seq`, [body.conversation_id]);
            const messages = rows.map((r) => ({ role: r.role, parts: parseJson(r.parts_json, []) })).filter((m) => m.parts.length > 0);
            // Proposal cards need their CURRENT state (pending / applied / dismissed / stale), not the state when they were drawn.
            const ids = messages.flatMap((m) => m.parts).filter((p) => p.type === "tool" && p.ui?.type === "proposal").map((p) => p.ui.data.proposal_id);
            const proposals = {};
            if (ids.length > 0) {
                const marks = ids.map(() => "?").join(",");
                for (const p of await query(`SELECT id, status FROM agent_proposals WHERE workspace_id = ? AND id IN (${marks})`, [body.workspace_id, ...ids]))
                    proposals[p.id] = p.status;
            }
            // Action cards (migration 59) also need their CURRENT state: waiting, done, undone, expired.
            const actionIds = messages.flatMap((m) => m.parts).filter((p) => p.type === "tool" && ["action_card", "confirm_card", "memory_proposal"].includes(p.ui?.type)).map((p) => p.ui.data.action_id);
            const actions = await actionStates({ db, workspaceId: body.workspace_id, userId: req.auth.userId }, [...new Set(actionIds)]);
            return reply.send({ success: true, data: { id: convo.id, title: convo.title, messages, proposals, actions } });
        }
        catch (err) { return sendError(reply, err); }
    });

    fastify.post("/api/v1/agent/conversations/delete", async (req, reply) => {
        const body = parse(WITH_CONVERSATION, req.body, reply);
        if (!body) return reply;
        try {
            const owned = await queryOne(`SELECT id FROM agent_conversations WHERE id = ? AND workspace_id = ? AND user_id = ? LIMIT 1`, [body.conversation_id, body.workspace_id, req.auth.userId]);
            if (!owned)
                return reply.code(404).send({ success: false, error: { code: "not_found", message: "Conversation not found." } });
            await execute(`DELETE FROM agent_messages WHERE conversation_id = ?`, [body.conversation_id]);
            await execute(`DELETE FROM agent_conversations WHERE id = ?`, [body.conversation_id]);
            return reply.send({ success: true });
        }
        catch (err) { return sendError(reply, err); }
    });

    // ── Proposals (the only way the agent's suggestions change anything) ─────
    fastify.post("/api/v1/agent/proposals/apply", async (req, reply) => {
        const body = parse(WITH_PROPOSAL, req.body, reply);
        if (!body) return reply;
        try {
            const { report, state } = await applyProposal(db, { proposalId: body.proposal_id, workspaceId: body.workspace_id, userId: req.auth.userId, queues: fastify.queues, log: req.log });
            return reply.send({ success: true, data: { ...state, report } });
        }
        catch (err) { return sendError(reply, err); }
    });

    fastify.post("/api/v1/agent/proposals/dismiss", async (req, reply) => {
        const body = parse(WITH_PROPOSAL, req.body, reply);
        if (!body) return reply;
        try {
            await dismissProposal(db, { proposalId: body.proposal_id, workspaceId: body.workspace_id, userId: req.auth.userId });
            return reply.send({ success: true });
        }
        catch (err) { return sendError(reply, err); }
    });

    // ── Action cards, undo and team memory (migration 59) ────────────────────
    await fastify.register(agentSuiteRoutes);
};

export default agentRoutes;
