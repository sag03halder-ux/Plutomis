/**
 * PostHog server-side analytics (posthog-node).
 *
 * Decorates `fastify.posthog` with a singleton PostHog client. All methods are
 * no-ops when PostHog isn't configured, so call sites don't need guards.
 *
 * Env (set in /root/v2/.env.v2):
 *   POSTHOG_HOST            — https://us.i.posthog.com (or eu.i.posthog.com)
 *   POSTHOG_PROJECT_API_KEY — phc_…  project API key
 *   POSTHOG_ENABLED         — "true"/"false"  (default false in dev)
 *
 * Usage:
 *   fastify.posthog.capture({ distinctId: userId, event: 'subscription_created' })
 *   fastify.posthog.identify({ distinctId: userId, properties: { email, plan } })
 */
import fp from "fastify-plugin";
import { PostHog } from "posthog-node";

declare module "fastify" {
  interface FastifyInstance {
    posthog: {
      capture: (input: {
        distinctId: string;
        event: string;
        properties?: Record<string, unknown>;
        timestamp?: Date;
      }) => void;
      identify: (input: {
        distinctId: string;
        properties?: Record<string, unknown>;
      }) => void;
      isEnabled: () => boolean;
      shutdown: () => Promise<void>;
    };
  }
}

export default fp(async (fastify) => {
  const enabled = (process.env.POSTHOG_ENABLED ?? "false").toLowerCase() === "true";
  const host = process.env.POSTHOG_HOST || "https://us.i.posthog.com";
  const apiKey = process.env.POSTHOG_PROJECT_API_KEY || "";

  const noopClient = {
    capture: () => {},
    identify: () => {},
    isEnabled: () => false,
    shutdown: async () => {},
  };

  if (!enabled || !apiKey || apiKey.startsWith("phc_placeholder")) {
    fastify.log.warn(
      { enabled, hasKey: !!apiKey },
      "📊 PostHog server SDK disabled (POSTHOG_ENABLED=false or placeholder key)",
    );
    fastify.decorate("posthog", noopClient);
    return;
  }

  const client = new PostHog(apiKey, {
    host,
    disableGeoip: false,
    flushInterval: 5000,
    featureFlagsPollingInterval: 0,
  });

  fastify.log.info({ host }, "📊 PostHog server SDK initialized");

  fastify.decorate("posthog", {
    capture: (input) => {
      try {
        client.capture({
          distinctId: input.distinctId,
          event: input.event,
          properties: input.properties,
          timestamp: input.timestamp,
        });
      } catch (err) {
        fastify.log.error({ err }, "PostHog capture failed");
      }
    },
    identify: (input) => {
      try {
        client.identify({
          distinctId: input.distinctId,
          properties: input.properties,
        });
      } catch (err) {
        fastify.log.error({ err }, "PostHog identify failed");
      }
    },
    isEnabled: () => true,
    shutdown: async () => {
      await client.shutdown();
    },
  });

  fastify.addHook("onClose", async () => {
    try {
      await client.shutdown();
    } catch {
      // Ignored
    }
  });
});