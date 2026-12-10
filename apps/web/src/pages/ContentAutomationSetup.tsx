"use client";

/**
 * Content Automation setup: the one place that says what the suite targets.
 * One keyword set (the Trend monitor and Auto comments both follow it), the
 * ICP, the Brand Voice (posts and, optionally, comments), and the schedule and
 * limits. Saving writes through to the existing engines.
 *
 * Keywords, the ICP and the voice are the shared Business Profile (Settings > Business profile): this page reads them from there and saves them back
 * (the profile is the source of truth, see the api-server's services/business-profile/legacy-sync.ts). The page is built from the shared setup kit
 * (components/setup-kit), the pieces that make this page what it is.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { formatDistanceToNow } from "date-fns";
import { toast } from "sonner";
import { AlertTriangle } from "lucide-react";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import {
  ContentAutomationApiError,
  getContentAutomation,
  saveContentAutomation,
  type ContentAutomationForm,
  type ContentAutomationState,
  type SyncReport,
} from "@/lib/api/content-automation-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PageLoader } from "@/components/PageLoader";
import { ChipInput, Field, Section, SetupSaveBar, UsesProfileCard, WhereUsed, type WhereUsedEntry } from "@/components/setup-kit";
import { useStickyRails } from "@/components/ds/useStickyRails";
import { cn } from "@/lib/utils";
import { keywordsOutOfSync } from "@/lib/content-automation-sync";
import { LIMITS, clampLimit } from "@plutomis/shared-constants";

// Comments per day: range from the shared registry, the same one the server enforces.
const COMMENT_LIMIT_KEY = "content.daily_comment_limit" as const;
const COMMENT_LIMIT = LIMITS[COMMENT_LIMIT_KEY];

const TONES = ["professional", "casual", "authoritative", "friendly", "humorous", "bold"];
const POST_STYLES = ["conversational", "storytelling", "data_driven", "educational", "provocative"];
const DAYS = [
  { n: 1, label: "Mon" }, { n: 2, label: "Tue" }, { n: 3, label: "Wed" }, { n: 4, label: "Thu" },
  { n: 5, label: "Fri" }, { n: 6, label: "Sat" }, { n: 7, label: "Sun" },
];
const label = (s: string) => s.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

const WARNINGS: Record<string, string> = {
  no_active_linkedin_account: "Engagement is on, but no active LinkedIn account was found to run it. Connect one under LinkedIn Accounts.",
  monitor_run_not_queued: "Saved, but the first trend scan could not be queued. It will run at the next scheduled time.",
};

function timezones(current: string): string[] {
  let list: string[] = [];
  try {
    list = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  } catch {
    list = [];
  }
  if (list.length === 0) list = ["UTC", "America/New_York", "America/Los_Angeles", "Europe/London", "Europe/Berlin", "Asia/Kolkata", "Asia/Singapore", "Australia/Sydney"];
  if (!list.includes("UTC")) list = ["UTC", ...list];
  return list.includes(current) ? list : [current, ...list];
}

const toForm = (s: ContentAutomationState): ContentAutomationForm => ({ ...s.settings, voice: s.voice });

export default function ContentAutomationSetupPage() {
  const { workspaceId } = useWorkspace();
  // "Where this is used" stays in view beside the long form
  useStickyRails();
  const [state, setState] = useState<ContentAutomationState | null>(null);
  const [form, setForm] = useState<ContentAutomationForm | null>(null);
  const [error, setError] = useState<{ message: string; code: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    if (!workspaceId) return;
    try {
      const s = await getContentAutomation(workspaceId);
      setState(s);
      setForm(toForm(s));
      setError(null);
    } catch (err) {
      const e = err as ContentAutomationApiError;
      setError({ message: e.message, code: e.code ?? "error" });
    }
  }, [workspaceId]);

  useEffect(() => { load(); }, [load]);

  const set = (patch: Partial<ContentAutomationForm>) => setForm((f) => (f ? { ...f, ...patch } : f));
  const setVoice = (patch: Partial<ContentAutomationForm["voice"]>) => setForm((f) => (f ? { ...f, voice: { ...f.voice, ...patch } } : f));
  const setSchedule = (patch: Partial<ContentAutomationForm["schedule"]>) => setForm((f) => (f ? { ...f, schedule: { ...f.schedule, ...patch } } : f));

  const dirty = useMemo(
    () => !!state && !!form && (!state.exists || JSON.stringify(form) !== JSON.stringify(toForm(state))),
    [state, form],
  );
  // A trend monitor or feed row that follows a different list of keywords than the saved one: saving brings them together,
  // so Save is available for that too (the page used to say "Save to bring them together" next to a disabled Save).
  const outOfSync = !!state && keywordsOutOfSync(state);
  const zones = useMemo(() => timezones(form?.schedule.timezone ?? "UTC"), [form?.schedule.timezone]);

  const handleSave = async () => {
    if (!workspaceId || !form) return;
    setSaving(true);
    try {
      const { report, ...next } = await saveContentAutomation(workspaceId, form);
      setState(next);
      setForm(toForm(next));
      const r: SyncReport = report;
      const lines = [
        r.monitor && `Trend monitor "${r.monitor.name}" now follows your keywords.`,
        r.feed.updated > 0 && `Engagement updated on ${r.feed.updated} account${r.feed.updated === 1 ? "" : "s"}.`,
        r.feed.created > 0 && "Engagement set up on your LinkedIn account.",
      ].filter(Boolean) as string[];
      toast.success("Saved", { description: lines.join(" ") || undefined });
      r.warnings.forEach((w) => toast.warning(WARNINGS[w] ?? w));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save");
    } finally {
      setSaving(false);
    }
  };

  if (error) {
    return (
      <div className="mx-auto w-full max-w-3xl p-6">
        <div role="alert" className="space-y-3 rounded-xl border border-red-500/30 bg-red-500/5 p-5 text-sm">
          <p className="flex items-center gap-2 font-medium text-red-700 dark:text-red-300">
            <AlertTriangle className="size-4" /> Could not load Content Automation
          </p>
          <p className="text-muted-foreground">{error.message}</p>
          <Button size="sm" variant="outline" onClick={load}>Try again</Button>
        </div>
      </div>
    );
  }
  if (!state || !form) return <PageLoader label="Loading settings..." />;

  const today = new Date().toISOString().slice(0, 10);
  const ended = !!form.run_until && form.run_until < today;

  const whereUsed: WhereUsedEntry[] = [
    {
      id: "trends",
      name: "Trends",
      href: "/trends",
      hrefLabel: "Open Trends",
      children: state.targets.monitor ? (
        <>
          <p className="text-xs text-muted-foreground">
            {state.targets.monitor.name} · {state.targets.monitor.enabled ? "on" : "off"}
            {state.targets.monitor.will_adopt && " · will be linked to this setup when you save"}
          </p>
          <CountLine count={state.targets.monitor.keyword_count} />
          {state.targets.monitor.last_error && !state.targets.monitor.last_error.startsWith("below min_item_count") && (
            <p className="text-xs text-red-600 dark:text-red-400">Last run failed: {state.targets.monitor.last_error}</p>
          )}
          {state.targets.monitor.last_run_at && (
            <p className="text-xs text-muted-foreground">Last run {formatDistanceToNow(new Date(state.targets.monitor.last_run_at), { addSuffix: true })}</p>
          )}
        </>
      ) : (
        <p className="text-xs text-muted-foreground">No monitor yet. One is created when you save with Trends on.</p>
      ),
    },
    {
      id: "feed",
      name: "Auto comments",
      href: "/feed-automation",
      hrefLabel: "Open Auto comments",
      children:
        state.targets.feed.length > 0 ? (
          state.targets.feed.map((f) => (
            <div key={f.id}>
              <p className="text-xs text-muted-foreground">{f.account_name ?? "LinkedIn account"} · {f.is_active ? "on" : "off"}</p>
              <CountLine count={f.keyword_count} />
            </div>
          ))
        ) : (
          <p className="text-xs text-muted-foreground">
            {state.targets.accounts_available.length > 0
              ? "Not set up yet. Turn on Auto comments and save: it is set up on your first active LinkedIn account."
              : "No active LinkedIn account. Connect one to use Auto comments."}
          </p>
        ),
    },
    {
      id: "posts",
      name: "Posts",
      href: "/posts",
      hrefLabel: "Open Posts",
      lines: ["Drafts made from trends use your Brand Voice and wait in Posts for review."],
    },
  ];

  return (
    <div className="mx-auto grid w-full max-w-5xl gap-6 px-6 pt-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="space-y-5">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
          <p className="text-sm text-muted-foreground">
            Say it once. Trends, posts and Auto comments all use the same keywords and the same voice.
          </p>
        </div>

        <UsesProfileCard consumer="content_automation" />

        {state.imported && !state.exists && (
          <div className="rounded-xl border border-blue-500/30 bg-blue-500/5 px-4 py-3 text-sm text-blue-800 dark:text-blue-200">
            We filled this in from your shared keyword list. Review it, then save.
          </div>
        )}

        <Section title="Keywords" hint="The one list. Trends watch for these, and Auto comments reply on posts that mention them. You can also edit it on the Trends and Auto comments pages: it is the same list.">
          <ChipInput
            ariaLabel="Keywords"
            values={form.keywords}
            onChange={(keywords) => set({ keywords })}
            placeholder="Type a keyword and press Enter, e.g. AI SDR, outbound sales"
          />
          <p className="text-xs text-muted-foreground">{form.keywords.length} keyword{form.keywords.length === 1 ? "" : "s"}. Paste a comma separated list to add several.</p>
        </Section>

        <Section title="Who you want to reach" hint="Your ideal customer. It shapes how comments are written. If your ICP changes, update it here.">
          <Field id="icp-summary" label="In a sentence or two">
            <Textarea
              id="icp-summary"
              rows={3}
              value={form.icp.summary}
              onChange={(e) => set({ icp: { ...form.icp, summary: e.target.value } })}
              placeholder="e.g. Heads of sales at 50 to 200 person B2B SaaS companies who are scaling outbound"
              className="resize-none text-sm"
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Job titles">
              <ChipInput ariaLabel="Job titles" values={form.icp.titles} onChange={(titles) => set({ icp: { ...form.icp, titles } })} placeholder="VP Sales, Founder" max={30} maxLength={120} />
            </Field>
            <Field label="Industries">
              <ChipInput ariaLabel="Industries" values={form.icp.industries} onChange={(industries) => set({ icp: { ...form.icp, industries } })} placeholder="SaaS, Fintech" max={30} maxLength={120} />
            </Field>
          </div>
        </Section>

        <Section title="Brand voice" hint="How you sound. Used for the posts made from trends, and for comments if you leave the switch on.">
          <Field id="voice-prompt" label="Describe your voice">
            <Textarea
              id="voice-prompt"
              rows={3}
              value={form.voice.voice_prompt}
              onChange={(e) => setVoice({ voice_prompt: e.target.value })}
              placeholder="e.g. Dry, specific, founder to founder. Short sentences. Real numbers over adjectives."
              className="resize-none text-sm"
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Tone">
              <Select value={form.voice.voice_tone} onValueChange={(v) => setVoice({ voice_tone: v })}>
                <SelectTrigger className="h-9 text-sm"><SelectValue /></SelectTrigger>
                <SelectContent>{TONES.map((t) => <SelectItem key={t} value={t}>{label(t)}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
            <Field label="Post style">
              <Select value={form.voice.post_style} onValueChange={(v) => setVoice({ post_style: v })}>
                <SelectTrigger className="h-9 text-sm"><SelectValue /></SelectTrigger>
                <SelectContent>{POST_STYLES.map((t) => <SelectItem key={t} value={t}>{label(t)}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
            <Field id="voice-audience" label="Writing for">
              <Input id="voice-audience" value={form.voice.voice_audience} onChange={(e) => setVoice({ voice_audience: e.target.value })} placeholder="B2B founders" className="h-9 text-sm" />
            </Field>
          </div>
          <Field id="voice-forbidden" label="Words and phrases to avoid">
            <Input id="voice-forbidden" value={form.voice.forbidden_words} onChange={(e) => setVoice({ forbidden_words: e.target.value })} placeholder="synergy, leverage, game-changer" className="h-9 text-sm" />
          </Field>
          <div className="flex items-start justify-between gap-4 rounded-lg bg-muted/40 px-3.5 py-3">
            <div className="space-y-0.5">
              <Label htmlFor="comments-voice" className="text-sm">Use this voice for comments too</Label>
              <p className="text-xs text-muted-foreground">Replaces the comment prompt of Auto comments with one built from the voice and ICP above.</p>
            </div>
            <Switch id="comments-voice" checked={form.comments_use_voice} onCheckedChange={(v) => set({ comments_use_voice: v })} />
          </div>
        </Section>

        <Section title="Schedule and limits" hint="When Auto comments may run, and how much. Lower limits are safer for your LinkedIn account.">
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Days</Label>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Active days">
              {DAYS.map((d) => {
                const on = form.schedule.days.includes(d.n);
                return (
                  <button
                    key={d.n}
                    type="button"
                    aria-pressed={on}
                    onClick={() => {
                      const days = on ? form.schedule.days.filter((x) => x !== d.n) : [...form.schedule.days, d.n].sort();
                      if (days.length > 0) setSchedule({ days });
                    }}
                    className={cn(
                      "rounded-md border px-3 py-1.5 text-sm font-medium transition-colors",
                      on ? "border-foreground bg-foreground text-background" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                    )}
                  >
                    {d.label}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field id="hours-from" label="From">
              <Input id="hours-from" type="time" value={form.schedule.from} onChange={(e) => setSchedule({ from: e.target.value })} className="h-9 text-sm" />
            </Field>
            <Field id="hours-to" label="Until">
              <Input id="hours-to" type="time" value={form.schedule.to} onChange={(e) => setSchedule({ to: e.target.value })} className="h-9 text-sm" />
            </Field>
            <Field label="Timezone">
              <Select value={form.schedule.timezone} onValueChange={(v) => setSchedule({ timezone: v })}>
                <SelectTrigger className="h-9 text-sm"><SelectValue /></SelectTrigger>
                <SelectContent className="max-h-72">{zones.map((z) => <SelectItem key={z} value={z}>{z}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="daily-limit" label="Comments per day, per account">
              <Input
                id="daily-limit"
                type="number"
                min={COMMENT_LIMIT.min}
                max={COMMENT_LIMIT.max}
                value={form.daily_comment_limit}
                onChange={(e) => set({ daily_comment_limit: clampLimit(COMMENT_LIMIT_KEY, Number(e.target.value) || COMMENT_LIMIT.min) })}
                className="h-9 text-sm"
              />
            </Field>
            <Field id="run-until" label="Stop engagement after (optional)">
              <div className="flex gap-2">
                <Input id="run-until" type="date" min={today} value={form.run_until ?? ""} onChange={(e) => set({ run_until: e.target.value || null })} className="h-9 text-sm" />
                {form.run_until && <Button type="button" variant="ghost" size="sm" onClick={() => set({ run_until: null })}>Clear</Button>}
              </div>
              {ended && <p className="text-xs text-amber-600 dark:text-amber-400">This date has passed, so scheduled engagement is paused.</p>}
            </Field>
          </div>
        </Section>

        <Section title="What runs" hint="Turn each part on or off. Trends and posts never publish without you: drafts wait in Posts for your review.">
          <div className="space-y-3">
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-0.5">
                <Label htmlFor="eng-trends" className="text-sm">Trends</Label>
                <p className="text-xs text-muted-foreground">Scan news and feeds for your keywords twice a day.</p>
              </div>
              <Switch id="eng-trends" checked={form.engines.trends} onCheckedChange={(v) => set({ engines: { ...form.engines, trends: v } })} />
            </div>
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-0.5">
                <Label htmlFor="eng-engagement" className="text-sm">Auto comments</Label>
                <p className="text-xs text-muted-foreground">
                  Like and comment on matching posts in your feed. <span className="font-medium text-foreground/80">Comments are posted automatically</span> within your hours and daily limit.
                </p>
              </div>
              <Switch id="eng-engagement" checked={form.engines.engagement} onCheckedChange={(v) => set({ engines: { ...form.engines, engagement: v } })} />
            </div>
          </div>
        </Section>
      </div>

      <WhereUsed entries={whereUsed} className="lg:sticky lg:top-6 lg:max-h-[calc(100svh-3rem)] lg:self-start lg:overflow-y-auto" />

      {/* The save bar is pinned over this column (position: sticky does not work in the shell, the document scrolls) */}
      <div className="lg:col-span-2">
        <SetupSaveBar
          alwaysShow
          dirty={dirty || outOfSync}
          saving={saving}
          onSave={handleSave}
          message={dirty ? (state.exists ? "You have unsaved changes." : "Not saved yet.") : "Your trend monitor or engagement follows a different keyword list. Save to bring them together."}
          saveLabel="Save and apply"
        />
      </div>
    </div>
  );
}

function CountLine({ count }: { count: number }) {
  return (
    <p className="text-xs text-muted-foreground">
      Uses the shared list ({count} keyword{count === 1 ? "" : "s"})
    </p>
  );
}
