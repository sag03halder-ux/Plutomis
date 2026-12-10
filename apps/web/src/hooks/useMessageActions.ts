import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { commsApi } from "@/lib/api/comms-api";

/** Edit, delete, react and mark-read for messages of one conversation. Every success refetches the comms queries. */
export function useMessageActions(conversationId: string | null) {
  const queryClient = useQueryClient();
  const { workspaceId } = useWorkspace();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["comms", workspaceId] });
  const failed = (what: string) => (err: unknown) => toast.error(what, { description: err instanceof Error ? err.message : undefined });
  const need = () => {
    if (!conversationId) throw new Error("No conversation");
    return conversationId;
  };

  const edit = useMutation({
    mutationFn: ({ id, body }: { id: string; body: string }) => commsApi.edit(need(), id, body),
    onSuccess: refresh,
    onError: failed("Could not save the edit"),
  });
  const remove = useMutation({
    mutationFn: (id: string) => commsApi.remove(need(), id),
    onSuccess: refresh,
    onError: failed("Could not delete the message"),
  });
  const react = useMutation({
    mutationFn: ({ id, emoji, on }: { id: string; emoji: string; on: boolean }) => commsApi.react(need(), id, emoji, on),
    onSuccess: refresh,
    onError: failed("Could not react"),
  });
  const markRead = useMutation({
    mutationFn: (uptoSeq?: number) => commsApi.markRead(need(), uptoSeq),
    onSuccess: refresh,
  });
  return { edit, remove, react, markRead };
}
