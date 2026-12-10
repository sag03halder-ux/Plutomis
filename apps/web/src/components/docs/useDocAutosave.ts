import { useCallback, useEffect, useRef, useState } from "react";
import { docsApi, type DocDetail, type DocNode } from "@/lib/api/docs-api";

export type SaveStatus = "saved" | "dirty" | "saving" | "error" | "conflict";

const DEBOUNCE_MS = 1500;

/**
 * Debounced autosave with optimistic concurrency. Saves are serialised (one request at a time, each with the
 * version the previous one returned). A 409 stops saving and exposes the current doc so the person chooses between
 * keeping their text and loading the latest. Mount it keyed by doc id: it holds one doc's state.
 */
export function useDocAutosave(docId: string, initialVersion: number, enabled: boolean, onSaved?: (version: number) => void) {
  const [status, setStatus] = useState<SaveStatus>("saved");
  const [conflict, setConflict] = useState<DocDetail | null>(null);
  const version = useRef(initialVersion);
  const content = useRef<DocNode | null>(null);
  const title = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const blocked = useRef(false);
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;

  const doSave = useCallback(async (): Promise<boolean> => {
    if (blocked.current) return false;
    const body = content.current;
    const name = title.current;
    if (!body && name === null) return true;
    content.current = null;
    title.current = null;
    setStatus("saving");
    try {
      const res = await docsApi.save(docId, { version: version.current, content_json: body ?? undefined, title: name ?? undefined });
      if (!res.ok) {
        blocked.current = true;
        // keep what the person typed so "keep mine" can send it again
        content.current = body ?? content.current;
        title.current = name ?? title.current;
        setConflict(res.conflict);
        setStatus("conflict");
        return false;
      }
      version.current = res.version;
      onSavedRef.current?.(res.version);
      setStatus(content.current || title.current !== null ? "dirty" : "saved");
      return true;
    } catch {
      // put the unsaved text back unless something newer was typed meanwhile
      content.current = content.current ?? body;
      title.current = title.current ?? name;
      setStatus("error");
      return false;
    }
  }, [docId]);

  const flush = useCallback((): Promise<boolean> => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const next = chain.current.then(doSave);
    chain.current = next.catch(() => undefined);
    return next;
  }, [doSave]);

  const schedule = useCallback(() => {
    if (!enabled || blocked.current) return;
    setStatus("dirty");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), DEBOUNCE_MS);
  }, [enabled, flush]);

  const queueContent = useCallback((json: DocNode) => { content.current = json; schedule(); }, [schedule]);
  const queueTitle = useCallback((value: string) => { title.current = value; schedule(); }, [schedule]);

  /** Send what the person has on the screen on top of the latest version. */
  const keepMine = useCallback(() => {
    if (!conflict) return Promise.resolve(false);
    version.current = conflict.doc.version;
    blocked.current = false;
    setConflict(null);
    return flush();
  }, [conflict, flush]);

  /** The person chose the latest version: forget the unsaved text. */
  const discardMine = useCallback(() => {
    content.current = null;
    title.current = null;
    blocked.current = false;
    setConflict(null);
    setStatus("saved");
  }, []);

  /** After a restore or an accepted suggestion the server holds a new version. */
  const adoptVersion = useCallback((v: number) => { version.current = v; }, []);

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (content.current || title.current !== null) {
        void flush();
        e.preventDefault();
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("beforeunload", warn);
      if (timer.current) clearTimeout(timer.current);
      void flush(); // leaving the page: send what is pending
    };
  }, [flush]);

  return { status, conflict, queueContent, queueTitle, flush, keepMine, discardMine, adoptVersion };
}
