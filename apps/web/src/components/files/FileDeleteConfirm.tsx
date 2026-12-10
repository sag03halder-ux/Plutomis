"use client";

import { useQuery } from "@tanstack/react-query";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { filesApi, type WorkspaceFile } from "@/lib/api/files-api";
import { usageWarning } from "@/lib/message-attachments";
import { ConfirmDelete } from "./FileDialogs";

/**
 * The confirmation before a file is deleted. It also asks where the file is attached to outgoing messages (templates, campaign steps, queued emails, the pitch
 * deck) and says so. This is only a warning: the delete is never blocked, and when the usage cannot be read the plain confirmation is shown.
 */
export function FileDeleteConfirm({ file, onCancel, onConfirm }: { file: WorkspaceFile | null; onCancel: () => void; onConfirm: (file: WorkspaceFile) => void }) {
  const { workspaceId } = useWorkspace();
  const usage = useQuery({
    queryKey: ["files", "usage", workspaceId, file?.id],
    enabled: !!file && !!workspaceId,
    staleTime: 0,
    retry: 0,
    queryFn: ({ signal }) => filesApi.usage(file!.id, signal),
  });
  return (
    <ConfirmDelete
      open={!!file}
      onOpenChange={(o) => !o && onCancel()}
      warning={usageWarning(usage.data)}
      title="Delete this file?"
      description={`${file?.name ?? "The file"} will be removed from Files and from search. It is kept for 30 days in case you need it back.`}
      onConfirm={() => file && onConfirm(file)}
    />
  );
}
