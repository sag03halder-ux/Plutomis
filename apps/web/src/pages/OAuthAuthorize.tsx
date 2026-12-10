"use client";

import * as React from "react";
import { useLocation } from "react-router-dom";
import { PageLoader } from "@/components/PageLoader";
import { API_URL } from "@/lib/auth-api";

/**
 * Plutomis MCP: the "login page" of the OAuth flow (Better Auth mcp plugin, loginPage). docs/mcp-oauth.md.
 *
 * The API redirects here, with the whole authorize query (client_id, redirect_uri, code_challenge, state, ...), when the browser has no
 * session. The route is wrapped in AuthCheck, so a signed-out visitor is sent to /auth and brought back here after signing in (also after
 * Google). Once signed in, this page sends the browser back to the API's authorize endpoint with the same query; the API then redirects to
 * /oauth/consent.
 *
 * gp_oauth=1 marks the second trip: if the API still sees no session (its cookie did not arrive) it would send the browser here again
 * and this would loop, so the second arrival shows a message instead.
 */
export default function OAuthAuthorizePage() {
  const { search } = useLocation();
  const params = React.useMemo(() => new URLSearchParams(search), [search]);
  const looped = params.get("gp_oauth") === "1";
  const valid = !!params.get("client_id") && params.get("response_type") === "code";

  React.useEffect(() => {
    if (looped || !valid) return;
    const next = new URLSearchParams(params);
    next.set("gp_oauth", "1");
    window.location.replace(`${API_URL}/api/auth/mcp/authorize?${next.toString()}`);
  }, [looped, valid, params]);

  if (!valid) return <Message title="This link is not valid" text="Start the connection again from your AI assistant." />;
  if (looped) {
    return (
      <Message
        title="We could not continue"
        text="Your sign-in did not reach our server (a browser setting may block third-party cookies). Allow cookies for this site, then start the connection again from your AI assistant."
      />
    );
  }
  return <PageLoader />;
}

function Message({ title, text }: { title: string; text: string }) {
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-2 p-6 text-center">
      <h1 className="text-xl font-semibold">{title}</h1>
      <p className="text-sm text-muted-foreground">{text}</p>
    </main>
  );
}
