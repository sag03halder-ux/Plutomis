import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PauseCircle } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { botApi, botQueryKey } from "@/lib/api/bot-api";

/**
 * "Pause AI replies" for one campaign (owner and admin), plus a clear banner when the whole workspace is paused.
 * Pausing cancels the replies that are waiting to go out; resuming does not bring them back (they would be stale).
 * The workspace switch has no natural home in Settings (that page is per user and organization), so it lives here as a banner action.
 */
export default function BotPauseControl({ campaignId }: { campaignId?: string }) {
  const { workspaceId } = useWorkspace();
  const queryClient = useQueryClient();
  const key = botQueryKey(workspaceId, campaignId);
  const { data, isLoading, isError } = useQuery({ queryKey: key, queryFn: () => botApi.state(campaignId), enabled: !!campaignId });

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["bot", workspaceId] });
  const campaignPause = useMutation({
    mutationFn: (paused: boolean) => botApi.setCampaignPause(campaignId!, paused),
    onSuccess: (r) => {
      toast.success(r.paused ? `AI replies paused${r.cancelled ? `, ${r.cancelled} waiting ${r.cancelled === 1 ? "reply" : "replies"} cancelled` : ""}` : "AI replies resumed");
      refresh();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const workspacePause = useMutation({
    mutationFn: (paused: boolean) => botApi.setWorkspacePause(paused),
    onSuccess: (r) => {
      toast.success(r.paused ? "AI replies paused for the workspace" : "AI replies resumed for the workspace");
      refresh();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  if (!campaignId) return null;
  if (isLoading) return <Skeleton className="h-16 w-full" />;
  if (isError || !data) return null; // the controls are an extra: never block the settings below
  const canPause = data.role === "owner" || data.role === "admin";
  const wsPaused = data.workspace.paused;
  const campaignPaused = !!data.campaign?.paused;

  return (
    <div className="space-y-3" data-testid="bot-pause-control">
      {wsPaused && (
        <Alert className="border-amber-500/40 bg-amber-500/5">
          <PauseCircle className="h-4 w-4" />
          <AlertTitle>AI replies are paused for the whole workspace</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>No campaign sends AI replies right now. Stop requests and human takeover are still honoured.</span>
            {canPause && (
              <Button size="sm" variant="outline" disabled={workspacePause.isPending} onClick={() => workspacePause.mutate(false)}>
                Resume for the workspace
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}
      <div className="flex flex-col gap-3 rounded-lg border p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-0.5">
          <Label htmlFor="pause-ai">Pause AI replies</Label>
          <p className="text-sm text-muted-foreground">
            {campaignPaused
              ? "Paused: this campaign sends no AI replies. Leads who write meanwhile are recorded but not answered."
              : canPause
                ? "Stops this campaign's AI replies at once and cancels the ones waiting to go out."
                : "Only a workspace owner or admin can pause AI replies."}
          </p>
        </div>
        <div className="flex items-center gap-3 sm:shrink-0">
          {campaignPaused && <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-xs font-medium text-amber-700 dark:text-amber-400">Paused</span>}
          <Switch id="pause-ai" checked={campaignPaused} disabled={!canPause || campaignPause.isPending} onCheckedChange={(v) => campaignPause.mutate(v)} />
        </div>
      </div>
    </div>
  );
}
