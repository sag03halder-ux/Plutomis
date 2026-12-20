"use client";

/**
 * Settings > Pluto, the proactive part: your briefing (off, daily or weekly, the hour and time zone, quiet days, the bell), the alerts and opportunities the
 * workspace watches (a switch and a threshold for each, owners and admins change them), and your interview answers (delete them). Every value is checked on the
 * server against the same ranges shown here. Briefings and alerts never send an email or a message to a lead.
 */

import { useEffect, useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Check, Loader2, Trash2 } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { ConfirmDialog, SectionCard } from "@/components/ds";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useAlertsQuery, useInterviewQuery, useProactivePrefs } from "@/hooks/useProactive";
import { proactiveApi, type Cadence, type ProactivePrefs } from "@/lib/api/proactive-api";
import { cn } from "@/lib/utils";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const CADENCE_TEXT: Record<Cadence, string> = {
  off: "Off. You can still make a briefing yourself from Today.",
  daily: "Every day at the hour you choose, on the days you do not mark quiet: the five things most worth doing.",
  weekly: "Once a week, on the first day that is not quiet: the three things to change.",
};

function zones(current: string): string[] {
  let all: string[] = [];
  try { all = (Intl as any).supportedValuesOf?.("timeZone") ?? []; } catch { all = []; }
  const common = ["UTC", "Europe/London", "Europe/Berlin", "Europe/Paris", "America/New_York", "America/Chicago", "America/Los_Angeles", "Asia/Kolkata", "Asia/Singapore", "Asia/Tokyo", "Australia/Sydney"];
  return [...new Set([current, ...(all.length ? all : common)])];
}

function BriefingPrefs() {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const q = useProactivePrefs();
  const p = q.data?.prefs;
  const [d, setD] = useState<ProactivePrefs | null>(() => (p ? { ...p } : null));
  useEffect(() => { if (p) setD({ ...p }); }, [p]);
  const browserZone = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", []);
  const save = useMutation({
    mutationFn: () => proactiveApi.savePrefs({ briefing_cadence: d!.briefing_cadence, briefing_hour: d!.briefing_hour, tz: d!.tz, quiet_days: d!.quiet_days, bell: d!.bell }),
    onSuccess: () => { toast.success("Briefing settings saved"); void qc.invalidateQueries({ queryKey: ["copilot", workspaceId] }); },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not save"),
  });
  if (q.isPending || !d || !p) return <SectionCard title="Your briefing"><div aria-busy="true" className="space-y-3"><Skeleton className="h-9 w-48" /><Skeleton className="h-9 w-72" /></div></SectionCard>;
  if (q.isError) return <Alert variant="destructive"><AlertTitle>Could not load your briefing settings</AlertTitle><AlertDescription>Try again in a moment.</AlertDescription></Alert>;
  const dirty = JSON.stringify([d.briefing_cadence, d.briefing_hour, d.tz, d.quiet_days, d.bell]) !== JSON.stringify([p.briefing_cadence, p.briefing_hour, p.tz, p.quiet_days, p.bell]);
  const toggleDay = (i: number) => setD({ ...d, quiet_days: d.quiet_days.includes(i) ? d.quiet_days.filter((x) => x !== i) : [...d.quiet_days, i].sort() });
  return (
    <SectionCard title="Your briefing" description="A short list of what is most worth doing, made from your own data by fixed rules. It sends no email and no message to anyone.">
      <div className="space-y-5" data-testid="briefing-prefs">
        <div className="space-y-1.5">
          <Label htmlFor="briefing-cadence">How often</Label>
          <Select value={d.briefing_cadence} onValueChange={(v) => setD({ ...d, briefing_cadence: v as Cadence })}>
            <SelectTrigger id="briefing-cadence" className="w-48"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="off">Off</SelectItem><SelectItem value="daily">Daily</SelectItem><SelectItem value="weekly">Weekly</SelectItem></SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">{CADENCE_TEXT[d.briefing_cadence]}</p>
        </div>
        {d.briefing_cadence !== "off" && (
          <>
            <div className="flex flex-wrap gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="briefing-hour">Ready from</Label>
                <Select value={String(d.briefing_hour)} onValueChange={(v) => setD({ ...d, briefing_hour: Number(v) })}>
                  <SelectTrigger id="briefing-hour" className="w-32"><SelectValue /></SelectTrigger>
                  <SelectContent>{Array.from({ length: 24 }, (_, h) => <SelectItem key={h} value={String(h)}>{String(h).padStart(2, "0")}:00</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="min-w-0 space-y-1.5">
                <Label htmlFor="briefing-tz">Time zone</Label>
                <Select value={d.tz} onValueChange={(v) => setD({ ...d, tz: v })}>
                  <SelectTrigger id="briefing-tz" className="w-64 max-w-full"><SelectValue /></SelectTrigger>
                  <SelectContent className="max-h-72">{zones(d.tz).map((z) => <SelectItem key={z} value={z}>{z}</SelectItem>)}</SelectContent>
                </Select>
                {d.tz !== browserZone && <button type="button" className="text-xs text-primary hover:underline" onClick={() => setD({ ...d, tz: browserZone })}>Use this device's zone ({browserZone})</button>}
              </div>
            </div>
            <fieldset className="space-y-1.5">
              <legend className="text-sm font-medium">Quiet days</legend>
              <div className="flex flex-wrap gap-1.5">
                {DAYS.map((name, i) => {
                  const on = d.quiet_days.includes(i);
                  return <button key={name} type="button" aria-pressed={on} onClick={() => toggleDay(i)} className={cn("h-8 min-w-12 rounded-md border px-2.5 text-sm transition-colors", on ? "border-primary bg-primary/10 font-medium text-foreground" : "text-muted-foreground hover:bg-muted")}>{name}</button>;
                })}
              </div>
              <p className="text-xs text-muted-foreground">No briefing is made on a quiet day.</p>
            </fieldset>
            <div className="flex items-center justify-between gap-4 rounded-lg border px-4 py-3">
              <div><Label htmlFor="briefing-bell" className="text-sm font-medium">One bell notification when it is ready</Label><p className="mt-0.5 text-xs text-muted-foreground">Just the bell in the app. Never an email.</p></div>
              <Switch id="briefing-bell" checked={d.bell} onCheckedChange={(v) => setD({ ...d, bell: v })} aria-label="Bell notification for briefings" />
            </div>
          </>
        )}
        <div className="flex items-center gap-3">
          <Button onClick={() => save.mutate()} disabled={!dirty || save.isPending}>{save.isPending ? <Loader2 className="animate-spin" /> : dirty ? null : <Check />} {dirty ? "Save briefing settings" : "Saved"}</Button>
          {dirty && <Button variant="ghost" onClick={() => setD({ ...p })}>Discard</Button>}
        </div>
      </div>
    </SectionCard>
  );
}

function AlertSettings() {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const q = useAlertsQuery();
  const data = q.data;
  const typesOf = (c: NonNullable<typeof data>["config"]) => Object.fromEntries(Object.entries(c.types).map(([k, v]) => [k, Object.fromEntries(Object.entries(v).map(([a, b]) => [a, typeof b === "number" ? String(b) : b]))])) as Record<string, Record<string, number | boolean | string>>;
  const [types, setTypes] = useState<Record<string, Record<string, number | boolean | string>>>(() => (data ? typesOf(data.config) : {}));
  const [cooldown, setCooldown] = useState(() => String(data?.config.cooldown_hours ?? 72));
  useEffect(() => {
    if (!data) return;
    setTypes(typesOf(data.config));
    setCooldown(String(data.config.cooldown_hours));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);
  const canEdit = !!data?.can_edit;
  const problems = useMemo(() => {
    const out: Record<string, string> = {};
    if (!data) return out;
    const cd = Number(cooldown);
    if (!Number.isInteger(cd) || cd < data.cooldown.min || cd > data.cooldown.max) out.cooldown = `A whole number of hours from ${data.cooldown.min} to ${data.cooldown.max}`;
    for (const spec of data.specs) for (const p of spec.params) {
      const n = Number(types[spec.type]?.[p.key]);
      if (!Number.isInteger(n) || n < p.min || n > p.max) out[`${spec.type}.${p.key}`] = `A whole number of ${p.unit} from ${p.min} to ${p.max}`;
    }
    return out;
  }, [data, types, cooldown]);
  const dirty = useMemo(() => {
    if (!data) return false;
    if (Number(cooldown) !== data.config.cooldown_hours) return true;
    return data.specs.some((s) => {
      const cur = data.config.types[s.type]!;
      const t = types[s.type] ?? {};
      return t.enabled !== cur.enabled || s.params.some((p) => Number(t[p.key]) !== cur[p.key]);
    });
  }, [data, types, cooldown]);
  const save = useMutation({
    mutationFn: () => proactiveApi.saveAlertSettings({
      cooldown_hours: Number(cooldown), revision: data!.config.exists ? data!.config.revision : undefined,
      types: Object.fromEntries(data!.specs.map((s) => [s.type, { enabled: !!types[s.type]?.enabled, ...Object.fromEntries(s.params.map((p) => [p.key, Number(types[s.type]?.[p.key])])) }])),
    }),
    onSuccess: () => { toast.success("Alert settings saved"); void qc.invalidateQueries({ queryKey: ["copilot", workspaceId] }); },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not save"),
  });
  if (q.isPending) return <SectionCard title="Alerts and opportunities"><div aria-busy="true" className="space-y-3"><Skeleton className="h-14 w-full" /><Skeleton className="h-14 w-full" /><Skeleton className="h-14 w-full" /></div></SectionCard>;
  if (q.isError || !data) return <Alert variant="destructive"><AlertTitle>Could not load the alert settings</AlertTitle><AlertDescription>Try again in a moment.</AlertDescription></Alert>;
  return (
    <SectionCard title="Alerts and opportunities" description="What Pluto watches for the whole workspace. Rates need at least 5 people in both periods before they can raise an alert, and under 20 an alert says it is only directional. An alert never acts: it links to the screen that fixes it.">
      <div className="space-y-5" data-testid="alert-settings">
        {!canEdit && <Alert><AlertTitle>Only owners and admins can change these settings</AlertTitle><AlertDescription>You can see what the workspace watches.</AlertDescription></Alert>}
        <ul className="divide-y">
          {data.specs.map((s) => {
            const t = types[s.type] ?? {};
            const on = !!t.enabled;
            return (
              <li key={s.type} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0">
                <div className="min-w-0 flex-[1_1_16rem]">
                  <Label htmlFor={`alert-${s.type}`} className="text-sm font-medium">{s.label}</Label>
                  <p className="mt-0.5 text-xs text-muted-foreground">{s.description}</p>
                  {s.params.map((p) => (
                    <div key={p.key} className="mt-2 flex flex-wrap items-center gap-2">
                      <Label htmlFor={`alert-${s.type}-${p.key}`} className="text-xs text-muted-foreground">{p.label}</Label>
                      <Input id={`alert-${s.type}-${p.key}`} type="number" inputMode="numeric" min={p.min} max={p.max} className="h-8 w-20" disabled={!canEdit || !on} value={String(t[p.key] ?? "")} aria-invalid={!!problems[`${s.type}.${p.key}`]}
                        onChange={(e) => setTypes((x) => ({ ...x, [s.type]: { ...(x[s.type] ?? {}), [p.key]: e.target.value } }))} />
                      <span className="text-xs text-muted-foreground">{p.unit}</span>
                      {problems[`${s.type}.${p.key}`] && <span role="alert" className="text-xs text-destructive">{problems[`${s.type}.${p.key}`]}</span>}
                    </div>
                  ))}
                </div>
                <Switch id={`alert-${s.type}`} checked={on} disabled={!canEdit} aria-label={`${s.label} on or off`} onCheckedChange={(v) => setTypes((x) => ({ ...x, [s.type]: { ...(x[s.type] ?? {}), enabled: v } }))} />
              </li>
            );
          })}
        </ul>
        <div className="space-y-1.5">
          <Label htmlFor="alert-cooldown">Do not ring the bell again for the same alert for</Label>
          <div className="flex items-center gap-2">
            <Input id="alert-cooldown" type="number" inputMode="numeric" min={data.cooldown.min} max={data.cooldown.max} className="h-9 w-24" value={cooldown} disabled={!canEdit} onChange={(e) => setCooldown(e.target.value)} aria-invalid={!!problems.cooldown} />
            <span className="text-sm text-muted-foreground">hours</span>
          </div>
          <p className={problems.cooldown ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>{problems.cooldown ?? "The alert stays in Needs you while it holds. Only the bell waits."}</p>
        </div>
        {canEdit && (
          <div className="flex items-center gap-3">
            <Button onClick={() => save.mutate()} disabled={!dirty || save.isPending || Object.keys(problems).length > 0}>{save.isPending ? <Loader2 className="animate-spin" /> : dirty ? null : <Check />} {dirty ? "Save alert settings" : "Saved"}</Button>
          </div>
        )}
      </div>
    </SectionCard>
  );
}

function InterviewData() {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const q = useInterviewQuery();
  const [open, setOpen] = useState(false);
  const iv = q.data?.interview ?? null;
  const wipe = useMutation({
    mutationFn: () => proactiveApi.deleteAllInterviews(),
    onSuccess: (r) => { toast.success(r.deleted ? "Your interview answers are deleted" : "There was nothing to delete"); void qc.invalidateQueries({ queryKey: ["copilot", workspaceId, "interview"] }); },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not delete"),
  });
  return (
    <SectionCard title="Your interview answers" description="What you wrote in the Set me up interview, kept as plain text for you only. The draft SOP and the proposals it made are yours and stay when you delete the answers.">
      <div className="flex flex-wrap items-center justify-between gap-3" data-testid="interview-data">
        <p className="text-sm text-muted-foreground">{q.isPending ? "Checking..." : iv ? `${iv.progress.answered} of ${iv.progress.total} questions answered, ${iv.status === "finished" ? "finished" : "in progress"}.` : "You have no interview answers stored."}</p>
        <Button variant="outline" onClick={() => setOpen(true)} disabled={!iv || wipe.isPending}>{wipe.isPending ? <Loader2 className="animate-spin" /> : <Trash2 />} Delete my interview answers</Button>
      </div>
      <ConfirmDialog open={open} onOpenChange={setOpen} title="Delete your interview answers?" description="Your answers are removed for good. The SOP draft and the proposals already made stay where they are." confirmLabel="Delete the answers" destructive onConfirm={async () => { await wipe.mutateAsync(); setOpen(false); }} />
    </SectionCard>
  );
}

export function ProactiveSettings() {
  return (
    <div className="space-y-6" data-testid="proactive-settings">
      <div>
        <h3 className="text-lg font-semibold">Looking ahead</h3>
        <p className="mt-1 text-sm text-muted-foreground">Briefings, alerts and the setup interview. They only tell you what needs you and prepare drafts: they never send, start or change a limit.</p>
      </div>
      <BriefingPrefs />
      <AlertSettings />
      <InterviewData />
    </div>
  );
}
