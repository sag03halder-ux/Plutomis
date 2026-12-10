"use client";

import * as React from "react";
import { Link, useSearchParams } from "react-router-dom";
import { AlertCircle, CalendarDays, Check, CheckCircle2, Loader2, Plug, RefreshCw, Unplug } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useWorkspaceRole } from "@/hooks/useCrm";
import {
  useCalendarConnections,
  useConnectGoogle,
  useConnectionCalendars,
  useDisconnectCalendar,
  useTestCalendarConnection,
  useUpdateCalendarSelection,
} from "@/hooks/useCalendarConnections";
import { formatDistanceToNow } from "date-fns";
import { isCalendarUnavailable, type CalendarConnection, type CalendarSyncStatus, type ConnectionTestResult } from "@/lib/api/calendar-api";

/** What the redirect flag from the OAuth callback means, in plain words. */
const ERROR_REASONS: Record<string, string> = {
  google_error: "Google accepted the sign-in but would not list your calendars (it may be having a problem), so the connection was removed. Please try Connect Google Calendar again.",
  google_unreachable: "Google did not answer in time, so nothing was connected. Please try Connect Google Calendar again.",
  exchange_failed: "Google did not accept the sign-in (the link may have expired or been used already). Please try Connect Google Calendar again.",
  access_denied: "You chose not to give access, so nothing was connected.",
  missing_scopes: "Google did not give every permission we need (events, availability and the calendar list), so the connection was removed. Try again and keep all boxes ticked.",
  state_used: "That connection link was already used. Start again with Connect Google Calendar.",
  state_expired: "That connection link expired. Start again with Connect Google Calendar.",
  invalid_state: "That connection link was not valid. Start again with Connect Google Calendar.",
  browser_mismatch: "The connection had to be finished in the same browser it was started in. Start again.",
  no_access: "Your account no longer has access to this workspace.",
  no_primary_calendar: "We could not find a primary calendar on that Google account.",
  disabled: "Google Calendar is not switched on for this server yet.",
};

/** How the two-way sync with Google is doing, in plain words. null = nothing to say (not selected, or an older server). */
function syncLine(status: CalendarSyncStatus | undefined, lastSyncedAt: string | null | undefined): { label: string; tone: "ok" | "wait" | "warn" | "muted"; detail: string | null } | null {
  if (!status || status === "off" || status === "needs_reconnect") return null;
  const ago = lastSyncedAt ? `Last synced ${formatDistanceToNow(new Date(lastSyncedAt), { addSuffix: true })}` : null;
  switch (status) {
    case "ok":
      return { label: "In sync", tone: "ok", detail: ago };
    case "polling":
      return { label: "In sync, checked every 15 minutes", tone: "ok", detail: ago };
    case "syncing":
      return { label: "Syncing", tone: "wait", detail: ago };
    case "pending":
      return { label: "Waiting for the first sync", tone: "wait", detail: null };
    case "error":
      return { label: "Sync problem, will retry", tone: "warn", detail: ago ? `${ago}. Changes made in Google may show up late.` : "Changes made in Google may show up late." };
    case "no_access":
      return { label: "Events not readable", tone: "muted", detail: "Busy times still count. Only calendars you own can be read in detail." };
    default:
      return null;
  }
}

const SYNC_TONE: Record<"ok" | "wait" | "warn" | "muted", string> = {
  ok: "border-green-500/30 bg-green-500/10 text-green-700 dark:text-green-400",
  wait: "border-border bg-muted text-muted-foreground",
  warn: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400",
  muted: "border-border bg-muted text-muted-foreground",
};

function SyncStatusLine({ status, lastSyncedAt }: { status: CalendarSyncStatus | undefined; lastSyncedAt: string | null | undefined }) {
  const line = syncLine(status, lastSyncedAt);
  if (!line) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground" data-testid="calendar-sync-status" data-status={status}>
      <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-medium ${SYNC_TONE[line.tone]}`}>
        {line.tone === "wait" && <Loader2 className="w-3 h-3 animate-spin" />}
        {line.label}
      </span>
      {line.detail && <span>{line.detail}</span>}
    </div>
  );
}

function useCallbackFlag() {
  const [params, setParams] = useSearchParams();
  React.useEffect(() => {
    const flag = params.get("calendar");
    if (!flag) return;
    if (flag === "connected") toast.success("Google Calendar connected");
    else toast.error(ERROR_REASONS[params.get("reason") ?? ""] ?? "Google Calendar could not be connected. Please try again.");
    const next = new URLSearchParams(params);
    next.delete("calendar");
    next.delete("reason");
    setParams(next, { replace: true });
    // run once per arrival
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

export function CalendarSettings() {
  useCallbackFlag();
  const { canWrite } = useWorkspaceRole();
  const { data, isLoading, error, refetch, isFetching } = useCalendarConnections();
  const connect = useConnectGoogle();

  const header = (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 className="text-2xl font-bold">Calendar</h2>
        <p className="text-sm text-muted-foreground mt-1">Connect Google Calendar so meetings are booked on free times and never double booked.</p>
        <p className="text-sm text-muted-foreground mt-1">
          Your hours, meeting types and booking page are on the <Link to="/calendar?tab=settings" className="font-medium text-primary underline underline-offset-2">Calendar page</Link>.
        </p>
      </div>
      {!error && !isLoading && (
        <Button onClick={() => connect.mutate()} disabled={!canWrite || connect.isPending} className="gap-2">
          {connect.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plug className="w-4 h-4" />}
          {data && data.length > 0 ? "Connect another account" : "Connect Google Calendar"}
        </Button>
      )}
    </div>
  );

  if (isLoading) {
    return (
      <div className="space-y-8">
        {header}
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  if (isCalendarUnavailable(error)) {
    return (
      <div className="space-y-8">
        {header}
        <Card>
          <CardContent className="flex flex-col items-center gap-2 py-10 text-center">
            <CalendarDays className="w-8 h-8 text-muted-foreground" />
            <p className="font-medium">Google Calendar is not available yet</p>
            <p className="max-w-md text-sm text-muted-foreground">{error.message} Nothing else is affected. Ask your administrator to switch it on.</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (error) {
    return (
      <div className="space-y-8">
        {header}
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>Could not load your calendars</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-3">
            {(error as Error).message}
            <Button size="sm" variant="outline" onClick={() => refetch()} disabled={isFetching} className="gap-1.5">
              <RefreshCw className="w-3.5 h-3.5" /> Retry
            </Button>
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  const connections = data ?? [];
  return (
    <div className="space-y-8">
      {header}
      {!canWrite && <p className="text-sm text-muted-foreground">Viewers can see connected calendars but cannot connect or change them.</p>}
      {connections.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-10 text-center">
            <CalendarDays className="w-8 h-8 text-muted-foreground" />
            <p className="font-medium">No calendar connected</p>
            <p className="max-w-md text-sm text-muted-foreground">
              We read when you are busy to offer free times, and add booked meetings to the calendar you choose. We never read the titles or guests of other events.
            </p>
          </CardContent>
        </Card>
      ) : (
        connections.map((c) => <ConnectionCard key={c.id} connection={c} canWrite={canWrite} onReconnect={() => connect.mutate()} reconnecting={connect.isPending} />)
      )}
    </div>
  );
}

function ConnectionCard({ connection, canWrite, onReconnect, reconnecting }: { connection: CalendarConnection; canWrite: boolean; onReconnect: () => void; reconnecting: boolean }) {
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [result, setResult] = React.useState<ConnectionTestResult | null>(null);
  const disconnect = useDisconnectCalendar();
  const test = useTestCalendarConnection();
  const active = connection.status === "active";
  const mine = connection.is_mine;
  const calendars = useConnectionCalendars(connection.id, active);
  const update = useUpdateCalendarSelection(connection.id);

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle className="text-base truncate">{connection.account_email}</CardTitle>
              {active ? (
                <Badge className="bg-green-500/20 text-green-600 border-green-500/30">Active</Badge>
              ) : (
                <Badge className="bg-amber-500/20 text-amber-600 border-amber-500/30">Needs reconnect</Badge>
              )}
              {!mine && <Badge variant="outline" className="text-muted-foreground">Teammate</Badge>}
            </div>
            <CardDescription>Google Calendar, connected {new Date(connection.connected_at).toLocaleDateString()}</CardDescription>
            {active && <SyncStatusLine status={connection.sync_status} lastSyncedAt={connection.last_synced_at} />}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {active && mine && canWrite && (
              <Button size="sm" variant="outline" disabled={test.isPending} className="gap-1.5" onClick={() => test.mutate(connection.id, { onSuccess: setResult })}>
                {test.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                Test connection
              </Button>
            )}
            {!active && mine && canWrite && (
              <Button size="sm" onClick={onReconnect} disabled={reconnecting} className="gap-1.5">
                <RefreshCw className="w-3.5 h-3.5" /> Reconnect
              </Button>
            )}
            {canWrite && (
              <Button size="sm" variant="ghost" className="gap-1.5 text-destructive hover:text-destructive" onClick={() => setConfirmOpen(true)}>
                <Unplug className="w-3.5 h-3.5" /> Disconnect
              </Button>
            )}
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {result && (
          <div role="status" className={`rounded-md border px-3 py-2 text-sm ${result.ok ? "border-green-500/30 bg-green-500/10" : "border-amber-500/30 bg-amber-500/10"}`}>
            {result.ok ? (
              <span className="inline-flex items-center gap-2">
                <Check className="w-4 h-4 text-green-600" />
                Works. Checked {result.calendars_checked} calendar{result.calendars_checked === 1 ? "" : "s"}: {result.busy_blocks} busy block{result.busy_blocks === 1 ? "" : "s"} in the next 24 hours.
              </span>
            ) : (
              <span>{result.needs_reconnect ? "Google no longer allows access. Reconnect this calendar." : `The test failed: ${result.error?.message ?? "unknown error"}`}</span>
            )}
          </div>
        )}
        {!active && (
          <p className="text-sm text-muted-foreground">
            Google stopped allowing access to this account (it may have been removed in the Google account settings). Availability is not checked until you reconnect.
          </p>
        )}
        {active && calendars.isLoading && <Skeleton className="h-16 w-full" />}
        {active && calendars.error && <p className="text-sm text-destructive">Could not load the calendars: {(calendars.error as Error).message}</p>}
        {active && calendars.data && calendars.data.length === 0 && <p className="text-sm text-muted-foreground">Google returned no calendars for this account.</p>}
        {active && calendars.data && calendars.data.length > 0 && (
          <ul className="divide-y rounded-md border">
            {calendars.data.map((cal) => {
              const editable = mine && canWrite;
              return (
                <li key={cal.id} className="flex flex-col gap-3 p-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{cal.summary}</p>
                    <p className="text-xs text-muted-foreground">
                      {cal.is_primary ? "Primary" : cal.can_create_events ? "You can edit" : "Read only"}
                      {cal.time_zone ? ` · ${cal.time_zone}` : ""}
                      {cal.selected_for_availability && cal.sync_status && cal.sync_status !== "off" && cal.sync_status !== "needs_reconnect" ? ` · ${syncLine(cal.sync_status, cal.last_synced_at)?.label ?? ""}` : ""}
                    </p>
                  </div>
                  <div className="flex flex-col gap-2 sm:items-end">
                    <label
                      className={`flex items-center justify-between gap-3 text-sm sm:justify-end ${cal.supports_availability === false ? "text-muted-foreground" : ""}`}
                      title={cal.supports_availability === false ? "Google does not share free/busy for holiday, birthday and similar calendars" : undefined}
                    >
                      Use to check availability
                      <Switch
                        checked={cal.selected_for_availability && cal.supports_availability !== false}
                        disabled={!editable || cal.supports_availability === false}
                        onCheckedChange={(v) => update.mutate({ id: cal.id, patch: { selected_for_availability: v } })}
                        aria-label={`Use ${cal.summary} to check availability`}
                      />
                    </label>
                    <label className={`flex items-center justify-between gap-3 text-sm sm:justify-end ${cal.can_create_events ? "" : "text-muted-foreground"}`} title={cal.can_create_events ? undefined : "Meetings can only be created on calendars you can edit"}>
                      Create meetings here
                      <Switch
                        checked={cal.selected_for_booking}
                        disabled={!editable || !cal.can_create_events}
                        onCheckedChange={(v) => update.mutate({ id: cal.id, patch: { selected_for_booking: v } })}
                        aria-label={`Create meetings on ${cal.summary}`}
                      />
                    </label>
                    <label
                      className={`flex items-center justify-between gap-3 text-sm sm:justify-end ${cal.can_create_events ? "" : "text-muted-foreground"}`}
                      title={cal.can_create_events ? "Off: only busy time shows. On: event titles are stored and shown on your calendar." : "Titles can only be stored for a calendar you can edit"}
                    >
                      Show event titles
                      <Switch
                        checked={!!cal.show_titles}
                        disabled={!editable || !cal.can_create_events || !cal.selected_for_availability}
                        onCheckedChange={(v) => update.mutate({ id: cal.id, patch: { show_titles: v } })}
                        aria-label={`Show event titles of ${cal.summary}`}
                      />
                    </label>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Disconnect {connection.account_email}?</AlertDialogTitle>
            <AlertDialogDescription>
              We revoke our access at Google and delete the stored access. Meetings already on the calendar stay there. New meetings cannot be booked on it until you connect it again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep connected</AlertDialogCancel>
            <AlertDialogAction onClick={() => disconnect.mutate(connection.id)}>Disconnect</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
