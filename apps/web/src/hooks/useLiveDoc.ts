import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type * as Y from "yjs";
import { API_URL } from "@/lib/auth-api";
import { docsApi } from "@/lib/api/docs-api";
import type { LiveProvider, LiveTicket } from "@/lib/docs/live-provider";
import type { LiveSession } from "@/lib/docs/live-session";
import { presenceUsers, type PresenceUser } from "@/lib/docs/presence";

/** `VITE_DOCS_LIVE=0` switches live editing off in the build (the editor then always autosaves). */
export const liveAllowedByBuild = () => String(import.meta.env.VITE_DOCS_LIVE ?? "1") !== "0";

export function wsUrl(path: string, ticket: string, base: string = API_URL || (typeof window !== "undefined" ? window.location.origin : "http://localhost")) {
  const u = new URL(path, base);
  u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
  u.searchParams.set("ticket", ticket);
  return u.toString();
}

/** Set once any doc has said the server supports live editing: later docs start downloading the live chunks while the doc loads. */
let liveSeen = false;
export const noteLiveSupported = () => { liveSeen = true; };

/** Starts the downloads of everything a live doc needs, in parallel (the browser caches them for the real imports). */
export function prefetchLive() {
  void import("@/lib/docs/live-session");
  void import("@/components/docs/live-extensions");
}
export const shouldPrefetchLive = () => liveSeen && liveAllowedByBuild();

export interface LiveDocState {
  /** null while the live chunk (yjs, the provider) is still being downloaded */
  provider: LiveProvider | null;
  ydoc: Y.Doc | null;
  status: LiveProvider["status"];
  failure: LiveProvider["failure"];
  mode: LiveProvider["mode"];
  hasSynced: boolean;
  unsavedWork: boolean;
  users: PresenceUser[];
  user: LiveProvider["user"];
  /** bytes of document changes exchanged since the doc opened (for the size shown in the header) */
  bytesSinceOpen: number;
}

/**
 * One live connection for one doc. The provider and yjs come from their own chunk (lib/docs/live-session.ts), downloaded only when a
 * doc goes live: the autosave editor never loads them. The Y.Doc keeps everything typed while the connection comes and goes.
 * `active` false means "use the autosave editor": nothing is downloaded and nothing connects.
 */
export function useLiveDoc(docId: string, active: boolean): LiveDocState {
  const [session, setSession] = useState<LiveSession | null>(null);
  const sessionRef = useRef<LiveSession | null>(null);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    const start = (s: LiveSession) => {
      sessionRef.current = s;
      setSession(s);
      s.provider.connect();
    };
    prefetchLive(); // the editor extensions download while the session and the socket are being set up, not after
    if (sessionRef.current) start(sessionRef.current);
    else {
      void import("@/lib/docs/live-session").then((m) => {
        if (cancelled) return;
        start(m.createLiveSession({
          docId,
          getTicket: async (): Promise<LiveTicket> => (await docsApi.liveTicket(docId)) as LiveTicket,
          buildUrl: (t) => wsUrl(t.path ?? "/api/v1/docs/live", t.ticket ?? ""),
        }));
      });
    }
    return () => {
      cancelled = true;
      sessionRef.current?.provider.disconnect();
    };
  }, [docId, active]);

  useEffect(() => () => { sessionRef.current?.provider.destroy(); sessionRef.current = null; }, []);

  // leaving the page while text may not have reached the server asks first
  useEffect(() => {
    if (!active) return;
    const warn = (e: BeforeUnloadEvent) => {
      if (sessionRef.current?.provider.unsavedWork) e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [active]);

  // a version number that changes whenever the provider emits, so React re-renders; the snapshot itself is derived below
  const version = useRef(0);
  const provider = session?.provider ?? null;
  useSyncExternalStore(
    (cb) => (provider ? provider.subscribe(() => { version.current++; cb(); }) : () => {}),
    () => version.current,
  );

  return {
    provider,
    ydoc: session?.ydoc ?? null,
    status: provider?.status ?? "connecting",
    failure: provider?.failure ?? null,
    mode: provider?.mode ?? "edit",
    hasSynced: provider?.hasSynced ?? false,
    unsavedWork: provider?.unsavedWork ?? false,
    users: provider ? presenceUsers(provider.awareness, provider.user?.id ?? null, provider.ydoc.clientID, provider.identity) : [],
    user: provider?.user ?? null,
    bytesSinceOpen: provider?.bytesSinceOpen ?? 0,
  };
}
