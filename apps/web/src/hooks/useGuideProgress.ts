import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import {
  parsePersonProgress,
  parseWorkspaceProgress,
  personKey,
  withCheck,
  withHelpful,
  withMarked,
  withRead,
  withTourDone,
  workspaceKey,
  type PersonProgress,
  type WorkspaceProgress,
} from "@/lib/guides/progress";

/**
 * Guide progress, kept in this browser (localStorage, wrapped in try/catch) and shared between every component that uses it, the way
 * pins are. It never blocks: when storage is unavailable the values simply do not survive a reload.
 */
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
/** Values written while storage is blocked or full, so the page keeps working until it reloads. Used only when storage itself fails. */
const memory = new Map<string, string>();

function readRaw(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return memory.get(key) ?? null;
  }
}
function writeRaw(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
    memory.delete(key);
  } catch {
    memory.set(key, value);
  }
  emit();
}

function useStorageEvents(key: string) {
  useEffect(() => {
    const on = (e: StorageEvent) => e.key === key && emit();
    window.addEventListener("storage", on);
    return () => window.removeEventListener("storage", on);
  }, [key]);
}

/** Tours, read guides, ticks and path marks for this person in this workspace. */
export function useWorkspaceGuideProgress() {
  const { user } = useAuth();
  const { workspaceId } = useWorkspace();
  const key = workspaceKey(user?.id, workspaceId);
  const raw = useSyncExternalStore(subscribe, () => readRaw(key), () => null);
  useStorageEvents(key);
  const progress: WorkspaceProgress = parseWorkspaceProgress(raw);
  const update = useCallback((fn: (p: WorkspaceProgress) => WorkspaceProgress) => writeRaw(key, JSON.stringify(fn(parseWorkspaceProgress(readRaw(key))))), [key]);
  return {
    progress,
    markTourDone: useCallback((id: string) => update((p) => withTourDone(p, id)), [update]),
    markRead: useCallback((slug: string) => update((p) => withRead(p, slug)), [update]),
    setMarked: useCallback((step: string, on: boolean) => update((p) => withMarked(p, step, on)), [update]),
    setChecked: useCallback((slug: string, item: string, on: boolean) => update((p) => withCheck(p, slug, item, on)), [update]),
  };
}

/** The welcome dialog and "was this helpful", for this person across workspaces. */
export function usePersonGuideProgress() {
  const { user } = useAuth();
  const key = personKey(user?.id);
  const raw = useSyncExternalStore(subscribe, () => readRaw(key), () => null);
  useStorageEvents(key);
  const progress: PersonProgress = parsePersonProgress(raw);
  const update = useCallback((fn: (p: PersonProgress) => PersonProgress) => writeRaw(key, JSON.stringify(fn(parsePersonProgress(readRaw(key))))), [key]);
  return {
    progress,
    markWelcomeSeen: useCallback(() => update((p) => ({ ...p, welcomeSeen: true })), [update]),
    resetWelcome: useCallback(() => update((p) => ({ ...p, welcomeSeen: false })), [update]),
    setHelpful: useCallback((slug: string, vote: "yes" | "no" | null) => update((p) => withHelpful(p, slug, vote)), [update]),
  };
}
