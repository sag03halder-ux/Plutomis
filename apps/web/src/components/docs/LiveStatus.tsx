"use client";

/**
 * The live editing chrome of a doc: the "Live" badge, the connection status chip, the people in the doc (avatars and "N people
 * editing") and the read-only banner. Colours come from tokens (presence slots in doc-editor.css, success/warning/danger).
 */
import { AlertTriangleIcon, EyeIcon, InfoIcon, Loader2Icon, RadioIcon, WifiOffIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useWorkspaceMembers } from "@/hooks/useWorkspaceMembers";
import type { LiveFailure, LiveStatus as Status } from "@/lib/docs/live-provider";
import { editingSummary, presenceColor, type PresenceUser } from "@/lib/docs/presence";
import { DOC_MAX_BYTES, docSizeLevel, formatBytes } from "@/lib/docs/size";
import { memberInitials } from "@/lib/members";
import { cn } from "@/lib/utils";

const CHIP: Record<Status, { label: string; className: string; icon: React.ReactNode }> = {
  connecting: { label: "Connecting", className: "bg-muted text-muted-foreground", icon: <Loader2Icon className="size-3 animate-spin" /> },
  live: { label: "Connected", className: "bg-[hsl(var(--success-bg))] text-[hsl(var(--success-fg))]", icon: <span className="size-1.5 rounded-full bg-[hsl(var(--success))]" /> },
  readonly: { label: "Read only", className: "bg-muted text-muted-foreground", icon: <EyeIcon className="size-3" /> },
  reconnecting: { label: "Reconnecting", className: "bg-[hsl(var(--warning-bg))] text-[hsl(var(--warning-fg))]", icon: <Loader2Icon className="size-3 animate-spin" /> },
  offline: { label: "Offline, changes kept", className: "bg-[hsl(var(--warning-bg))] text-[hsl(var(--warning-fg))]", icon: <WifiOffIcon className="size-3" /> },
  failed: { label: "Disconnected", className: "bg-[hsl(var(--danger-bg))] text-[hsl(var(--danger-fg))]", icon: <AlertTriangleIcon className="size-3" /> },
};

export function ConnectionChip({ status, className }: { status: Status; className?: string }) {
  const c = CHIP[status];
  return (
    <span
      role="status"
      aria-live="polite"
      data-testid="live-status"
      data-status={status}
      className={cn("inline-flex h-6 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-xs font-medium", c.className, className)}
    >
      {c.icon}
      {c.label}
    </span>
  );
}

/** The mode marker next to the title. It stays while the connection comes and goes: the doc is still the shared one. */
export function LiveBadge({ status }: { status: Status }) {
  const muted = status === "failed" || status === "offline" || status === "reconnecting" || status === "connecting";
  return (
    <Badge variant="outline" data-testid="live-badge" className={cn("gap-1 px-1.5 py-0 text-[11px] font-medium", muted ? "text-muted-foreground" : "text-[hsl(var(--info-fg))]")}>
      <RadioIcon className="size-3" aria-hidden /> Live
    </Badge>
  );
}

const MAX_AVATARS = 4;

export function PresenceStack({ users, className }: { users: PresenceUser[]; className?: string }) {
  const { data: members = [] } = useWorkspaceMembers();
  const shown = users.slice(0, MAX_AVATARS);
  const extra = users.length - shown.length;
  return (
    <TooltipProvider delayDuration={100}>
    <div className={cn("flex items-center gap-2", className)}>
      <div className="flex items-center gap-1.5 px-0.5" data-testid="presence-avatars" aria-label="People in this doc">
        {shown.map((u) => {
          const member = members.find((m) => m.user_id === u.id);
          return (
            <Tooltip key={u.id}>
              <TooltipTrigger asChild>
                <Avatar className="size-7" style={{ boxShadow: `0 0 0 1.5px hsl(var(--background)), 0 0 0 3px ${presenceColor(u.colorIndex)}` }} data-testid="presence-avatar" data-user={u.id}>
                  {member?.avatar_url && <AvatarImage src={member.avatar_url} alt="" />}
                  <AvatarFallback className="text-[10px]">{memberInitials(u.name)}</AvatarFallback>
                </Avatar>
              </TooltipTrigger>
              <TooltipContent>{u.self ? `${u.name} (you)` : u.name}{u.mode === "view" ? ", viewing" : ", editing"}</TooltipContent>
            </Tooltip>
          );
        })}
        {extra > 0 && (
          <Avatar className="size-7"><AvatarFallback className="text-[10px]">+{extra}</AvatarFallback></Avatar>
        )}
      </div>
      <span className="hidden whitespace-nowrap text-sm text-muted-foreground sm:inline" data-testid="editing-summary">{editingSummary(users)}</span>
    </div>
    </TooltipProvider>
  );
}

const FAILURE_COPY: Record<LiveFailure, { title: string; body: string }> = {
  disabled: { title: "Live editing is off", body: "This doc saves automatically instead." },
  unreachable: { title: "Live editing is not available here", body: "This doc saves automatically instead." },
  not_convertible: { title: "Live editing is not available for this doc", body: "This doc saves automatically instead." },
  gone: { title: "This doc is no longer available", body: "It may have been deleted or hidden. Copy anything you need before leaving." },
  access: { title: "You no longer have access to this doc", body: "Copy anything you need before leaving." },
  session: { title: "You were signed out", body: "Sign in again to keep editing. Text you typed since the last sync stays on this page until you leave it." },
  too_large: { title: "This doc is too large to sync", body: "Shorten the latest change or split the doc. What you typed stays on this page until you leave it." },
  protocol: { title: "The connection was closed", body: "Reload the page to start a new live session." },
};

export function LiveBanner({ status, failure, unsynced }: { status: Status; failure: LiveFailure | null; unsynced: boolean }) {
  if (status === "readonly") {
    return (
      <Alert data-testid="readonly-banner">
        <EyeIcon className="size-4" />
        <AlertTitle>You can read this doc but not change it</AlertTitle>
        <AlertDescription>You will see other people's changes as they type. Ask a workspace admin if you need to edit.</AlertDescription>
      </Alert>
    );
  }
  if (status === "failed" && failure) {
    const c = FAILURE_COPY[failure];
    return (
      <Alert variant="destructive" data-testid="failed-banner">
        <AlertTriangleIcon className="size-4" />
        <AlertTitle>{c.title}</AlertTitle>
        <AlertDescription>{c.body}</AlertDescription>
      </Alert>
    );
  }
  if ((status === "offline" || status === "reconnecting") && unsynced) {
    return (
      <Alert data-testid="offline-banner">
        <WifiOffIcon className="size-4" />
        <AlertTitle>{status === "offline" ? "You are offline" : "Reconnecting"}</AlertTitle>
        <AlertDescription>Keep typing. Your changes stay on this page and merge with everyone else's when the connection is back. Do not close the tab until it says Connected.</AlertDescription>
      </Alert>
    );
  }
  return null;
}

/** Shown on the autosave editor when the server refused a live session for this doc (the doc still saves normally). */
export function FallbackNotice({ detail }: { detail: string | null }) {
  const copy =
    detail === "doc_too_large_for_live"
      ? { title: "This doc is too large for live editing", body: "It saves automatically instead, like before. Several people editing it at the same time is not available for docs this large." }
      : detail === "live_capacity" || detail === "live_memory"
        ? { title: "Live editing is busy right now", body: "This doc saves automatically instead. Reload in a little while to edit it live." }
        : null;
  if (!copy) return null;
  return (
    <Alert data-testid="fallback-notice">
      <InfoIcon className="size-4" />
      <AlertTitle>{copy.title}</AlertTitle>
      <AlertDescription>{copy.body}</AlertDescription>
    </Alert>
  );
}

/** A soft warning from 500 KB: the doc is still editable, but editing and syncing slow down as it grows; the hard cap is 2 MB. */
export function LargeDocNotice({ bytes }: { bytes: number }) {
  const level = docSizeLevel(bytes);
  if (level === "ok") return null;
  return (
    <Alert data-testid="large-doc-notice" data-level={level}>
      <InfoIcon className="size-4" />
      <AlertTitle>{level === "near_limit" ? "This document is almost at the size limit" : "This document is large"}</AlertTitle>
      <AlertDescription>
        {level === "near_limit"
          ? `It is about ${formatBytes(bytes)} and the limit is ${formatBytes(DOC_MAX_BYTES)}. Split it into several docs before it stops accepting changes.`
          : `It is about ${formatBytes(bytes)}. Live editing may be slow. Consider splitting it into several docs.`}
      </AlertDescription>
    </Alert>
  );
}
