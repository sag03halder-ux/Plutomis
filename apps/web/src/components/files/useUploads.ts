import { useCallback, useRef, useState } from "react";
import { LIMITS } from "@plutomis/shared-constants";
import { uploadFile, type WorkspaceFile } from "@/lib/api/files-api";

export interface UploadItem {
  id: number;
  name: string;
  progress: number;
  status: "uploading" | "done" | "error";
  error?: string;
}

const MAX_BYTES = LIMITS["files.max_upload_mb"].max * 1024 * 1024;
const CONCURRENCY = 3;

/**
 * Upload queue with per-file progress. Files are checked in the browser first (size from the shared limit registry,
 * extension from the server's allow-list once loaded) so a refusal is instant; the server checks again.
 */
export function useUploads(opts: {
  folderId: string | null;
  allowedExtensions: string[] | undefined;
  onUploaded: (file: WorkspaceFile) => void;
}) {
  const [items, setItems] = useState<UploadItem[]>([]);
  const nextId = useRef(1);
  const queue = useRef<{ id: number; file: File; folderId: string | null }[]>([]);
  const running = useRef(0);
  const optsRef = useRef(opts);
  optsRef.current = opts;

  const patch = (id: number, change: Partial<UploadItem>) => setItems((cur) => cur.map((i) => (i.id === id ? { ...i, ...change } : i)));

  const pump = useCallback(() => {
    while (running.current < CONCURRENCY && queue.current.length > 0) {
      const job = queue.current.shift()!;
      running.current++;
      uploadFile(job.file, { folderId: job.folderId, onProgress: (p) => patch(job.id, { progress: p }) })
        .then((stored) => {
          patch(job.id, { status: "done", progress: 1 });
          optsRef.current.onUploaded(stored);
        })
        .catch((err: Error) => patch(job.id, { status: "error", error: err.message }))
        .finally(() => {
          running.current--;
          pump();
        });
    }
  }, []);

  const add = useCallback(
    (files: File[]) => {
      const allowed = optsRef.current.allowedExtensions;
      const added: UploadItem[] = [];
      for (const file of files) {
        const id = nextId.current++;
        const ext = /\.([A-Za-z0-9]+)$/.exec(file.name)?.[1]?.toLowerCase() ?? "";
        let error: string | undefined;
        if (file.size === 0) error = "The file is empty";
        else if (file.size > MAX_BYTES) error = `Larger than ${LIMITS["files.max_upload_mb"].max} MB`;
        else if (allowed && !allowed.includes(ext)) error = "This file type is not allowed";
        added.push({ id, name: file.name, progress: 0, status: error ? "error" : "uploading", error });
        if (!error) queue.current.push({ id, file, folderId: optsRef.current.folderId });
      }
      setItems((cur) => [...cur.filter((i) => i.status === "uploading"), ...added]);
      pump();
    },
    [pump],
  );

  const dismiss = useCallback(() => setItems((cur) => cur.filter((i) => i.status === "uploading")), []);
  return { items, add, dismiss };
}
