/**
 * Shared PostHog client for AI Observability. The wrapped LLM clients in
 * src/services/ai/*.ts and src/lib/profile-analysis-llm.ts pass this to
 * @posthog/ai so $ai_generation events land in one place.
 *
 * Reuses the same POSTHOG_HOST / POSTHOG_PROJECT_API_KEY env vars as
 * src/plugins/posthog.ts (set in /root/v2/.env.v2).
 */
import { PostHog } from "posthog-node";

// Plutomis Community: PostHog is optional. With no POSTHOG_PROJECT_API_KEY the client is created disabled and sends nothing.
const posthogKey = (process.env.POSTHOG_PROJECT_API_KEY ?? "").trim();
export const posthogAI = new PostHog(posthogKey || "disabled", {
    host: process.env.POSTHOG_HOST || "https://us.i.posthog.com",
    disabled: !posthogKey,
});
