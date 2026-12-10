"use client";

import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import { Bot, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ConfirmDialog, EmptyState, SectionCard } from "@/components/ds";
import { connectedAssistantsApi, type ConnectedAssistant } from "@/lib/api/connected-assistants-api";
import { MCP_ACCESS_LABEL, mcpAccessOf } from "@/lib/mcp-access";

const QUERY_KEY = ["connected-assistants"] as const;

const ago = (iso: string | null) => (iso ? formatDistanceToNow(new Date(iso), { addSuffix: true }) : null);

/**
 * Settings > Account: the AI assistants (Claude, ChatGPT, ...) connected to this account through the Plutomis MCP, with a Revoke button each.
 * The client name is free text from an anonymous registrant, so it is rendered as plain text and always next to the host the assistant calls
 * back to (the part a person can trust). Revoking deletes the assistant's tokens and approval: it has to ask for access again.
 */
export function ConnectedAssistantsCard() {
  const queryClient = useQueryClient();
  const list = useQuery({ queryKey: QUERY_KEY, queryFn: ({ signal }) => connectedAssistantsApi.list(signal), retry: false });
  const [target, setTarget] = React.useState<ConnectedAssistant | null>(null);
  const [confirmAll, setConfirmAll] = React.useState(false);

  const onDone = (message: string) => {
    toast.success(message);
    void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
  };
  const revoke = useMutation({
    mutationFn: (clientId: string) => connectedAssistantsApi.revoke(clientId),
    // 404 = already gone (revoked in another tab): the refetch shows the truth
    onSettled: () => void queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
    onSuccess: () => toast.success("Assistant disconnected"),
    onError: (e: unknown) => toast.error(e instanceof Error ? e.message : "Could not disconnect the assistant."),
  });
  const revokeAll = useMutation({
    mutationFn: () => connectedAssistantsApi.revokeAll(),
    onSuccess: () => onDone("All assistants disconnected"),
    onError: (e: unknown) => toast.error(e instanceof Error ? e.message : "Could not disconnect the assistants."),
  });

  const items = list.data ?? [];
  return (
    <SectionCard
      title="Connected AI assistants"
      description="Assistants such as Claude or ChatGPT that you allowed to use your Plutomis account. Disconnecting one stops it at once; it has to ask you again to get back in."
      actions={items.length > 1 ? <Button variant="outline" size="sm" onClick={() => setConfirmAll(true)}>Disconnect all</Button> : undefined}
    >
      <div data-testid="connected-assistants">
        {list.isPending ? (
          <Skeleton className="h-16 w-full" />
        ) : list.isError ? (
          <EmptyState variant="error" title="Connected assistants could not be loaded" description={(list.error as Error).message} action={{ label: "Try again", onClick: () => void list.refetch() }} />
        ) : items.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="connected-assistants-empty">No AI assistant is connected to your account.</p>
        ) : (
          <ul className="divide-y rounded-lg border" data-testid="connected-assistants-list">
            {items.map((a) => (
              <li key={a.clientId} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
                <Bot aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1 basis-56">
                  <p className="text-sm font-medium break-words">
                    {a.clientName}
                    {a.redirectHost && <span className="ml-2 font-mono text-xs font-normal text-muted-foreground">{a.redirectHost}</span>}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {a.firstConnectedAt ? `Connected ${ago(a.firstConnectedAt)}` : "Connected"}
                    {a.lastTokenIssuedAt ? `, last access renewed ${ago(a.lastTokenIssuedAt)}` : ""}
                    {a.refreshTokenActive ? ", stays connected" : ", needs to reconnect"}
                    {a.clientDisabled ? ", blocked" : ""}
                  </p>
                  <p className="text-xs text-muted-foreground" data-testid="connected-assistant-access">{MCP_ACCESS_LABEL[mcpAccessOf(a.scopes)]}</p>
                </div>
                <Button variant="outline" size="sm" onClick={() => setTarget(a)}><Trash2 /> Revoke</Button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <ConfirmDialog
        open={!!target}
        onOpenChange={(o) => !o && setTarget(null)}
        title={`Disconnect "${target?.clientName ?? ""}"${target?.redirectHost ? ` (${target.redirectHost})` : ""}?`}
        description="It loses access to your Plutomis account right away and has to ask for your approval again to reconnect."
        confirmLabel="Disconnect"
        destructive
        onConfirm={async () => { if (target) await revoke.mutateAsync(target.clientId); }}
      />
      <ConfirmDialog
        open={confirmAll}
        onOpenChange={setConfirmAll}
        title="Disconnect all assistants?"
        description="Every connected AI assistant loses access right away and has to ask for your approval again."
        confirmLabel="Disconnect all"
        destructive
        onConfirm={async () => { await revokeAll.mutateAsync(); }}
      />
    </SectionCard>
  );
}
