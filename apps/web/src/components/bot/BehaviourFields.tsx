/**
 * Behaviour: who the bot is and how it talks. Persona, instructions, goal, tone, languages, working hours, reply delay,
 * how many replies per lead, qualification questions and the disclosure line. Used by the workspace Bot page and the
 * campaign Bot tab.
 */
import { Link } from "react-router-dom";
import { InfoIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type { ConfigResponse, Effective, QualificationQuestion, WorkingHours } from "@/lib/api/bot-api";
import { DAYS, DAY_LABEL, GOAL_OPTIONS, LANGUAGE_OPTIONS, TONE_OPTIONS, defaultWorkingHours, describeHours } from "@/lib/bot";
import { FieldBlock, Section, SourceChip } from "./BotBits";
import { Muted, NumberInput, ScopedField, type ScopeContext } from "./ScopedField";
import { SchedulingFields } from "./SchedulingFields";
import { ProfileTierFields } from "./ProfileTierFields";

const langLabel = (code: string) => LANGUAGE_OPTIONS.find((l) => l.value === code)?.label ?? code;
const slug = (text: string, taken: Set<string>) => {
  const base = text.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 30) || "question";
  let key = base;
  for (let i = 2; taken.has(key); i++) key = `${base}_${i}`;
  return key;
};

export function BehaviourFields({ ctx, effective, meta }: { ctx: ScopeContext; effective?: Effective; meta?: ConfigResponse }) {
  const { draft, update, canEdit } = ctx;
  const f = effective?.fields;
  const ro = !canEdit;
  const ranges = meta?.ranges;
  const turns = ranges?.max_turns ?? { min: 1, max: 20, default: 8 };
  const delay = ranges?.reply_delay_minutes ?? { min: 2, max: 1440, default: 2 };
  const campaign = ctx.scope === "campaign";
  // what the screen shows for "who the bot speaks as": the draft value, on a campaign the value it inherits; nothing chosen means "me"
  const shownPersona = draft.persona_mode ?? (campaign ? f?.persona_mode.value ?? "me" : "me");
  const noVoiceYet = shownPersona === "me" && !!meta?.owner_voice && !meta.owner_voice.style;

  return (
    <div className="space-y-6">
      <Section title="Identity and goal" description={campaign ? "What this bot is called, how it speaks and what a good conversation ends with." : "Defaults for every campaign. A campaign can run its own bot and change these."}>
        <ScopedField
          ctx={ctx}
          field="persona"
          contentField
          label="Persona"
          htmlFor="bot-persona"
          help="A line about you or your team that the bot can use, for example your role. Leave empty and the bot writes as you without adding details."
          result={f?.persona}
          display={f?.persona.value ? <span className="whitespace-pre-wrap">{f.persona.value}</span> : <Muted>Not set. The bot writes as you, in the first person.</Muted>}
          seed={() => ({ persona: f?.persona.value ?? "" })}
          editor={<Textarea id="bot-persona" rows={3} maxLength={2000} readOnly={ro} value={draft.persona ?? ""} onChange={(e) => update({ persona: e.target.value })} placeholder="For example: Ana, growth lead at Acme. Warm and brief." />}
        />
        <ScopedField
          ctx={ctx}
          field="persona_mode"
          contentField
          label="Who the bot speaks as"
          help="As me is the default: the bot acts for you and writes in the first person, in your voice when you have a Brand Voice in Content Automation. As my assistant, it writes as an assistant of the account owner. Either way it never says it is a person and never denies being an AI."
          result={f?.persona_mode}
          display={f ? <span>{f.persona_mode.value === "me" ? "Speak as me" : "Speak as my assistant"}</span> : null}
          seed={() => ({ persona_mode: f?.persona_mode.value ?? "me" })}
          editor={
            <div role="radiogroup" aria-label="Who the bot speaks as" className="grid gap-2 sm:grid-cols-2">
              {([
                ["me", "Speak as me", "The bot writes in the first person, in your voice."],
                ["assistant", "Speak as my assistant", "The bot writes as an assistant of the account owner."],
              ] as const).map(([value, label, hint]) => (
                <label key={value} className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5">
                  <input type="radio" name="bot-persona-mode" className="mt-1" checked={shownPersona === value} disabled={ro} onChange={() => update({ persona_mode: value })} />
                  <span>
                    <span className="block font-medium">{label}</span>
                    <span className="block text-muted-foreground">{hint}</span>
                  </span>
                </label>
              ))}
            </div>
          }
        />
        {noVoiceYet && (
          <p className="flex items-start gap-2 rounded-lg border bg-muted/40 px-3 py-2.5 text-sm text-muted-foreground" role="note" data-testid="no-voice-hint">
            <InfoIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>
              No voice imported yet. Until you add your voice in the <Link to="/settings?tab=business-profile" className="font-medium text-primary underline underline-offset-2">Business profile</Link>,
              the bot writes in a plain first-person style. It does not make up a voice or personal details.
            </span>
          </p>
        )}
        <ScopedField
          ctx={ctx}
          field="goal"
          contentField
          label="Goal"
          htmlFor="bot-goal"
          help="What should a good conversation end with?"
          result={f?.goal}
          display={f ? <span>{GOAL_OPTIONS.find((g) => g.value === f.goal.value)?.label}</span> : null}
          seed={() => ({ goal: f?.goal.value ?? "book_meeting" })}
          editor={
            <div className="space-y-1.5">
              <Select disabled={ro} value={draft.goal ?? undefined} onValueChange={(v) => update({ goal: v as typeof draft.goal })}>
                <SelectTrigger id="bot-goal" className="w-full sm:w-72">
                  <SelectValue placeholder="Choose a goal" />
                </SelectTrigger>
                <SelectContent>
                  {GOAL_OPTIONS.map((g) => (
                    <SelectItem key={g.value} value={g.value}>
                      {g.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">{GOAL_OPTIONS.find((g) => g.value === draft.goal)?.hint}</p>
            </div>
          }
        />
        <ScopedField
          ctx={ctx}
          field="tone"
          contentField
          label="Tone"
          htmlFor="bot-tone"
          result={f?.tone}
          display={f ? <span>{TONE_OPTIONS.find((t) => t.value === f.tone.value)?.label}</span> : null}
          seed={() => ({ tone: f?.tone.value ?? "friendly" })}
          editor={
            <Select disabled={ro} value={draft.tone ?? undefined} onValueChange={(v) => update({ tone: v as typeof draft.tone })}>
              <SelectTrigger id="bot-tone" className="w-full sm:w-72">
                <SelectValue placeholder="Choose a tone" />
              </SelectTrigger>
              <SelectContent>
                {TONE_OPTIONS.map((t) => (
                  <SelectItem key={t.value} value={t.value}>
                    {t.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
        <ScopedField
          ctx={ctx}
          field="instructions"
          contentField
          label="Extra instructions"
          htmlFor="bot-instructions"
          help="Your own rules in plain words. They come first when they conflict with the defaults."
          result={f?.instructions}
          display={f?.instructions.value ? <span className="whitespace-pre-wrap">{f.instructions.value}</span> : <Muted>None.</Muted>}
          seed={() => ({ instructions: f?.instructions.value ?? "" })}
          editor={<Textarea id="bot-instructions" rows={4} maxLength={8000} readOnly={ro} value={draft.instructions ?? ""} onChange={(e) => update({ instructions: e.target.value })} placeholder="For example: never mention competitors by name." />}
        />
        <ScopedField
          ctx={ctx}
          field="languages"
          contentField
          label="Languages"
          help={campaign ? "A campaign can only narrow the languages the workspace allows." : "The languages the bot may reply in. It answers in the language of the lead."}
          result={f?.languages}
          display={f ? <span>{f.languages.value.map(langLabel).join(", ")}</span> : null}
          seed={() => ({ languages: f?.languages.value ?? ["en"] })}
          editor={
            <div className="flex flex-wrap gap-x-4 gap-y-2" role="group" aria-label="Languages">
              {LANGUAGE_OPTIONS.filter((l) => !campaign || !f || f.languages.workspace_value.includes(l.value) || (draft.languages ?? []).includes(l.value)).map((l) => {
                const checked = (draft.languages ?? []).includes(l.value);
                return (
                  <label key={l.value} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={checked}
                      disabled={ro}
                      onCheckedChange={(on) => {
                        const next = on ? [...(draft.languages ?? []), l.value] : (draft.languages ?? []).filter((x) => x !== l.value);
                        update({ languages: next.length > 0 ? next : (draft.languages ?? ["en"]) });
                      }}
                    />
                    {l.label}
                  </label>
                );
              })}
            </div>
          }
        />
      </Section>

      <ProfileTierFields ctx={ctx} effective={effective} />

      <Section title="Timing and length" description="When the bot replies and how long a conversation may run.">
        <ScopedField
          ctx={ctx}
          field="working_hours"
          contentField
          label="Working hours"
          help="The bot only sends inside these hours, in the time zone you choose. Empty means it follows the campaign schedule."
          result={f?.working_hours}
          display={<span>{describeHours(f?.working_hours.value)}</span>}
          seed={() => ({ working_hours: f?.working_hours.value ?? defaultWorkingHours(Intl.DateTimeFormat().resolvedOptions().timeZone) })}
          editor={<HoursEditor value={draft.working_hours} onChange={(v) => update({ working_hours: v })} disabled={ro} error={ctx.errors.working_hours} workspaceScope={!campaign} />}
        />
        <ScopedField
          ctx={ctx}
          field="reply_delay_min_minutes"
          keys={["reply_delay_min_minutes", "reply_delay_max_minutes"]}
          contentField
          label="Reply delay"
          help={`The bot waits a random time in this range before replying, never less than ${delay.min} minutes.`}
          result={f?.reply_delay_min_minutes}
          display={f ? <span>{f.reply_delay_min_minutes.value} to {f.reply_delay_max_minutes.value} minutes</span> : null}
          seed={() => ({ reply_delay_min_minutes: f?.reply_delay_min_minutes.value ?? delay.min, reply_delay_max_minutes: f?.reply_delay_max_minutes.value ?? 10 })}
          editor={
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Label htmlFor="bot-delay-min" className="sr-only">Shortest delay in minutes</Label>
              <NumberInput id="bot-delay-min" min={delay.min} max={delay.max} disabled={ro} value={draft.reply_delay_min_minutes} onChange={(v) => update({ reply_delay_min_minutes: v })} />
              <span className="text-muted-foreground">to</span>
              <Label htmlFor="bot-delay-max" className="sr-only">Longest delay in minutes</Label>
              <NumberInput id="bot-delay-max" min={delay.min} max={delay.max} disabled={ro} value={draft.reply_delay_max_minutes} onChange={(v) => update({ reply_delay_max_minutes: v })} />
              <span className="text-muted-foreground">minutes</span>
              {ctx.errors.reply_delay_max_minutes && <p role="alert" className="w-full text-sm text-destructive">{ctx.errors.reply_delay_max_minutes}</p>}
            </div>
          }
        />
        <MaxTurns ctx={ctx} effective={effective} range={turns} />
      </Section>

      <SchedulingFields ctx={ctx} effective={effective} />

      <Section title="Qualification questions" description="Questions the bot works into the conversation. At most five can be required, more feels like a form.">
        <QuestionsField ctx={ctx} effective={effective} />
      </Section>

      <Section title="Telling people it is an AI" description="You choose whether your first message says an AI assistant helps with replies. Whatever you choose, the bot never claims to be a person and never answers a sincere question about it by itself.">
        <DisclosureField ctx={ctx} effective={effective} meta={meta} />
      </Section>
    </div>
  );
}

/** Replies per lead. A safety cap: the lower of the workspace and campaign values wins, in both campaign modes. */
export function MaxTurns({ ctx, effective, range }: { ctx: ScopeContext; effective?: Effective; range: { min: number; max: number } }) {
  const f = effective?.fields;
  const campaign = ctx.scope === "campaign";
  const value = ctx.draft.max_turns;
  const overridden = value !== null && value !== undefined;
  return (
    <FieldBlock
      label="Replies per lead"
      htmlFor="bot-max-turns"
      help={campaign ? "The bot stops after this many replies to one lead. A campaign can lower the workspace number, never raise it." : "The bot stops after this many replies to one lead and hands over to a person."}
      chip={campaign ? <SourceChip result={overridden ? { source: "overridden", limited: f?.max_turns.limited } : f?.max_turns} /> : undefined}
      onReset={campaign && overridden && ctx.canEdit ? () => ctx.update({ max_turns: null }) : undefined}
      error={ctx.errors.max_turns}
    >
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <NumberInput id="bot-max-turns" min={range.min} max={range.max} disabled={!ctx.canEdit} value={campaign ? value : value ?? 8} onChange={(v) => ctx.update({ max_turns: v })} />
        {campaign && f && (
          <span className="text-muted-foreground">
            In effect: {f.max_turns.value}
            {f.max_turns.workspace_value !== f.max_turns.value || !overridden ? ` (workspace: ${f.max_turns.workspace_value})` : ""}
            {f.max_turns.origin === "legacy" ? " from the legacy Maximum Exchanges" : ""}
          </span>
        )}
      </div>
    </FieldBlock>
  );
}

function HoursEditor({ value, onChange, disabled, error, workspaceScope }: { value: WorkingHours | null; onChange: (v: WorkingHours | null) => void; disabled?: boolean; error?: string; workspaceScope: boolean }) {
  const zones: string[] = (() => {
    try {
      return (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
    } catch {
      return [];
    }
  })();
  if (!value) {
    return (
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <Muted>Follows the campaign schedule.</Muted>
        {!disabled && (
          <Button type="button" variant="outline" size="sm" onClick={() => onChange(defaultWorkingHours(Intl.DateTimeFormat().resolvedOptions().timeZone))}>
            Set bot hours
          </Button>
        )}
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Label htmlFor="bot-tz" className="text-sm">Time zone</Label>
        <Input id="bot-tz" list="bot-tz-list" className="w-64" disabled={disabled} value={value.timezone} onChange={(e) => onChange({ ...value, timezone: e.target.value })} />
        <datalist id="bot-tz-list">{zones.map((z) => <option key={z} value={z} />)}</datalist>
        {!disabled && workspaceScope && (
          <Button type="button" variant="ghost" size="sm" onClick={() => onChange(null)}>
            Follow the campaign schedule
          </Button>
        )}
      </div>
      <div className="space-y-1.5">
        {DAYS.map((d) => {
          const day = value.days[d] ?? { active: false, from: "09:00", to: "17:00" };
          const set = (patch: Partial<typeof day>) => onChange({ ...value, days: { ...value.days, [d]: { ...day, ...patch } } });
          return (
            <div key={d} className="flex flex-wrap items-center gap-3 text-sm">
              <label className="flex w-16 items-center gap-2">
                <Checkbox checked={day.active} disabled={disabled} onCheckedChange={(on) => set({ active: Boolean(on) })} aria-label={`${DAY_LABEL[d]} active`} />
                {DAY_LABEL[d]}
              </label>
              <input type="time" aria-label={`${DAY_LABEL[d]} from`} disabled={disabled || !day.active} value={day.from} onChange={(e) => set({ from: e.target.value })} className="h-8 rounded-md border border-input bg-transparent px-2 text-sm disabled:opacity-50" />
              <span className="text-muted-foreground">to</span>
              <input type="time" aria-label={`${DAY_LABEL[d]} to`} disabled={disabled || !day.active} value={day.to} onChange={(e) => set({ to: e.target.value })} className="h-8 rounded-md border border-input bg-transparent px-2 text-sm disabled:opacity-50" />
            </div>
          );
        })}
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </div>
  );
}

function QuestionsField({ ctx, effective }: { ctx: ScopeContext; effective?: Effective }) {
  const { draft, update, canEdit } = ctx;
  const campaign = ctx.scope === "campaign";
  const list = draft.qualification_questions ?? [];
  const f = effective?.fields.qualification_questions;
  const set = (next: QualificationQuestion[]) => update({ qualification_questions: next });
  const editor = (
    <div className="space-y-3">
      {campaign && f && (f.workspace_value?.length ?? 0) > 0 && (
        <div className="space-y-1 text-sm">
          <p className="text-xs font-medium text-muted-foreground">From the workspace</p>
          <ul className="list-disc pl-5">
            {f.workspace_value.map((q) => (
              <li key={q.key}>{q.text}{q.required ? " (required)" : ""}</li>
            ))}
          </ul>
        </div>
      )}
      {campaign && (
        <div className="flex items-center gap-2 text-sm">
          <Switch id="bot-q-replace" checked={draft.qualification_mode === "replace"} disabled={!canEdit} onCheckedChange={(on) => update({ qualification_mode: on ? "replace" : "extend" })} />
          <Label htmlFor="bot-q-replace">Use only these questions, not the workspace ones</Label>
        </div>
      )}
      {list.length === 0 && <p className="text-sm text-muted-foreground">No questions yet.</p>}
      {list.map((q, i) => (
        <div key={q.key} className="flex flex-wrap items-center gap-2">
          <Input aria-label={`Question ${i + 1}`} className="min-w-0 flex-1 basis-64" maxLength={300} readOnly={!canEdit} value={q.text} onChange={(e) => set(list.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))} />
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={q.required} disabled={!canEdit} onCheckedChange={(on) => set(list.map((x, j) => (j === i ? { ...x, required: Boolean(on) } : x)))} />
            Required
          </label>
          {canEdit && (
            <Button type="button" variant="ghost" size="icon" aria-label={`Remove question ${i + 1}`} onClick={() => set(list.filter((_, j) => j !== i))}>
              <Trash2Icon />
            </Button>
          )}
        </div>
      ))}
      {canEdit && list.length < 10 && (
        <Button type="button" variant="outline" size="sm" onClick={() => set([...list, { key: slug(`question ${list.length + 1}`, new Set(list.map((q) => q.key))), text: "", required: false }])}>
          <PlusIcon /> Add a question
        </Button>
      )}
    </div>
  );
  return (
    <ScopedField
      ctx={ctx}
      field="qualification_questions"
      contentField
      label="Questions"
      result={f}
      display={
        f && f.value.length > 0 ? (
          <ul className="list-disc pl-5">{f.value.map((q) => <li key={q.key}>{q.text}{q.required ? " (required)" : ""}</li>)}</ul>
        ) : (
          <Muted>No qualification questions.</Muted>
        )
      }
      seed={() => ({ qualification_questions: [], qualification_mode: "extend" })}
      editor={editor}
    />
  );
}

function DisclosureField({ ctx, effective, meta }: { ctx: ScopeContext; effective?: Effective; meta?: ConfigResponse }) {
  const { draft, update } = ctx;
  const campaign = ctx.scope === "campaign";
  const f = effective?.fields.disclosure;
  const mode = effective?.fields.disclosure_mode;
  const ownerOnly = meta?.permissions.can_raise_ceiling_and_edit_disclosure ?? false;
  // the line is OFF unless somebody turned it on (owner decision of 2026-11-01); nothing chosen means off
  const wsMode = campaign ? mode?.workspace_value ?? "off" : "off";
  // what this screen shows: the draft value, or on a campaign the value it inherits
  const shown = draft.disclosure_mode ?? (campaign ? wsMode : "off");
  const on = shown === "first_message";
  const overridden = campaign && draft.disclosure_mode !== null && draft.disclosure_mode !== undefined;
  const canChange = ctx.canChangeDisclosure ?? false;

  // no confirmation either way; on a campaign, matching the workspace goes back to following it
  const toggle = (next: boolean) => {
    const value = next ? "first_message" : "off";
    update({ disclosure_mode: campaign && wsMode === value ? null : value });
  };

  return (
    <div className="space-y-4">
      <FieldBlock
        label="Tell people this is an AI assistant"
        htmlFor="bot-disclosure-mode"
        chip={campaign ? <SourceChip result={overridden ? { source: "overridden" } : mode} /> : undefined}
        onReset={campaign && overridden && ctx.canEdit ? () => update({ disclosure_mode: null }) : undefined}
        help={
          campaign
            ? `Follows the workspace by default (${wsMode === "off" ? "off" : "on"}). Only an owner or admin can change it.`
            : "Off by default, because the bot writes for you in your own voice. Only an owner or admin can change this. It applies to every campaign unless a campaign sets its own."
        }
        error={ctx.errors.disclosure_mode}
      >
        <div className="flex flex-wrap items-center gap-3">
          <Switch id="bot-disclosure-mode" checked={on} disabled={!ctx.canEdit || !canChange} onCheckedChange={toggle} aria-describedby="bot-disclosure-mode-note" />
          <span id="bot-disclosure-mode-note" className="text-sm text-muted-foreground">
            {on ? "On. The first message to each person says an AI assistant helps with replies." : "Off. Nothing about AI is added to your messages."}
          </span>
        </div>
        {!canChange && ctx.canEdit && <p className="text-xs text-muted-foreground">Only an owner or admin can change this.</p>}
      </FieldBlock>

      {!on && (
        <p className="flex items-start gap-2 rounded-lg border bg-muted/40 px-3 py-2.5 text-sm text-muted-foreground" role="note">
          <InfoIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>
            Some places require telling people that an AI is involved, for example the EU from 2 August 2026 (check with your own adviser). You are responsible for following the rules where you and the people you write to are.
            Whatever this switch says, if someone sincerely asks whether they are talking to an AI, the bot never denies it and hands the conversation to you with an honest line to send.
          </span>
        </p>
      )}

      {on && !campaign && (
        <FieldBlock label="Disclosure line" htmlFor="bot-disclosure" help="Added to the first message. Only the workspace owner can change the wording." error={ctx.errors.disclosure_text}>
          <Textarea id="bot-disclosure" rows={2} maxLength={500} readOnly={!ownerOnly || !ctx.canEdit} value={draft.disclosure_text ?? ""} onChange={(e) => update({ disclosure_text: e.target.value })} />
        </FieldBlock>
      )}
      {on && campaign && (
        <>
          <FieldBlock label="Workspace disclosure line" chip={<SourceChip result={{ source: "locked" }} />} help="Added to the first message while the switch is on.">
            <p className="rounded-lg border bg-muted/30 px-3 py-2.5 text-sm">{f?.workspace_text ?? "Loading"}</p>
          </FieldBlock>
          <FieldBlock label="Add a line for this campaign" htmlFor="bot-disclosure-add" help="Optional. It is added after the workspace line." error={ctx.errors.disclosure_text} chip={draft.disclosure_text ? <SourceChip result={{ source: "overridden" }} /> : undefined}>
            <Textarea id="bot-disclosure-add" rows={2} maxLength={500} readOnly={!ctx.canEdit} value={draft.disclosure_text ?? ""} onChange={(e) => update({ disclosure_text: e.target.value === "" ? null : e.target.value })} />
          </FieldBlock>
        </>
      )}
    </div>
  );
}
