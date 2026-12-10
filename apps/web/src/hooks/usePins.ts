import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { addPin, isPinned, parsePins, pinsKey, removePin, type Pin } from "@/lib/pins";

const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

function readRaw(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** The user's pinned pages for the current workspace. Writes are shared between every component that uses the hook. */
export function usePins() {
  const { workspaceId } = useWorkspace();
  const key = pinsKey(workspaceId);
  // The raw string is the snapshot, so React compares a primitive and never loops.
  const raw = useSyncExternalStore(subscribe, () => readRaw(key), () => null);
  const pins = parsePins(raw);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => e.key === key && emit();
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [key]);

  const write = useCallback(
    (next: Pin[]) => {
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        /* private window: the pin lasts until reload only if storage works; nothing else to do */
      }
      emit();
    },
    [key],
  );

  return {
    pins,
    isPinned: (url: string) => isPinned(pins, url),
    pin: (p: Pin) => write(addPin(pins, p)),
    unpin: (url: string) => write(removePin(pins, url)),
  };
}
