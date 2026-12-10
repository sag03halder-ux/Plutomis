"use client";

/**
 * One Server-Sent Events stream for the whole signed-in app (GET /api/v1/realtime/stream).
 *
 * fetch streaming, not EventSource, so the auth cookie and the x-workspace-id header travel like every other
 * request. Each event only marks cached queries stale (lib/realtime.ts keysForEvent); a missed event delays an
 * update until the next focus refetch or the slower fallback poll. Reconnects use exponential backoff with jitter,
 * and a reconnect refetches the comms and notification queries because nothing is replayed.
 */

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { API_URL } from "@/lib/auth-api";
import { getAuthHeader } from "@/lib/api/api-context";
import { parseSse } from "@/lib/api/sse";
import { backoffDelay, keysForEvent } from "@/lib/realtime";
import { useAuth } from "@/contexts/AuthContext";
import { useWorkspace } from "@/contexts/WorkspaceContext";

const RealtimeContext = createContext<{ connected: boolean }>({ connected: false });

/** True while the stream is open. Pages can use it to slow their own polling. */
export const useRealtimeConnected = () => useContext(RealtimeContext).connected;

export function RealtimeProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const { isSignedIn, user } = useAuth();
  const { workspaceId } = useWorkspace();
  const userId = user?.id ?? null;
  const [connected, setConnected] = useState(false);
  const attempt = useRef(0);

  useEffect(() => {
    if (!isSignedIn || !userId || !workspaceId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const abort = new AbortController();

    const invalidateAll = () => {
      void queryClient.invalidateQueries({ queryKey: ["comms", workspaceId] });
      void queryClient.invalidateQueries({ queryKey: ["notifications", userId] });
    };

    const connect = async () => {
      if (stopped) return;
      let opened = false;
      try {
        const res = await fetch(`${API_URL}/api/v1/realtime/stream`, {
          credentials: "include",
          signal: abort.signal,
          headers: { Accept: "text/event-stream", ...getAuthHeader() },
        });
        // 4xx will not fix itself (no access, not deployed yet): stay quiet and rely on polling
        if (!res.ok || !res.body) throw new Error(`stream ${res.status}`);
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const parsed = parseSse(buffer);
          buffer = parsed.rest;
          for (const message of parsed.messages) {
            if (message.event === "ready") {
              if (!opened) {
                opened = true;
                setConnected(true);
                // events during the gap were not replayed
                if (attempt.current > 0) invalidateAll();
                attempt.current = 0;
              }
              continue;
            }
            const data = (message.data && typeof message.data === "object" ? message.data : {}) as Record<string, unknown>;
            for (const queryKey of keysForEvent({ event: message.event, data }, workspaceId, userId)) {
              void queryClient.invalidateQueries({ queryKey: queryKey as unknown[] });
            }
          }
        }
      } catch {
        // aborted on cleanup, or the network dropped: fall through to the retry
      }
      setConnected(false);
      if (stopped) return;
      attempt.current += 1;
      timer = setTimeout(connect, backoffDelay(attempt.current));
    };

    void connect();
    return () => {
      stopped = true;
      abort.abort();
      if (timer) clearTimeout(timer);
      setConnected(false);
    };
  }, [isSignedIn, userId, workspaceId, queryClient]);

  return <RealtimeContext.Provider value={{ connected }}>{children}</RealtimeContext.Provider>;
}
