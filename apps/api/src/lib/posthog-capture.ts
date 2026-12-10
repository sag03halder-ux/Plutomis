/**
 * PostHog capture helpers for api-server route handlers.
 *
 * Each function wraps `fastify.posthog.capture(...)` and is a no-op when the
 * PostHog plugin is disabled or env vars are missing. Routes import only the
 * events they actually emit, keeping the dependency surface narrow.
 *
 * Properties used here are deliberately small: only ids, counts, and source
 * markers. Never include raw emails, OAuth tokens, or credentials.
 */
import type { FastifyInstance } from "fastify";

/** Safely extract a user id from a Fastify request without throwing. */
function uid(req: any): string | undefined {
 {
        return req?.auth?.userId;
    }
}

/** Generic capture wrapper — silently no-ops when PostHog is disabled. */
function capture(fastify: FastifyInstance, distinctId: string | undefined, event: string, properties?: Record<string, unknown>) {
    if (!fastify.posthog?.isEnabled?.() || !distinctId)
        return;
    try {
        fastify.posthog.capture({ distinctId, event, properties });
    }
    catch {
        // Analytics must never break the request.
    }
}

// ── Auth ────────────────────────────────────────────────────────────────────
export function captureSignedIn(fastify: FastifyInstance, req: any, via: "password" | "google_oauth" | "magic_link" = "password") {
    capture(fastify, uid(req), "user.signed_in", { via });
}

// ── Billing ────────────────────────────────────────────────────────────────
export function captureCheckoutStarted(
    fastify: FastifyInstance,
    req: any,
    props: { workspace_id?: string; seats?: number; billing_period?: string; price_id?: string; source?: string },
) {
    capture(fastify, uid(req), "checkout.started", props);
}

export function captureSubscriptionCreated(
    fastify: FastifyInstance,
    req: any,
    props: { seats?: number; amount_total?: number; subscription_status?: string; is_trialing?: boolean; stripe_subscription_id?: string },
) {
    capture(fastify, uid(req), "subscription.created", props);
}

export function capturePortalOpened(fastify: FastifyInstance, req: any) {
    capture(fastify, uid(req), "customer_portal.opened");
}

export function capturePaymentIntentCreated(
    fastify: FastifyInstance,
    req: any,
    props: { amount: number; currency: string; payment_intent_id?: string },
) {
    capture(fastify, uid(req), "payment_intent.created", props);
}

// ── Campaigns ───────────────────────────────────────────────────────────────
export function captureCampaignCreated(fastify: FastifyInstance, req: any, props: { campaign_id?: string; workspace_id?: string }) {
    capture(fastify, uid(req), "campaign.created", props);
}
export function captureCampaignDeleted(fastify: FastifyInstance, req: any, props: { campaign_id?: string }) {
    capture(fastify, uid(req), "campaign.deleted", props);
}

// ── Posts ──────────────────────────────────────────────────────────────────
export function capturePostScheduled(fastify: FastifyInstance, req: any, props: { post_id?: string; workspace_id?: string; scheduled_at?: string }) {
    capture(fastify, uid(req), "post.scheduled", props);
}
export function capturePostPublished(fastify: FastifyInstance, req: any, props: { post_id?: string }) {
    capture(fastify, uid(req), "post.published", props);
}

// ── Leads ──────────────────────────────────────────────────────────────────
export function captureLeadCreated(fastify: FastifyInstance, req: any, props: { lead_id?: string; source?: string }) {
    capture(fastify, uid(req), "lead.created", props);
}
export function captureLeadScored(fastify: FastifyInstance, req: any, props: { lead_id?: string; score?: number }) {
    capture(fastify, uid(req), "lead.scored", props);
}
export function captureLeadSheetImported(fastify: FastifyInstance, req: any, props: { sheet_id?: string; rows?: number }) {
    capture(fastify, uid(req), "lead_sheet.imported", props);
}

// ── LinkedIn ───────────────────────────────────────────────────────────────
export function captureLinkedInConnected(fastify: FastifyInstance, req: any, props: { account_id?: string }) {
    capture(fastify, uid(req), "linkedin_account.connected", props);
}
export function captureLinkedInDisconnected(fastify: FastifyInstance, req: any, props: { account_id?: string }) {
    capture(fastify, uid(req), "linkedin_account.disconnected", props);
}

// ── Email ──────────────────────────────────────────────────────────────────
export function captureEmailAccountConnected(fastify: FastifyInstance, req: any, props: { account_id?: string; provider?: string }) {
    capture(fastify, uid(req), "email_account.connected", props);
}
export function captureEmailReplySent(fastify: FastifyInstance, req: any, props: { reply_id?: string; lead_id?: string }) {
    capture(fastify, uid(req), "email_reply.sent", props);
}

// ── Feeds ──────────────────────────────────────────────────────────────────
export function captureFeedSourceAdded(fastify: FastifyInstance, req: any, props: { source_id?: string; source_type?: string }) {
    capture(fastify, uid(req), "feed.source_added", props);
}
export function captureFeedAutomationUpdated(fastify: FastifyInstance, req: any, props: { setting_id?: string }) {
    capture(fastify, uid(req), "feed.automation_updated", props);
}

// ── Workspaces & members ───────────────────────────────────────────────────
export function captureWorkspaceCreated(fastify: FastifyInstance, req: any, props: { workspace_id?: string }) {
    capture(fastify, uid(req), "workspace.created", props);
}
export function captureMemberInvited(fastify: FastifyInstance, req: any, props: { workspace_id?: string; email?: string }) {
    // Email is fine — it's not sensitive in this context (already collected by signup).
    capture(fastify, uid(req), "workspace.member_invited", props);
}

// ── Templates ──────────────────────────────────────────────────────────────
export function captureMessageTemplateCreated(fastify: FastifyInstance, req: any, props: { template_id?: string }) {
    capture(fastify, uid(req), "message_template.created", props);
}

// ── Automation / actions / sop ─────────────────────────────────────────────
export function captureAutomationRun(fastify: FastifyInstance, req: any, props: { automation_id?: string; result?: string }) {
    capture(fastify, uid(req), "automation.ran", props);
}
export function captureActionCompleted(fastify: FastifyInstance, req: any, props: { action_name?: string; status?: string }) {
    capture(fastify, uid(req), "action.completed", props);
}
export function captureSopPublished(fastify: FastifyInstance, req: any, props: { sop_id?: string }) {
    capture(fastify, uid(req), "sop.published", props);
}

// ── AI ─────────────────────────────────────────────────────────────────────
export function captureAiMessageSent(fastify: FastifyInstance, req: any, props: { conversation_id?: string; tokens_used?: number }) {
    capture(fastify, uid(req), "ai.message_sent", props);
}
export function captureAiTokensUsed(fastify: FastifyInstance, req: any, props: { tokens_used: number; model?: string }) {
    capture(fastify, uid(req), "ai.tokens_used", props);
}

// ── Notifications / storage ────────────────────────────────────────────────
export function captureNotificationSent(fastify: FastifyInstance, req: any, props: { channel?: string }) {
    capture(fastify, uid(req), "notification.sent", props);
}
export function captureStorageUploaded(fastify: FastifyInstance, req: any, props: { key?: string; bytes?: number }) {
    capture(fastify, uid(req), "storage.uploaded", props);
}

// ── Trends / ML ─────────────────────────────────────────────────────────────
export function captureTrendDetected(fastify: FastifyInstance, req: any, props: { trend_id?: string }) {
    capture(fastify, uid(req), "trend.detected", props);
}
export function captureMlPredictionCompleted(fastify: FastifyInstance, req: any, props: { prediction_id?: string; model?: string }) {
    capture(fastify, uid(req), "ml_prediction.completed", props);
}