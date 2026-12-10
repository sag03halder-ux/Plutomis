"use client";

/**
 * The page someone opens from a LinkedIn connect link: /connect-linkedin/<token>. No login, no app shell, no cookies. A workspace member made the
 * link; the person who opens it signs in to LinkedIn on Unipile's hosted page and their account is connected into that member's workspace.
 *
 * Unipile sends the person back here with ?step=done (or ?step=failed). The connection itself is finished by a webhook a few seconds later, so on
 * step=done the page asks the server again every 2 seconds, for up to a minute, until the link says connected or refused.
 */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { CheckCircle2, Clock, KeyRound, Link2Off, Linkedin, Loader2, Lock, Unlink, WifiOff, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { BrandLogo } from "@/components/brand/BrandLogo";
import { useBrand } from "@/lib/BrandContext";
import { accountsApi, type PublicConnectInvite } from "@/lib/api/accounts-api";
import { cn } from "@/lib/utils";

type Closed = "expired" | "used" | "revoked";
type View =
  | { kind: "loading" }
  | { kind: "not_found" }
  | { kind: "load_error" }
  | { kind: "closed"; reason: Closed }
  | { kind: "ready" | "finishing" | "connected" | "refused" | "timeout" | "failed"; invite: PublicConnectInvite };

const POLL_MS = 2_000;
const POLL_TIMEOUT_MS = 60_000;

/** What to show for an invite as the server describes it, given where the person came from (`step` from Unipile's return link). */
export function viewForInvite(invite: PublicConnectInvite, step: string | null): View {
  switch (invite.status) {
    case "connected":
      return { kind: "connected", invite };
    case "refused":
      return { kind: "refused", invite };
    case "expired":
      return { kind: "closed", reason: "expired" };
    case "revoked":
      return { kind: "closed", reason: "revoked" };
    default:
      if (step === "done") return { kind: "finishing", invite };
      if (step === "failed") return { kind: "failed", invite };
      return { kind: "ready", invite };
  }
}

const CLOSED_TEXT: Record<Closed, { title: string; body: string }> = {
  expired: { title: "This link has expired", body: "Links work for a limited time. Ask the person who sent it for a new link." },
  used: { title: "This link was already used", body: "Each link works once. Ask the person who sent it for a new link." },
  revoked: { title: "This link was turned off", body: "The person who sent it turned it off. Ask them for a new link." },
};

function formatDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function Frame({ children }: { children: ReactNode }) {
  const { brand } = useBrand();
  const name = brand.app_name && brand.app_name !== "Welcome to" ? brand.app_name : "Plutomis";
  // The token is in the address: keep search engines out and do not send the address on to the sign-in page as a referrer.
  useEffect(() => {
    const robots = Object.assign(document.createElement("meta"), { name: "robots", content: "noindex,nofollow" });
    const referrer = Object.assign(document.createElement("meta"), { name: "referrer", content: "no-referrer" });
    document.head.append(robots, referrer);
    const before = document.title;
    document.title = "Connect your LinkedIn account";
    return () => {
      robots.remove();
      referrer.remove();
      document.title = before;
    };
  }, []);
  return (
    <div className="min-h-svh bg-muted/50 px-4 py-8 text-foreground dark:bg-background sm:py-16" data-testid="public-connect-linkedin">
      <main className="mx-auto w-full max-w-md">
        <div className="mb-6 flex items-center justify-center gap-2.5 text-[15px] font-semibold tracking-tight">
          <BrandLogo brand={brand} name={name} decorative className="size-7 rounded-md" letterClassName="text-xs" />
          <span>{name}</span>
        </div>
        <div className="rounded-xl border bg-card p-6 text-card-foreground shadow-sm sm:p-8">{children}</div>
      </main>
    </div>
  );
}

function Notice({ icon: Icon, tone = "muted", spin = false, title, children }: { icon: typeof Lock; tone?: "muted" | "success" | "danger"; spin?: boolean; title: string; children?: ReactNode }) {
  return (
    <div className="text-center">
      <span
        className={cn(
          "mx-auto flex size-12 items-center justify-center rounded-full",
          tone === "success" ? "bg-success-bg text-success-fg" : tone === "danger" ? "bg-danger-bg text-danger-fg" : "bg-muted text-muted-foreground",
        )}
      >
        <Icon className={cn("size-6", spin && "animate-spin")} aria-hidden />
      </span>
      <h1 className="mt-4 text-lg font-semibold">{title}</h1>
      {children && <div className="mt-2 text-sm text-muted-foreground">{children}</div>}
    </div>
  );
}

export default function PublicConnectLinkedInPage({ pollMs = POLL_MS, pollTimeoutMs = POLL_TIMEOUT_MS }: { pollMs?: number; pollTimeoutMs?: number }) {
  const { token = "" } = useParams();
  const [params] = useSearchParams();
  const step = params.get("step");
  const [view, setView] = useState<View>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

  // Load the link once (and again on "Try again").
  useEffect(() => {
    const ctrl = new AbortController();
    setView({ kind: "loading" });
    accountsApi
      .getPublicConnectInvite(token, ctrl.signal)
      .then(({ data, error }) => {
        if (ctrl.signal.aborted) return;
        if (data) setView(viewForInvite(data, step));
        else if (error?.status === 404 || error?.code === "not_found") setView({ kind: "not_found" });
        else if (error?.status === 410 && (error.code === "expired" || error.code === "used" || error.code === "revoked")) setView({ kind: "closed", reason: error.code });
        else setView({ kind: "load_error" });
      })
      .catch(() => undefined);
    return () => ctrl.abort();
  }, [token, step, attempt]);

  // Back from LinkedIn: ask again until the webhook has finished the connection, or a minute has passed.
  const finishing = view.kind === "finishing";
  useEffect(() => {
    if (!finishing) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = Date.now() + pollTimeoutMs;
    const tick = async () => {
      if (!live) return;
      if (Date.now() >= deadline) {
        setView((v) => (v.kind === "finishing" ? { kind: "timeout", invite: v.invite } : v));
        return;
      }
      const { data } = await accountsApi.getPublicConnectInvite(token).catch(() => ({ data: null }));
      if (!live) return;
      if (data && data.status !== "pending" && data.status !== "opened") {
        setView(viewForInvite(data, "done"));
        return;
      }
      timer = setTimeout(() => void tick(), pollMs);
    };
    timer = setTimeout(() => void tick(), pollMs);
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [finishing, token, pollMs, pollTimeoutMs]);

  // Coming back with the browser's Back button restores this page from cache with the button still busy: free it.
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) setStarting(false);
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  const start = useCallback(async () => {
    setStarting(true);
    setStartError(null);
    const { data, error } = await accountsApi.startPublicConnectInvite(token);
    if (data?.url) {
      // Stay disabled: the browser is leaving for the sign-in page.
      window.location.assign(data.url);
      return;
    }
    setStarting(false);
    if (error?.status === 410 && (error.code === "expired" || error.code === "used" || error.code === "revoked")) setView({ kind: "closed", reason: error.code });
    else if (error?.status === 404 || error?.code === "not_found") setView({ kind: "not_found" });
    else setStartError(error && error.status > 0 && error.message !== "Request failed" ? error.message : "Could not open the LinkedIn sign-in page. Check your connection and try again.");
  }, [token]);

  if (view.kind === "loading") {
    return (
      <Frame>
        <div className="space-y-3" aria-busy="true" aria-label="Loading">
          <Skeleton className="mx-auto h-6 w-3/4" />
          <Skeleton className="mx-auto h-4 w-full" />
          <Skeleton className="mx-auto h-4 w-5/6" />
          <Skeleton className="mt-6 h-10 w-full" />
        </div>
      </Frame>
    );
  }
  if (view.kind === "not_found") {
    return (
      <Frame>
        <Notice icon={Link2Off} title="This link is not valid">
          Ask the person who sent it for a new one.
        </Notice>
      </Frame>
    );
  }
  if (view.kind === "load_error") {
    return (
      <Frame>
        <Notice icon={WifiOff} title="Could not load this page">
          <p>Check your connection and try again.</p>
          <Button type="button" variant="outline" className="mt-4" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </Button>
        </Notice>
      </Frame>
    );
  }
  if (view.kind === "closed") {
    const t = CLOSED_TEXT[view.reason];
    return (
      <Frame>
        <Notice icon={view.reason === "expired" ? Clock : Link2Off} title={t.title}>
          {t.body}
        </Notice>
      </Frame>
    );
  }

  const inv = view.invite;
  if (view.kind === "finishing") {
    return (
      <Frame>
        <div role="status" aria-live="polite">
          <Notice icon={Loader2} spin title="Finishing the connection…">
            This takes a few seconds. Keep this tab open.
          </Notice>
        </div>
      </Frame>
    );
  }
  if (view.kind === "connected") {
    return (
      <Frame>
        <div role="status">
          <Notice icon={CheckCircle2} tone="success" title="Connected">
            {inv.account_name ? <strong className="font-medium text-foreground">{inv.account_name}</strong> : "Your LinkedIn account"} is now connected to{" "}
            <strong className="font-medium text-foreground">{inv.workspace_name}</strong>. You can close this tab.
          </Notice>
        </div>
      </Frame>
    );
  }
  if (view.kind === "refused") {
    return (
      <Frame>
        <Notice icon={XCircle} tone="danger" title="Could not connect this account">
          This LinkedIn account could not be connected here. The person who sent the link can see why.
        </Notice>
      </Frame>
    );
  }
  if (view.kind === "timeout") {
    return (
      <Frame>
        <Notice icon={Clock} title="Still finishing">
          This is taking longer than usual. You can close this tab; the person who sent the link will see when it is connected.
        </Notice>
      </Frame>
    );
  }

  const startButton = (label: string) => (
    <Button type="button" size="lg" className="w-full max-sm:h-12" disabled={starting} onClick={() => void start()}>
      {starting ? <Loader2 className="animate-spin" aria-hidden /> : <Linkedin aria-hidden />}
      {starting ? "Opening LinkedIn sign-in" : label}
    </Button>
  );
  const errorLine = startError && (
    <p role="alert" className="mt-3 text-center text-sm text-danger-fg">
      {startError}
    </p>
  );

  if (view.kind === "failed") {
    return (
      <Frame>
        <Notice icon={XCircle} title="LinkedIn sign-in did not finish">
          Nothing was connected. You can try again.
        </Notice>
        <div className="mt-6">{startButton("Try again")}</div>
        {errorLine}
      </Frame>
    );
  }

  // ready
  const expires = formatDate(inv.expires_at);
  return (
    <Frame>
      <h1 className="text-center text-xl font-semibold tracking-tight">Connect your LinkedIn account</h1>
      <p className="mt-2 text-center text-sm text-muted-foreground">
        <span className="font-medium text-foreground">{inv.invited_by}</span> invited you to connect your LinkedIn account to{" "}
        <span className="font-medium text-foreground">{inv.workspace_name}</span>.
      </p>
      {inv.label && (
        <p className="mt-3 text-center">
          <span className="inline-flex max-w-full items-center rounded-md border bg-muted/40 px-2 py-0.5 text-xs font-medium text-muted-foreground">
            <span className="truncate">For {inv.label}</span>
          </span>
        </p>
      )}
      <ul className="mt-6 space-y-3 text-sm">
        <li className="flex gap-3">
          <Lock className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span>You sign in to LinkedIn on a secure page.</span>
        </li>
        <li className="flex gap-3">
          <KeyRound className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span>Your password is not shared with {inv.invited_by} or anyone in {inv.workspace_name}.</span>
        </li>
        <li className="flex gap-3">
          <Unlink className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span>You can disconnect later by asking {inv.invited_by}.</span>
        </li>
      </ul>
      <div className="mt-6">{startButton("Connect LinkedIn")}</div>
      {errorLine}
      {expires && <p className="mt-4 text-center text-xs text-muted-foreground">This link works once and expires {expires}.</p>}
    </Frame>
  );
}
