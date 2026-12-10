"use client";

import * as React from "react";
import { useSearchParams } from "react-router-dom";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { PageLoader } from "@/components/PageLoader";
import { API_URL } from "@/lib/auth-api";
import { mcpAccessOf, mcpPermissionLines, type McpAccess } from "@/lib/mcp-access";

/**
 * Plutomis MCP: the consent page of the OAuth flow (Better Auth mcp plugin, oidcConfig.consentPage). docs/mcp-oauth.md.
 *
 * Opened by the API as /oauth/consent?consent_code=...&client_id=...&scope=... for a signed-in user (AuthCheck sends anyone else to /auth first).
 * It asks the API who is asking (GET /api/mcp-oauth/consent-info, which only answers for the user the code was issued to), then posts the
 * answer to POST /api/auth/oauth2/consent { accept, consent_code }. The reply is { redirectURI }: the assistant's own callback with
 * ?code=...&state=... (Allow) or ?error=access_denied (Deny), and the browser goes there.
 *
 * The client name is free text typed by whoever registered the client, so it is shown as plain text next to the host the code will be
 * sent to, which is the part the person can trust.
 */
interface ConsentInfo {
  clientName: string;
  redirectHost: string | null;
  scopes: string[];
  /** Plain-language lines and the access level, written by the API (an older API sends only `scopes`). */
  permissions?: string[];
  access?: McpAccess;
}

/** The sentence under the title: what the assistant could do, and that it cannot make changes when the request is read only. */
function accessSentence(name: string, access: McpAccess): string {
  if (access === "write") return `${name} will be able to read your Plutomis data and, when you confirm in the chat, make changes and send replies, emails and posts for you.`;
  if (access === "read") return `${name} will be able to read your Plutomis data. It cannot make changes.`;
  return `${name} will not be able to read or change your Plutomis data with this connection.`;
}

async function postConsent(accept: boolean, consentCode: string): Promise<string> {
  const res = await fetch(`${API_URL}/api/auth/oauth2/consent`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ accept, consent_code: consentCode }),
  });
  const data = await res.json().catch(() => null);
  const target = data?.redirectURI;
  if (!res.ok || typeof target !== "string" || !/^https?:\/\//i.test(target)) {
    throw new Error(data?.error_description || data?.message || "This request is no longer valid. Start again from your AI assistant.");
  }
  return target;
}

export default function OAuthConsentPage() {
  const [searchParams] = useSearchParams();
  const consentCode = searchParams.get("consent_code") ?? "";
  const [info, setInfo] = React.useState<ConsentInfo | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (!consentCode) {
      setError("This link is not valid. Start again from your AI assistant.");
      return;
    }
    let cancelled = false;
    fetch(`${API_URL}/api/mcp-oauth/consent-info?consent_code=${encodeURIComponent(consentCode)}`, { credentials: "include" })
      .then(async (res) => {
        const body = await res.json().catch(() => null);
        if (cancelled) return;
        if (res.ok && body?.data) setInfo(body.data as ConsentInfo);
        else setError("This request is no longer valid. Start again from your AI assistant.");
      })
      .catch(() => !cancelled && setError("Could not load this request. Try again."));
    return () => { cancelled = true; };
  }, [consentCode]);

  const answer = async (accept: boolean) => {
    setBusy(true);
    setError(null);
    try {
      window.location.assign(await postConsent(accept, consentCode));
    } catch (err: any) {
      setError(err?.message || "Something went wrong. Try again.");
      setBusy(false);
    }
  };

  if (!info && !error) return <PageLoader />;
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center p-6">
      <Card>
        <CardHeader>
          <CardTitle>{info ? `Connect ${info.clientName} to Plutomis?` : "Connect to Plutomis"}</CardTitle>
          {info && (
            <CardDescription>
              {accessSentence(info.clientName, info.access ?? mcpAccessOf(info.scopes))}
              {info.redirectHost ? ` After you answer, you are sent to ${info.redirectHost}.` : ""}
            </CardDescription>
          )}
        </CardHeader>
        <CardContent className="space-y-3">
          {info && (
            <ul className="list-disc space-y-1 pl-5 text-sm">
              {(info.permissions ?? mcpPermissionLines(info.scopes)).map((line) => <li key={line}>{line}</li>)}
            </ul>
          )}
          {info && <p className="text-xs text-muted-foreground">Only continue if you started this from an assistant you use. You can disconnect it later.</p>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </CardContent>
        {info && (
          <CardFooter className="gap-2">
            <Button onClick={() => answer(true)} disabled={busy}>Allow</Button>
            <Button variant="outline" onClick={() => answer(false)} disabled={busy}>Deny</Button>
          </CardFooter>
        )}
      </Card>
    </main>
  );
}
