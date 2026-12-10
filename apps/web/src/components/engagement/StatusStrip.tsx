"use client";

/**
 * The first thing on the Engagement page: is it running, and if not, why. One pill, one sentence, today's count against the limit,
 * the account's shared daily budget, the hours it uses, and the master control. Pause applies immediately (it is not part of Save).
 */
import { Link } from "react-router-dom";
import { Loader2, Pause, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { StatusPill } from "@/components/campaigns/StatusPill";
import type { FeedAccountStatus } from "@/lib/api/engagement-api";
import type { StripView } from "@/lib/engagement";

interface Props {
  view: StripView;
  status: FeedAccountStatus | null;
  hoursText: string;
  isActive: boolean;
  configured: boolean;
  busy: boolean;
  onPause: () => void;
  onTurnOn: () => void;
  /** Hide the control when the account has no settings and the person is not on the Settings tab yet. */
  onOpenSettings: () => void;
}

export function StatusStrip({ view, status, hoursText, isActive, configured, busy, onPause, onTurnOn, onOpenSettings }: Props) {
  const pct = status && status.daily_limit > 0 ? Math.min(100, (status.comments_today / status.daily_limit) * 100) : 0;
  return (
    <section aria-label="Engagement status" className="rounded-lg border bg-card p-4 sm:p-5" data-testid="engagement-status">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill tone={view.tone}>{view.label}</StatusPill>
            {status && (
              <span className="text-sm tabular-nums text-muted-foreground">
                Comments today <span className="font-medium text-foreground">{status.comments_today}</span> of {status.daily_limit}
              </span>
            )}
          </div>
          <p className="text-sm" role="status">
            {view.sentence}
          </p>
          {view.label === "Needs attention" && (
            <Button variant="outline" size="sm" asChild>
              <Link to="/accounts">Reconnect LinkedIn</Link>
            </Button>
          )}
          {status && (
            <div className="max-w-sm">
              <Progress value={pct} className="h-1.5" aria-label="Comments today against the daily limit" />
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            {configured ? `Hours: ${hoursText}.` : ""}
            {status && status.budget_remaining !== null ? ` Account budget left today: ${status.budget_remaining} (shared with messages).` : ""}
          </p>
          <p className="text-xs text-muted-foreground">Comments post to LinkedIn automatically. Pause any time.</p>
        </div>
        <div className="shrink-0">
          {!configured ? (
            <Button onClick={onOpenSettings}>Set up engagement</Button>
          ) : isActive ? (
            <Button variant="outline" onClick={onPause} disabled={busy} className="w-full gap-1.5 sm:w-auto">
              {busy ? <Loader2 className="size-4 animate-spin" /> : <Pause className="size-4" />}
              Pause
            </Button>
          ) : (
            <Button onClick={onTurnOn} disabled={busy} className="w-full gap-1.5 sm:w-auto">
              {busy ? <Loader2 className="size-4 animate-spin" /> : <Play className="size-4" />}
              Turn on
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}
