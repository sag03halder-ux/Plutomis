"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { AlertCircleIcon, CheckCircle2Icon, CopyIcon, DownloadIcon, Loader2Icon, MonitorSmartphoneIcon, Trash2Icon } from "lucide-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { ConfirmDialog, EmptyState, SectionCard } from "@/components/ds";
import { DisclosureCard } from "@/components/meeting-notes/Disclosure";
import { useMeetingNoteDevices, useMeetingNotesCalendarStatus, useMeetingNotesSettings, useRevokeDevice, useSaveSettings } from "@/hooks/useMeetingNotes";
import { useWorkspaceMembers } from "@/hooks/useWorkspaceMembers";
import { meetingNotesApi, meetingNotesErrorMessage, type ActionKind, type ActionMode, type ActionSettings, type Device } from "@/lib/api/meeting-notes-api";
import { useAuth } from "@/contexts/AuthContext";

const EXTENSION_URL = (import.meta.env.VITE_MEETING_NOTES_EXTENSION_URL as string | undefined) || "/downloads/plutomis-meeting-notes.zip";

const RETENTION = [
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
  { value: "180", label: "6 months" },
  { value: "365", label: "1 year (default)" },
  { value: "730", label: "2 years" },
  { value: "forever", label: "Until someone deletes them" },
];

const copy = async (text: string, done: string) => {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(done);
  } catch {
    toast.error("Could not copy. Select the text and copy it by hand.");
  }
};

/** Is the extension package published on this server? A missing file would otherwise download the app's index page. */
function useExtensionAvailable() {
  return useQuery({
    queryKey: ["meeting-notes", "extension-package", EXTENSION_URL],
    staleTime: 10 * 60_000,
    retry: false,
    queryFn: async () => {
      try {
        const res = await fetch(EXTENSION_URL, { method: "HEAD" });
        // a real package is a zip; the app's own index page (what a missing file turns into) is not
        return res.ok && /zip|octet-stream/i.test(res.headers.get("content-type") ?? "");
      } catch {
        return false;
      }
    },
  });
}

function PairingCode() {
  const [code, setCode] = useState<{ code: string; expiresAt: number } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const start = useMutation({
    mutationFn: () => meetingNotesApi.startPairing(),
    onSuccess: (r) => setCode({ code: r.code, expiresAt: Date.parse(r.expires_at) }),
    onError: (e: unknown) => toast.error(meetingNotesErrorMessage(e)),
  });
  useEffect(() => {
    if (!code) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [code]);
  const left = code ? Math.max(0, Math.round((code.expiresAt - now) / 1000)) : 0;
  const expired = !!code && left === 0;
  return (
    <div className="space-y-3">
      {code && !expired ? (
        <div className="flex flex-wrap items-center gap-3" data-testid="pairing-code">
          <output aria-label="Pairing code" className="rounded-lg border bg-muted/40 px-4 py-2 font-mono text-2xl font-semibold tracking-[0.2em]">{code.code}</output>
          <Button variant="outline" size="sm" onClick={() => copy(code.code, "Code copied")}><CopyIcon /> Copy</Button>
          <p className="text-sm text-muted-foreground tabular-nums" role="status">Works once. Expires in {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}.</p>
        </div>
      ) : (
        <>
          {expired && <p className="text-sm text-muted-foreground">That code expired.</p>}
          <Button size="sm" disabled={start.isPending} onClick={() => start.mutate()}>{start.isPending && <Loader2Icon className="animate-spin" />} {expired ? "Make a new code" : "Pair a browser"}</Button>
        </>
      )}
    </div>
  );
}

function Devices({ canRevokeAll }: { canRevokeAll: boolean }) {
  const devices = useMeetingNoteDevices();
  const members = useWorkspaceMembers();
  const { user } = useAuth();
  const revoke = useRevokeDevice();
  const [target, setTarget] = useState<Device | null>(null);
  const nameOf = (id: string) => (id === user?.id ? "You" : members.data?.find((m) => m.user_id === id)?.name ?? "A teammate");
  const active = (devices.data?.devices ?? []).filter((d) => !d.revoked_at);
  return (
    <>
      {devices.isPending ? (
        <Skeleton className="h-16 w-full" />
      ) : devices.isError ? (
        <EmptyState variant="error" title="Browsers could not be loaded" description={(devices.error as Error).message} action={{ label: "Try again", onClick: () => void devices.refetch() }} />
      ) : active.length === 0 ? (
        <p className="text-sm text-muted-foreground">No browser is paired yet.</p>
      ) : (
        <ul className="divide-y rounded-lg border" data-testid="device-list">
          {active.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
              <MonitorSmartphoneIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1 basis-48">
                <p className="truncate text-sm font-medium">{d.label}</p>
                <p className="text-xs text-muted-foreground">{canRevokeAll ? `${nameOf(d.user_id)} · ` : ""}Paired {d.created_at ? formatDistanceToNow(new Date(d.created_at), { addSuffix: true }) : ""}{d.last_seen_at ? `, last used ${formatDistanceToNow(new Date(d.last_seen_at), { addSuffix: true })}` : ", not used yet"}</p>
              </div>
              <Button variant="outline" size="sm" onClick={() => setTarget(d)}><Trash2Icon /> Disconnect</Button>
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={!!target}
        onOpenChange={(o) => !o && setTarget(null)}
        title={`Disconnect "${target?.label ?? ""}"?`}
        description="The extension in that browser stops working at once. It can be paired again with a new code. Recordings already uploaded are kept."
        confirmLabel="Disconnect"
        destructive
        onConfirm={async () => { if (target) await revoke.mutateAsync(target.id); }}
      />
    </>
  );
}

function Limits({ data }: { data: NonNullable<ReturnType<typeof useMeetingNotesSettings>["data"]> }) {
  const save = useSaveSettings();
  const can = data.can_manage;
  const [cap, setCap] = useState(String(data.settings.monthly_minutes_cap));
  const [retention, setRetention] = useState(data.settings.retention_days === null ? "forever" : String(data.settings.retention_days));
  const [other, setOther] = useState(data.settings.allow_other_recordings);
  const [auto, setAuto] = useState(data.settings.allow_auto_record);
  const calendar = useMeetingNotesCalendarStatus(data.settings.allow_auto_record);
  useEffect(() => {
    setAuto(data.settings.allow_auto_record);
    setCap(String(data.settings.monthly_minutes_cap));
    setRetention(data.settings.retention_days === null ? "forever" : String(data.settings.retention_days));
    setOther(data.settings.allow_other_recordings);
  }, [data.settings.monthly_minutes_cap, data.settings.retention_days, data.settings.allow_other_recordings, data.settings.allow_auto_record]);
  const capNum = Number(cap);
  const capValid = Number.isInteger(capNum) && capNum >= 0 && capNum <= 100000;
  const dirty = cap !== String(data.settings.monthly_minutes_cap) || retention !== (data.settings.retention_days === null ? "forever" : String(data.settings.retention_days)) || other !== data.settings.allow_other_recordings || auto !== data.settings.allow_auto_record;
  const pct = data.usage.cap_minutes > 0 ? Math.min(100, Math.round((data.usage.used_minutes / data.usage.cap_minutes) * 100)) : 100;
  const full = data.usage.used_minutes >= data.usage.cap_minutes;
  return (
    <div className="space-y-5">
      <div className="space-y-1.5" data-testid="usage">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="text-sm font-medium">This month</p>
          <p className="text-sm tabular-nums text-muted-foreground">{data.usage.used_minutes} of {data.usage.cap_minutes} minutes used</p>
        </div>
        <Progress value={pct} aria-label="Minutes used this month" />
        {full && <p className="text-sm text-danger-fg" role="alert">The monthly limit is reached. New recordings and uploads are refused until next month{can ? " or until you raise the limit" : ". Ask an admin to raise it"}.</p>}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="mn-cap">Minutes per month</Label>
          <Input id="mn-cap" inputMode="numeric" value={cap} disabled={!can} onChange={(e) => setCap(e.target.value.replace(/\D/g, ""))} aria-invalid={!capValid} />
          <p className="text-xs text-muted-foreground">All recordings and uploads of the workspace count. 0 switches recording off.</p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="mn-retention">Keep transcripts for</Label>
          <Select value={retention} onValueChange={setRetention} disabled={!can}>
            <SelectTrigger id="mn-retention"><SelectValue /></SelectTrigger>
            <SelectContent>{RETENTION.map((r) => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}</SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">Older transcripts and summaries are deleted every night. The audio is never kept.</p>
        </div>
      </div>
      <div className="flex items-start justify-between gap-4 rounded-lg border p-3">
        <div className="space-y-0.5">
          <Label htmlFor="mn-other-switch" className="text-sm font-medium">Allow recordings that are not tied to a booking</Label>
          <p className="text-xs text-muted-foreground">Off by default. Recordings belong to booked meetings. When this is on, an owner or admin can upload a recording, or record a Google Meet or Zoom call with the extension, without a booking; it is private to them and noted on the timeline.</p>
        </div>
        <Switch id="mn-other-switch" checked={other} disabled={!can} onCheckedChange={setOther} />
      </div>
      <div className="space-y-3 rounded-lg border p-3" data-testid="auto-record">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-0.5">
            <Label htmlFor="mn-auto-switch" className="text-sm font-medium">Record Google Meet calls from my calendar automatically</Label>
            <p className="text-xs text-muted-foreground">Off by default. When this is on, each person can choose, in the extension on their own browser, to have it start recording by itself when they join a Google Meet call that matches a meeting on their Google Calendar. It only records meetings with at least one other person that they have not declined, from 2 minutes before the start to 15 minutes after the end. A red banner with a Stop button stays on the Meet page the whole time, and recording stops if it is removed. Everyone must still be told that the call is recorded, and each person accepts the recording notice first. Nobody is recorded by it unless they switch it on themselves.</p>
          </div>
          <Switch id="mn-auto-switch" checked={auto} disabled={!can} onCheckedChange={setAuto} />
        </div>
        {data.settings.allow_auto_record && (calendar.data?.calendar_status === "needs_reconnect" || calendar.data?.calendar_status === "no_event_access") && (
          <Alert data-testid="calendar-reconnect">
            <AlertCircleIcon />
            <AlertTitle>Reconnect Google Calendar to let Plutomis see your meetings</AlertTitle>
            <AlertDescription>Your Google Calendar connection does not let Plutomis read your meetings. Reconnect it in the Calendar tab of Settings. Until then automatic recording will not find any meeting for you.</AlertDescription>
          </Alert>
        )}
        {data.settings.allow_auto_record && calendar.data?.calendar_status === "not_connected" && (
          <p className="text-xs text-muted-foreground" data-testid="calendar-not-connected">You have not connected Google Calendar. Connect it in the Calendar tab of Settings so automatic recording can see your meetings.</p>
        )}
        {data.settings.allow_auto_record && calendar.data?.calendar_status === "ok" && <p className="text-xs text-muted-foreground" data-testid="calendar-ok">Your Google Calendar is connected.</p>}
      </div>
      {can ? (
        <div className="flex justify-end">
          <Button disabled={!dirty || !capValid || save.isPending} onClick={() => save.mutate({ monthly_minutes_cap: capNum, retention_days: retention === "forever" ? null : Number(retention), allow_other_recordings: other, allow_auto_record: auto })}>
            {save.isPending && <Loader2Icon className="animate-spin" />} Save
          </Button>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">Only an owner or admin can change these.</p>
      )}
    </div>
  );
}

const ACTION_ROWS: { kind: ActionKind; label: string; help: string }[] = [
  { kind: "task", label: "Tasks", help: "A task for something you or they promised, with a due date and you as the owner." },
  { kind: "followup_message", label: "Follow-up messages", help: "A recap in your voice, saved as a draft in your inbox or the Bot review queue. Never sent for you." },
  { kind: "quotation", label: "Quotations", help: "A quote document from your template, with prices only from your quotable pricing items." },
  { kind: "next_meeting", label: "Next meetings", help: "Free times in the window they asked for, to book (needs a confirmed email) or a booking link." },
  { kind: "crm_update", label: "CRM updates", help: "A note, a stage change, an expected close date, a field or a new deal." },
  { kind: "sop_update", label: "Playbook updates", help: "A suggestion with a visible diff on your sales playbook. The document only changes when someone accepts it." },
  { kind: "knowledge_item", label: "Bot knowledge", help: "A new objection or FAQ for the bot, added switched off so you can review it." },
  { kind: "memory", label: "Memories", help: "A lasting fact about the account, private to you." },
];
const MODE_LABEL: Record<ActionMode, string> = { off: "Off", suggest: "Suggest", auto: "Automatic" };

/** What the AI may propose after a call. Suggest is the default; only creating tasks can be switched to automatic, everything else always waits for a person. */
function NextActionsSettings({ data }: { data: NonNullable<ReturnType<typeof useMeetingNotesSettings>["data"]> }) {
  const save = useSaveSettings();
  const can = data.can_manage;
  const [modes, setModes] = useState<ActionSettings>(data.settings.actions);
  useEffect(() => setModes(data.settings.actions), [data.settings.actions]);
  const dirty = ACTION_ROWS.some((r) => modes[r.kind] !== data.settings.actions[r.kind]);
  return (
    <div className="space-y-4" data-testid="next-actions-settings">
      <ul className="divide-y rounded-lg border">
        {ACTION_ROWS.map((r) => (
          <li key={r.kind} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-3">
            <div className="min-w-0 flex-1 basis-64">
              <Label htmlFor={`act-${r.kind}`} className="text-sm font-medium">{r.label}</Label>
              <p className="text-xs text-muted-foreground">{r.help}</p>
            </div>
            <Select value={modes[r.kind]} disabled={!can} onValueChange={(v) => setModes((m) => ({ ...m, [r.kind]: v as ActionMode }))}>
              <SelectTrigger id={`act-${r.kind}`} className="w-36" aria-label={`${r.label}: what to do`}><SelectValue /></SelectTrigger>
              <SelectContent>
                {(r.kind === "task" ? (["off", "suggest", "auto"] as const) : (["off", "suggest"] as const)).map((m) => <SelectItem key={m} value={m}>{MODE_LABEL[m]}</SelectItem>)}
              </SelectContent>
            </Select>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">Suggest means the card waits for you. Messages, quotes and bookings can never be automatic.</p>
      {can ? (
        <div className="flex justify-end"><Button disabled={!dirty || save.isPending} onClick={() => save.mutate({ actions: modes })}>{save.isPending && <Loader2Icon className="animate-spin" />} Save</Button></div>
      ) : (
        <p className="text-sm text-muted-foreground">Only an owner or admin can change these.</p>
      )}
    </div>
  );
}

export function MeetingNotesSettings() {
  const settings = useMeetingNotesSettings();
  const available = useExtensionAvailable();
  const members = useWorkspaceMembers();
  const { user } = useAuth();
  const role = members.data?.find((m) => m.user_id === user?.id)?.role ?? null;
  const canWrite = role !== "viewer";
  const data = settings.data;

  if (settings.isPending) return <div className="space-y-4"><Skeleton className="h-40 w-full" /><Skeleton className="h-40 w-full" /></div>;
  if (settings.isError || !data) {
    return <EmptyState variant="error" title="Meeting notes settings could not be loaded" description={(settings.error as Error)?.message} action={{ label: "Try again", onClick: () => void settings.refetch() }} />;
  }
  return (
    <div className="space-y-6" data-testid="meeting-notes-settings">
      <div>
        <h2 className="text-lg font-semibold tracking-tight">Meeting notes</h2>
        <p className="text-sm text-muted-foreground">Record the audio of meetings booked in Plutomis with the browser extension, and get a transcript, a summary and action items on the meeting. Audio is deleted as soon as the transcript is saved.</p>
      </div>

      <SectionCard title="Connect a browser" description="Chrome and Edge. It records a meeting booked in Plutomis when you press Record on the call. If you and your workspace switch it on, it can also record a Google Meet call that matches your calendar by itself.">
        <ol className="space-y-5 text-sm">
          <li className="flex gap-3">
            <span aria-hidden className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold">1</span>
            <div className="space-y-2">
              <p className="font-medium">Get the extension</p>
              {available.isLoading || available.data === undefined ? (
                <Button size="sm" variant="outline" disabled><DownloadIcon /> Checking the download</Button>
              ) : available.data === false ? (
                <p className="text-muted-foreground">The extension package is not published on this server yet. Ask your admin, or build it from <code className="rounded bg-muted px-1 py-0.5 text-xs">extension/meeting-notes</code>.</p>
              ) : (
                <Button asChild size="sm" variant="outline"><a href={EXTENSION_URL} download><DownloadIcon /> Download the extension (zip)</a></Button>
              )}
            </div>
          </li>
          <li className="flex gap-3">
            <span aria-hidden className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold">2</span>
            <div className="space-y-1.5">
              <p className="font-medium">Install it</p>
              <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
                <li>Unzip the file.</li>
                <li>Open <code className="rounded bg-muted px-1 py-0.5 text-xs">chrome://extensions</code> (Edge: <code className="rounded bg-muted px-1 py-0.5 text-xs">edge://extensions</code>) and switch on Developer mode.</li>
                <li>Choose Load unpacked and select the unzipped folder, then pin the extension.</li>
              </ol>
            </div>
          </li>
          <li className="flex gap-3">
            <span aria-hidden className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold">3</span>
            <div className="min-w-0 space-y-2">
              <p className="font-medium">Pair it with your account</p>
              {canWrite ? (
                <>
                  <p className="text-muted-foreground">Make a code, click the extension and type it in. The code works once and expires after 10 minutes.</p>
                  <PairingCode />
                </>
              ) : (
                <p className="text-muted-foreground">Viewers can read meeting notes but cannot pair a browser.</p>
              )}
            </div>
          </li>
        </ol>
      </SectionCard>

      <SectionCard title="Paired browsers" description={data.can_manage ? "Every browser paired in this workspace." : "The browsers you paired."}>
        <Devices canRevokeAll={data.can_manage} />
      </SectionCard>

      <SectionCard title="Recording notice" description="Everyone has to accept this once before they record or upload.">
        {data.consent.accepted ? (
          <div className="mb-4 flex items-center gap-2 text-sm text-success-fg" data-testid="consent-accepted"><CheckCircle2Icon className="size-4" aria-hidden /> You accepted this notice (version {data.consent.version}).</div>
        ) : null}
        {data.consent.accepted ? (
          <>
            <h3 className="text-sm font-semibold">{data.disclosure.title}</h3>
            <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm text-muted-foreground">{data.disclosure.points.map((p) => <li key={p}>{p}</li>)}</ul>
          </>
        ) : (
          <DisclosureCard disclosure={data.disclosure} onAccepted={() => void settings.refetch()} />
        )}
        <div className="mt-5 space-y-2 border-t pt-4">
          <p className="text-sm font-medium">Tell the people on the call</p>
          <p className="rounded-lg bg-muted/50 p-3 text-sm" data-testid="chat-notice">{data.consent_notice}</p>
          <Button variant="outline" size="sm" onClick={() => copy(data.consent_notice, "Notice copied")}><CopyIcon /> Copy for the meeting chat</Button>
        </div>
        <Alert className="mt-5">
          <AlertCircleIcon className="size-4" />
          <AlertTitle>Where the audio goes</AlertTitle>
          <AlertDescription>While a recording is transcribed, its audio is sent to a hosted speech-to-text service ({data.audio_service ?? "the provider your administrator set up"}). Plutomis deletes its copy right after, and in any case within 24 hours.</AlertDescription>
        </Alert>
      </SectionCard>

      <SectionCard title="Next actions" description="After each call the AI can propose follow-through. You approve every proposal; this sets which kinds it proposes.">
        <NextActionsSettings data={data} />
      </SectionCard>

      <SectionCard title="Limits and retention" description="Set by an owner or admin.">
        <Limits data={data} />
      </SectionCard>
    </div>
  );
}

