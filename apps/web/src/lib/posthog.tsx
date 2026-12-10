/**
 * PostHog browser SDK init + React provider for sitev2.
 *
 * Reads VITE_PUBLIC_POSTHOG_HOST and VITE_PUBLIC_POSTHOG_KEY (build-time vars).
 * Accepts the alternate naming from the official PostHog React guide
 * (VITE_POSTHOG_HOST, VITE_POSTHOG_PROJECT_TOKEN) for compatibility.
 *
 * SSR-safe: posthog-js requires `window` — guards via typeof check.
 */
import { useEffect } from "react";
import posthog from "posthog-js";
import { PostHogProvider as PostHogProviderRaw } from "posthog-js/react";

const HOST = import.meta.env.VITE_PUBLIC_POSTHOG_HOST || import.meta.env.VITE_POSTHOG_HOST || "";
const KEY =
  import.meta.env.VITE_PUBLIC_POSTHOG_KEY ||
  import.meta.env.VITE_POSTHOG_PROJECT_TOKEN ||
  "";

const ENABLED =
  typeof window !== "undefined" &&
  !!HOST &&
  !!KEY &&
  !KEY.startsWith("phc_placeholder");

/** Blanks the value of every `code` query parameter in a URL-looking string (AppSumo codes, sign-in codes). */
export function redactCodeParam(value: string): string {
  return value.replace(/([?&#]code=)[^&#\s]*/gi, "$1[redacted]");
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function redactCodesInEvent<T extends { properties?: Record<string, any> }>(event: T): T {
  const props = event.properties;
  if (props) {
    for (const key of Object.keys(props)) {
      const v = props[key];
      if (typeof v === "string" && /code=/i.test(v)) props[key] = redactCodeParam(v);
    }
    const set = props.$set_once ?? props.$set;
    if (set && typeof set === "object") for (const key of Object.keys(set)) if (typeof set[key] === "string" && /code=/i.test(set[key])) set[key] = redactCodeParam(set[key]);
  }
  return event;
}

if (ENABLED && !posthog.__loaded) {
  posthog.init(KEY, {
    api_host: HOST,
    capture_pageview: true,
    capture_pageleave: true,
    // 'defaults' enables PostHog's recommended 2026-05-30 SDK defaults — session
    // recording, autocapture, etc. (matches the official React integration guide).
    defaults: "2026-05-30",
    // Only identify on explicit login — saves quota and avoids stale profiles.
    person_profiles: "identified_only",
    // Persist across sessions.
    persistence: "localStorage",
    // A code in an address (/redeem?code=GROW-..., or a sign-in ?code=) must never reach analytics: it is blanked in every URL property.
    before_send: (event) => (event ? redactCodesInEvent(event) : event),
  });
}

/**
 * Re-exports the official PostHogProvider so callers don't need to import from
 * posthog-js/react directly. The provider no-ops when VITE_PUBLIC_POSTHOG_* are unset.
 */
export function PostHogProvider({
  children,
  client = posthog,
}: {
  children: React.ReactNode;
  client?: typeof posthog;
}) {
  return (
    <PostHogProviderRaw client={client as unknown as Parameters<typeof PostHogProviderRaw>[0]["client"]}>
      {children}
    </PostHogProviderRaw>
  );
}

/**
 * Call from auth flows.
 *
 *   onLogin:   posthog.identify(userId, { email, name })
 *   onLogout:  posthog.reset()
 */
export const posthogClient = {
  enabled: ENABLED,
  identify: (userId: string, traits?: Record<string, unknown>) => {
    if (ENABLED) posthog.identify(userId, traits);
  },
  reset: () => {
    if (ENABLED) posthog.reset();
  },
  capture: (event: string, properties?: Record<string, unknown>) => {
    if (ENABLED) posthog.capture(event, properties);
  },
};

/**
 * React hook that calls identify() once a user is available.
 * Use inside an auth context to keep the PostHog user in sync with app state.
 */
export function usePostHogIdentify(user: { id: string; email?: string; name?: string } | null | undefined) {
  useEffect(() => {
    if (!ENABLED) return;
    if (user?.id) {
      posthog.identify(user.id, {
        email: user.email,
        name: user.name,
      });
    } else {
      posthog.reset();
    }
  }, [user?.id, user?.email, user?.name]);
}

export default posthog;