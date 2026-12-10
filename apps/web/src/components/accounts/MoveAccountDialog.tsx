"use client";

import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { accountsApi, type MoveAccountResponse } from "@/lib/api/accounts-api";
import { useAuth } from "@/contexts/AuthContext";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { blockerItemLines, movedParts, movedSummary, staysParts } from "./move-model";

type Preview = { phase: "idle" } | { phase: "loading" } | { phase: "failed"; message: string } | { phase: "ready"; data: MoveAccountResponse };

/**
 * Move a LinkedIn account, with its campaigns, lists, leads and settings, to another workspace of yours. The explicit Move is the only way an account
 * changes workspace. Choosing a target asks the server for a preview (nothing is written); the Move button is enabled only when the preview has no
 * blockers, and the success message uses the counts of the real answer.
 */
export function MoveAccountDialog({
  account,
  fromWorkspaceId,
  onClose,
  onMoved,
}: {
  account: { id: string; name: string } | null;
  fromWorkspaceId: string | null;
  onClose: () => void;
  onMoved: () => void;
}) {
  const { user } = useAuth();
  const ws = useWorkspace();
  const [target, setTarget] = useState<string>("");
  const [preview, setPreview] = useState<Preview>({ phase: "idle" });
  const [moving, setMoving] = useState(false);
  const [moveError, setMoveError] = useState<string | null>(null);

  // Only workspaces the person owns can receive an account, and never the one it is already in.
  const choices = useMemo(() => (ws.workspaces ?? []).filter((w) => w.owner_user_id === user?.id && w.id !== fromWorkspaceId), [ws.workspaces, user?.id, fromWorkspaceId]);
  const targetName = choices.find((w) => w.id === target)?.name ?? "the other workspace";
  const fromName = (ws.workspaces ?? []).find((w) => w.id === fromWorkspaceId)?.name ?? "this workspace";

  useEffect(() => {
    setTarget("");
    setPreview({ phase: "idle" });
    setMoveError(null);
  }, [account?.id]);

  useEffect(() => {
    if (!account || !target) {
      setPreview({ phase: "idle" });
      return;
    }
    let live = true;
    setPreview({ phase: "loading" });
    setMoveError(null);
    void accountsApi.moveLinkedInAccount({ account_id: account.id, target_workspace_id: target, dry_run: true }).then(({ data, error }) => {
      if (!live) return;
      if (error || !data) setPreview({ phase: "failed", message: error?.message ?? "Could not check what would move." });
      else setPreview({ phase: "ready", data });
    });
    return () => {
      live = false;
    };
  }, [account, target]);

  const blockers = preview.phase === "ready" ? (preview.data.blockers ?? []) : [];
  const canMove = preview.phase === "ready" && preview.data.canMove === true && blockers.length === 0 && !moving;
  const will = preview.phase === "ready" ? preview.data.willMove : undefined;
  const parts = will ? movedParts(will) : [];
  const stays = preview.phase === "ready" ? staysParts(preview.data.staysBehind) : [];
  const copied = preview.phase === "ready" ? (preview.data.copied?.suppressions ?? 0) : 0;

  const confirm = async () => {
    if (!account || !target || !canMove) return;
    setMoving(true);
    setMoveError(null);
    const { data, error } = await accountsApi.moveLinkedInAccount({ account_id: account.id, target_workspace_id: target });
    setMoving(false);
    if (error || !data) {
      setMoveError(error?.message ?? "The move failed and nothing was changed.");
      return;
    }
    toast.success(`${account.name} moved to ${targetName}.`, { description: movedSummary(data.moved) });
    onMoved();
    onClose();
  };

  return (
    <Dialog open={account !== null} onOpenChange={(open) => !open && !moving && onClose()}>
      <DialogContent className="w-[calc(100%-2rem)] max-w-lg rounded-lg">
        <DialogHeader className="text-left">
          <DialogTitle>{account ? `Move ${account.name} to another workspace` : "Move account"}</DialogTitle>
          <DialogDescription>
            The account moves together with its campaigns, lists and leads. It stays yours: moving never changes who the account belongs to. Connecting never moves an account, only this does.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 text-sm">
          {choices.length === 0 ? (
            <p className="text-muted-foreground">You do not own another workspace to move this account to. Create one first.</p>
          ) : (
            <div className="space-y-1.5">
              <label htmlFor="move-target" className="text-sm font-medium">
                Move to
              </label>
              <Select value={target} onValueChange={setTarget} disabled={moving}>
                <SelectTrigger id="move-target" aria-label="Target workspace">
                  <SelectValue placeholder="Choose a workspace" />
                </SelectTrigger>
                <SelectContent>
                  {choices.map((w) => (
                    <SelectItem key={w.id} value={w.id}>
                      {w.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          {preview.phase === "loading" && (
            <p className="flex items-center gap-2 text-muted-foreground" role="status">
              <Loader2 className="size-4 animate-spin" /> Checking what would move...
            </p>
          )}
          {preview.phase === "failed" && (
            <p role="alert" className="rounded-md border border-danger/30 bg-danger-bg px-3 py-2 text-danger-fg">
              {preview.message}
            </p>
          )}

          {preview.phase === "ready" && (
            <div className="space-y-3">
              {blockers.length > 0 ? (
                <div role="alert" className="space-y-2 rounded-md border border-warning/40 bg-warning-bg px-3 py-2 text-warning-fg">
                  <p className="font-medium">This account cannot be moved yet. Nothing has been changed.</p>
                  <ul className="list-disc space-y-2 pl-5">
                    {blockers.map((b) => (
                      <li key={b.code}>
                        <span>{b.message}</span>
                        {blockerItemLines(b).length > 0 && (
                          <ul className="mt-1 list-none space-y-0.5 pl-0 text-xs">
                            {blockerItemLines(b).map((line, i) => (
                              <li key={i}>{line}</li>
                            ))}
                          </ul>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p>
                  <span className="font-medium">This will move: </span>
                  {parts.length > 0 ? `${parts.join(", ")}.` : "only the account. Nothing else is attached to it."}
                </p>
              )}
              {blockers.length === 0 && stays.length > 0 && (
                <p className="text-muted-foreground">
                  Stays in {fromName}, still mentioning these leads: {stays.join(", ")}. {fromName} keeps its own meetings, files and email history.
                </p>
              )}
              {blockers.length === 0 && copied > 0 && (
                <p className="text-muted-foreground">
                  {copied === 1 ? "1 do-not-contact entry is" : `${copied.toLocaleString("en-US")} do-not-contact entries are`} copied to {targetName}, so a stop request still protects the lead there.
                </p>
              )}
            </div>
          )}

          {moveError && (
            <p role="alert" className="rounded-md border border-danger/30 bg-danger-bg px-3 py-2 text-danger-fg">
              {moveError}
            </p>
          )}
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" disabled={moving} onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!canMove} onClick={() => void confirm()}>
            {moving ? "Moving..." : "Move account"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
