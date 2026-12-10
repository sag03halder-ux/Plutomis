import { useCallback, useEffect, useState } from "react";
import { clearToken, formatCountdown, readToken, secondsLeft } from "@/lib/impersonation";

interface Status {
  mode: "read_only" | "write";
  target: { id: string; email: string | null; name: string | null };
  admin_email: string | null;
  expires_at: string;
  reason: string;
}

const API_BASE = ((import.meta.env.VITE_API_URL as string | undefined) ?? "").replace(/\/$/, "");
const BAR_HEIGHT = 40;

/**
 * A bar across the top of every page while an admin is viewing the app as a customer: who, whether changes are allowed, how long is left, and a
 * button to end it. It cannot be dismissed, because nobody should forget they are looking at a customer's account.
 */
export default function ImpersonationBanner() {
  const [token] = useState(() => readToken());
  const [status, setStatus] = useState<Status | null>(null);
  const [left, setLeft] = useState(0);
  const [ended, setEnded] = useState<string | null>(null);

  // The page pushes down by the bar's height, and so does the app's fixed sidebar (it is pinned to the top of the window and would sit under the bar).
  useEffect(() => {
    if (!token) return;
    document.body.style.paddingTop = `${BAR_HEIGHT}px`;
    const style = document.createElement("style");
    style.setAttribute("data-impersonation", "true");
    style.textContent = `div.fixed.inset-y-0 { top: ${BAR_HEIGHT}px !important; height: calc(100svh - ${BAR_HEIGHT}px) !important; }`;
    document.head.appendChild(style);
    return () => { document.body.style.paddingTop = ""; style.remove(); };
  }, [token]);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    // the page's fetch already carries the token header (lib/impersonation)
    fetch(`${API_BASE}/api/v1/impersonation/status`, { credentials: "include" })
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok || !body?.data) { clearToken(); setEnded(body?.error?.message ?? "This view-as-user session is no longer valid."); return; }
        setStatus(body.data);
        setLeft(secondsLeft(body.data.expires_at));
      })
      .catch(() => { if (!cancelled) setEnded("Could not reach the server."); });
    return () => { cancelled = true; };
  }, [token]);

  useEffect(() => {
    if (!status) return;
    const t = setInterval(() => {
      const s = secondsLeft(status.expires_at);
      setLeft(s);
      if (s <= 0) { clearToken(); setEnded("This view-as-user session has expired."); }
    }, 1000);
    return () => clearInterval(t);
  }, [status]);

  const end = useCallback(async () => {
    try { await fetch(`${API_BASE}/api/v1/impersonation/end`, { method: "POST", credentials: "include" }); } catch { /* the session expires on its own */ }
    clearToken();
    window.close();
    window.location.replace("/");
  }, []);

  if (!token) return null;
  const base = "fixed inset-x-0 top-0 z-[2147483000] flex items-center justify-between gap-4 px-4 text-sm font-medium";
  if (ended) {
    return (
      <div role="alert" className={`${base} bg-red-600 text-white`} style={{ height: BAR_HEIGHT }}>
        <span>{ended}</span>
        <button type="button" onClick={() => window.location.replace("/")} className="rounded bg-white/20 px-3 py-1 hover:bg-white/30">Close</button>
      </div>
    );
  }
  if (!status) return <div className={`${base} bg-amber-500 text-black`} style={{ height: BAR_HEIGHT }}>Opening view-as-user session...</div>;
  const write = status.mode === "write";
  return (
    <div role="status" className={`${base} ${write ? "bg-red-600 text-white" : "bg-amber-500 text-black"}`} style={{ height: BAR_HEIGHT }}>
      <span className="min-w-0 truncate">
        Viewing as <strong>{status.target.name || status.target.email}</strong> {status.target.name && status.target.email ? `(${status.target.email})` : ""}
        {" · "}{write ? "changes allowed" : "view only"}
        {" · "}ends in {formatCountdown(left)}
        <span className="hidden md:inline"> · {status.reason}</span>
      </span>
      <button type="button" onClick={end} className="shrink-0 rounded bg-black/20 px-3 py-1 hover:bg-black/30">End session</button>
    </div>
  );
}
