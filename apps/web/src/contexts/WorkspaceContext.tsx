"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  ReactNode,
} from "react";
import { useAuth } from "@/contexts/AuthContext";
import { fetchMe } from "@/lib/me-cache";
import { setActiveWorkspaceId } from "@/lib/api/api-context";

export interface Workspace {
  id: string;
  name: string;
  owner_user_id: string;
  is_default: boolean | null;
  created_at: string | null;
  updated_at: string | null;
}

interface WorkspaceContextType {
  workspace: Workspace | null;
  workspaceId: string | null;
  workspaces: Workspace[];
  isLoading: boolean;
  setWorkspace: (workspace: Workspace) => void;
  refreshWorkspaces: () => Promise<void>;
  createWorkspace: (name: string) => Promise<Workspace | null>;
}

const WorkspaceContext = createContext<WorkspaceContextType | undefined>(undefined);

const STORAGE_KEY = "current_workspace_id";
const API_URL = (() => {
  const raw = (import.meta as any).env?.VITE_API_URL;
  return raw === "" ? "" : (raw || "");
})();

async function apiRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
    ...options,
  });
  const body = await res.json();
  if (!res.ok || body.success === false) {
    throw new Error(body.error?.message || body.message || "Request failed");
  }
  return body.data ?? body;
}

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const { isSignedIn, isLoading: authLoading } = useAuth();
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [workspace, setWorkspaceState] = useState<Workspace | null>(null);
  const [workspaceId, setWorkspaceIdState] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const applyWorkspace = useCallback((next: Workspace | null) => {
    setWorkspaceState(next);
    const id = next?.id ?? null;
    setWorkspaceIdState(id);
    // Mirror the workspace id into the global API context so every fetch
    // wrapper auto-injects `x-workspace-id` and the api-server's
    // verifyWorkspaceAccess guard never 400s on workspace resolution.
    setActiveWorkspaceId(id);
    if (typeof window !== "undefined" && id) {
      localStorage.setItem(STORAGE_KEY, id);
      localStorage.setItem("current_workspace", JSON.stringify(next));
    }
  }, []);

  const refreshWorkspaces = useCallback(async () => {
    setIsLoading(true);
    try {
      // Make sure /me runs first — it auto-creates the default workspace on first signup
      try {
        await fetchMe();
      } catch {
        // ignore — /me requires auth, will fail if not signed in
      }

      const data = await apiRequest<Workspace[]>("/api/v1/workspaces");
      const list = Array.isArray(data) ? data : (data as any)?.data || [];
      setWorkspaces(list);

      const savedId = localStorage.getItem(STORAGE_KEY);
      const saved = list.find((w: Workspace) => w.id === savedId);
      if (saved) {
        applyWorkspace(saved);
      } else {
        const def = list.find((w: Workspace) => w.is_default) || list[0] || null;
        applyWorkspace(def);
      }
    } catch (err) {
      console.error("[WorkspaceContext] Failed to load workspaces:", err);
      setWorkspaces([]);
      setWorkspaceState(null);
      setWorkspaceIdState(null);
    } finally {
      setIsLoading(false);
    }
  }, [applyWorkspace]);

  // Only fetch when user is signed in
  // Once per sign-in: the auth state flips loading -> ready -> loading -> ready while it reads /me, and each flip used to
  // load the workspaces again (two /workspaces calls on every page load).
  const loadedRef = useRef(false);
  useEffect(() => {
    if (authLoading) return;
    if (isSignedIn) {
      if (loadedRef.current) return;
      loadedRef.current = true;
      refreshWorkspaces();
    } else {
      loadedRef.current = false;
      setWorkspaces([]);
      setWorkspaceState(null);
      setWorkspaceIdState(null);
      setIsLoading(false);
    }
  }, [isSignedIn, authLoading, refreshWorkspaces]);

  const createWorkspace = useCallback(
    async (name: string): Promise<Workspace | null> => {
      try {
        const res = await apiRequest<{ workspace: Workspace }>(
          "/api/v1/workspaces",
          {
            method: "POST",
            body: JSON.stringify({ name }),
          },
        );
        // apiRequest already unwraps `{ data }`, so the response IS the workspace row; reading
        // `.workspace` / `.data` made every successful create look like a failure (people clicked
        // again and made duplicates).
        const created = (res.workspace ?? res) as Workspace;
        if (created?.id) {
          setWorkspaces((prev) => [created, ...prev]);
          applyWorkspace(created);
          return created;
        }
      } catch (err) {
        console.error("[WorkspaceContext] Failed to create workspace:", err);
      }
      return null;
    },
    [applyWorkspace],
  );

  const setWorkspace = useCallback(
    (next: Workspace) => {
      applyWorkspace(next);
    },
    [applyWorkspace],
  );

  // Memoize the context value so consumers don't re-render every time
  // WorkspaceProvider renders. The setters are stable (useCallback) so
  // the only thing that actually changes is the primitive values, and
  // those changes are what should drive re-renders.
  const value = useMemo<WorkspaceContextType>(
    () => ({
      workspace,
      workspaceId,
      workspaces,
      isLoading,
      setWorkspace,
      refreshWorkspaces,
      createWorkspace,
    }),
    [
      workspace,
      workspaceId,
      workspaces,
      isLoading,
      setWorkspace,
      refreshWorkspaces,
      createWorkspace,
    ],
  );

  return (
    <WorkspaceContext.Provider value={value}>
      {children}
    </WorkspaceContext.Provider>
  );
}

export function useWorkspace() {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) {
    throw new Error("useWorkspace must be used within a WorkspaceProvider");
  }
  return ctx;
}