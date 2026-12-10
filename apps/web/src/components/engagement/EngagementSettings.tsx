"use client";

/**
 * The Settings tab of Engagement: four cards in one column, in the order a person thinks (how many and when, what to comment on, how
 * comments sound, where authors are saved). All controls edit a draft form; saving is the page's sticky bar, turning it on or off is
 * the status strip. Same fields, ranges and strategy templates as before.
 */
import { useState } from "react";
import { CheckCircle2, ChevronDown, Copy, Loader2, Plus } from "lucide-react";
import { clsx } from "clsx";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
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
import { COMMENT_STRATEGY_PRESETS, daysOfWeek, findMatchingPresetId, normalizePromptForMatch, timeOptions, timezones, type WorkingHours } from "@/constants/commentStrategyPresets";
import { DAILY_LIMIT, type FeedForm } from "@/lib/engagement";
import { SharedKeywordsCard } from "@/components/keywords/SharedKeywordsCard";
import type { LeadSheet } from "@plutomis/shared-types";

interface Props {
  form: FeedForm;
  onChange: (patch: Partial<FeedForm>) => void;
  leadSheets: LeadSheet[];
  /** The lead sheet saved for this account no longer exists. */
  sheetGone?: boolean;
  onCreateSheet: () => void;
  creatingSheet: boolean;
  /** Comments used today and the account's remaining shared budget, when known (the account has settings). */
  commentsToday?: number | null;
  budgetRemaining?: number | null;
}

export function EngagementSettings({ form, onChange, leadSheets, sheetGone, onCreateSheet, creatingSheet, commentsToday, budgetRemaining }: Props) {
  const [pendingPreset, setPendingPreset] = useState<string | null>(null);
  const activePresetId = findMatchingPresetId(form.ai_prompt);
  const [galleryId, setGalleryId] = useState<string>(activePresetId || COMMENT_STRATEGY_PRESETS[0].id);
  const selectedPreset = COMMENT_STRATEGY_PRESETS.find((p) => p.id === galleryId);
  const promptMatchesSelected = !!selectedPreset && normalizePromptForMatch(form.ai_prompt) === normalizePromptForMatch(selectedPreset.prompt);

  const setDay = (day: keyof WorkingHours, field: "active" | "from" | "to", value: boolean | string) =>
    onChange({ working_hours: { ...form.working_hours, [day]: { ...form.working_hours[day], [field]: value } } });
  const copyDayToActive = (templateId: keyof WorkingHours) => {
    const t = form.working_hours[templateId];
    const next: WorkingHours = { ...form.working_hours };
    for (const d of Object.keys(next) as (keyof WorkingHours)[]) if (next[d].active) next[d] = { ...next[d], from: t.from, to: t.to };
    onChange({ working_hours: next });
  };
  const applyPreset = (id: string) => {
    const preset = COMMENT_STRATEGY_PRESETS.find((p) => p.id === id);
    if (!preset) return;
    if (normalizePromptForMatch(form.ai_prompt) === normalizePromptForMatch(preset.prompt)) {
      setGalleryId(id);
      return;
    }
    setPendingPreset(id);
  };
  const tzOptions = timezones.some((t) => t.value === form.schedule_timezone) ? timezones : [{ value: form.schedule_timezone, label: form.schedule_timezone }, ...timezones];

  return (
    <div className="w-full max-w-3xl space-y-5">
      {/* 1. How many and when */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">How many and when</CardTitle>
          <CardDescription>Each comment also likes the post. Counts reset at 00:00 UTC.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="space-y-3">
            <div className="flex items-baseline justify-between">
              <Label htmlFor="eng-limit">Comments per day</Label>
              <span className="text-2xl font-semibold tabular-nums text-primary" aria-live="polite">
                {form.daily_interaction_limit}
              </span>
            </div>
            <Slider id="eng-limit" min={DAILY_LIMIT.min} max={DAILY_LIMIT.max} step={1} value={[form.daily_interaction_limit]} onValueChange={([v]) => onChange({ daily_interaction_limit: v })} aria-label="Comments per day" />
            <div className="flex justify-between text-xs text-muted-foreground tabular-nums">
              <span>{DAILY_LIMIT.min}</span>
              <span>{DAILY_LIMIT.max}</span>
            </div>
            {typeof budgetRemaining === "number" && (
              <p className="text-sm text-muted-foreground">
                The LinkedIn account's daily budget is shared with messages: {budgetRemaining} left today
                {typeof commentsToday === "number" ? `, ${commentsToday} comments used so far.` : "."}
              </p>
            )}
          </div>

          <div className="space-y-2">
            <Label htmlFor="eng-tz">Time zone</Label>
            <Select value={form.schedule_timezone} onValueChange={(v) => onChange({ schedule_timezone: v })}>
              <SelectTrigger id="eng-tz" className="w-full max-w-sm">
                <SelectValue placeholder="Choose a time zone" />
              </SelectTrigger>
              <SelectContent className="max-h-60">
                {tzOptions.map((tz) => (
                  <SelectItem key={tz.value} value={tz.value}>
                    {tz.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <fieldset className="space-y-1">
            <legend className="mb-2 flex w-full items-center justify-between text-sm font-medium">
              <span>Working hours</span>
              <span className="text-xs font-normal text-muted-foreground">{daysOfWeek.filter((d) => form.working_hours[d.id].active).length} days on</span>
            </legend>
            {daysOfWeek.map((day) => {
              const d = form.working_hours[day.id];
              return (
                <div key={day.id} className="flex flex-wrap items-center gap-2 rounded-md px-2 py-1.5 hover:bg-muted/40">
                  <Switch checked={d.active} onCheckedChange={(v) => setDay(day.id, "active", v)} aria-label={`${day.label} on`} />
                  <span className={clsx("w-24 text-sm font-medium", !d.active && "text-muted-foreground")}>{day.label}</span>
                  {d.active ? (
                    <div className="flex items-center gap-1.5">
                      <TimeSelect value={d.from} label={`${day.label} from`} onChange={(v) => setDay(day.id, "from", v)} />
                      <span className="text-sm text-muted-foreground">to</span>
                      <TimeSelect value={d.to} label={`${day.label} to`} onChange={(v) => setDay(day.id, "to", v)} />
                      <Button type="button" variant="ghost" size="icon" className="size-8" aria-label={`Use ${day.label}'s hours for every day that is on`} title={`Use ${day.label}'s hours for every day that is on`} onClick={() => copyDayToActive(day.id)}>
                        <Copy className="size-3.5" />
                      </Button>
                    </div>
                  ) : (
                    <span className="text-sm text-muted-foreground">Off</span>
                  )}
                </div>
              );
            })}
          </fieldset>
        </CardContent>
      </Card>

      {/* 2. What to comment on: the one shared keyword list, then this account's likes and comments ranges */}
      <SharedKeywordsCard source="engagement" title="Keywords to comment on" description="Engagement only comments on posts that mention one of these. It is one list for the whole workspace: Trends and your posts use the same one, so changing it here changes it there. With no keywords, every post in your feed counts." />
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Post size</CardTitle>
          <CardDescription>Only posts whose likes and comments are inside these ranges. These belong to this account.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid gap-5 sm:grid-cols-2">
            <RangeFields
              title="Likes on the post"
              help="Only posts with at least this many likes, and at most the maximum if you set one."
              idPrefix="eng-likes"
              min={form.min_likes}
              max={form.max_likes}
              onMin={(v) => onChange({ min_likes: v })}
              onMax={(v) => onChange({ max_likes: v })}
            />
            <RangeFields
              title="Comments on the post"
              help="Only posts that already have this many comments. Leave the maximum empty for no limit."
              idPrefix="eng-comments"
              min={form.min_comments}
              max={form.max_comments}
              onMin={(v) => onChange({ min_comments: v })}
              onMax={(v) => onChange({ max_comments: v })}
            />
          </div>
        </CardContent>
      </Card>

      {/* 3. How comments sound */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex flex-wrap items-center gap-2 text-base">
            How comments sound
            {activePresetId ? <Badge variant="secondary">{COMMENT_STRATEGY_PRESETS.find((p) => p.id === activePresetId)?.title}</Badge> : <Badge variant="outline">Custom prompt</Badge>}
          </CardTitle>
          <CardDescription>Pick a style. Comments are written in this voice and posted automatically.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div role="radiogroup" aria-label="Comment style" className="grid gap-2 sm:grid-cols-2">
            {COMMENT_STRATEGY_PRESETS.map((preset) => {
              const active = activePresetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => applyPreset(preset.id)}
                  className={clsx("rounded-lg border p-3 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", active ? "border-primary bg-primary/5 ring-1 ring-primary/30" : "border-border")}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-sm font-medium leading-tight">{preset.title}</span>
                    {active && <CheckCircle2 className="size-4 shrink-0 text-primary" aria-hidden />}
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{preset.engagementLine}</p>
                </button>
              );
            })}
          </div>
          <Collapsible>
            <CollapsibleTrigger asChild>
              <Button variant="outline" type="button" className="w-full justify-between">
                Advanced: system prompt
                <ChevronDown className="size-4 opacity-60" />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="space-y-2 pt-3">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="eng-prompt">System prompt</Label>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground tabular-nums">{(form.ai_prompt || "").length} characters</span>
                  <Button type="button" variant="secondary" size="sm" disabled={promptMatchesSelected || !selectedPreset} onClick={() => selectedPreset && onChange({ ai_prompt: selectedPreset.prompt })}>
                    Reset to template
                  </Button>
                </div>
              </div>
              <Textarea id="eng-prompt" value={form.ai_prompt} onChange={(e) => onChange({ ai_prompt: e.target.value })} className="min-h-[9rem] font-mono text-xs leading-relaxed" placeholder="Define the AI's persona..." />
            </CollapsibleContent>
          </Collapsible>

          <div className="flex items-start justify-between gap-4 rounded-lg border bg-muted/30 p-4" data-testid="eng-tag-author">
            <div className="space-y-0.5">
              <Label htmlFor="eng-tag-author" className="text-sm font-medium">Tag the post author</Label>
              <p className="text-sm text-muted-foreground">
                Each comment starts with a mention of the person who wrote the post, so LinkedIn notifies them. Company pages are never tagged.
              </p>
            </div>
            <Switch id="eng-tag-author" checked={form.tag_author} onCheckedChange={(v) => onChange({ tag_author: v })} />
          </div>
        </CardContent>
      </Card>

      {/* 4. Save authors as leads */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Save authors as leads (optional)</CardTitle>
          <CardDescription>Choose a lead sheet and the authors of posts you comment on are added to it automatically.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {sheetGone && (
            <Alert className="border-amber-300 bg-amber-50" data-testid="engagement-sheet-gone">
              <AlertDescription className="text-amber-900">
                <strong>The lead sheet saved here was deleted.</strong> Authors cannot be added to it. Saving other changes still works and
                leaves this setting as it is. Choose another lead sheet, or choose Do not save authors.
              </AlertDescription>
            </Alert>
          )}
          <Label htmlFor="eng-sheet">Lead sheet</Label>
          <div className="flex gap-2">
            <Select value={sheetGone ? "" : form.lead_sheet_id || "none"} onValueChange={(v) => onChange({ lead_sheet_id: v === "none" ? "" : v })}>
              <SelectTrigger id="eng-sheet" className="flex-1">
                <SelectValue placeholder="Choose a lead sheet" />
              </SelectTrigger>
              <SelectContent className="max-h-60">
                <SelectItem value="none">Do not save authors</SelectItem>
                {leadSheets.map((sheet) => (
                  <SelectItem key={sheet.id} value={sheet.id}>
                    {sheet.name} ({(sheet as any).lead_count || 0})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button type="button" variant="outline" onClick={onCreateSheet} disabled={creatingSheet} className="shrink-0 gap-1.5">
              {creatingSheet ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
              Create sheet
            </Button>
          </div>
          {form.lead_sheet_id && !sheetGone && <p className="text-sm text-muted-foreground">Authors of posts you comment on are saved to this sheet.</p>}
        </CardContent>
      </Card>

      <AlertDialog open={!!pendingPreset} onOpenChange={(open) => { if (!open) setPendingPreset(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Apply this comment style?</AlertDialogTitle>
            <AlertDialogDescription>This replaces the current system prompt with the template. Save changes afterward to keep it.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const preset = COMMENT_STRATEGY_PRESETS.find((p) => p.id === pendingPreset);
                if (preset) {
                  onChange({ ai_prompt: preset.prompt });
                  setGalleryId(preset.id);
                }
                setPendingPreset(null);
              }}
            >
              Apply template
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function TimeSelect({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="h-9 w-[5.5rem]" aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent className="max-h-48">
        {timeOptions.map((t) => (
          <SelectItem key={t.value} value={t.value}>
            {t.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function RangeFields({ title, help, idPrefix, min, max, onMin, onMax }: { title: string; help: string; idPrefix: string; min: number; max?: number; onMin: (v: number) => void; onMax: (v: number | undefined) => void }) {
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">{title}</legend>
      <p className="text-xs text-muted-foreground">{help}</p>
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <Label htmlFor={`${idPrefix}-min`} className="text-xs text-muted-foreground">
            At least
          </Label>
          <Input id={`${idPrefix}-min`} type="number" min={0} value={min ?? ""} onChange={(e) => onMin(Number(e.target.value))} />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${idPrefix}-max`} className="text-xs text-muted-foreground">
            At most (optional)
          </Label>
          <Input id={`${idPrefix}-max`} type="number" min={0} placeholder="No limit" value={max ?? ""} onChange={(e) => onMax(e.target.value ? Number(e.target.value) : undefined)} />
        </div>
      </div>
    </fieldset>
  );
}
