"use client";

/**
 * Bot > Behaviour: the fields that come from the shared Business Profile. Each one says where it comes from ("Inherited from your Business Profile",
 * with a link to edit it there) and has a per-field "different here" override held by THIS bot (the workspace bot, or a campaign with its own bot),
 * exactly like the workspace and campaign inheritance the rest of the page already has. Red lines are stricter-wins and have no override: a bot can
 * only add topics (Safety > Banned topics), never remove the profile's. Built from the shared setup kit.
 */
import { Link } from "react-router-dom";
import { PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ChipInput, Field, OverrideControl, PROFILE_HREF, ProvenanceBadge } from "@/components/setup-kit";
import type { Effective, ProfileOverrides, QualificationQuestion } from "@/lib/api/bot-api";
import { Section } from "./BotBits";
import { Muted, type ScopeContext } from "./ScopedField";
import {
  clearVoiceOverride, hasVoiceOverride, nextQuestionKey, overridesOrNull, segmentChoice, setSegmentOverride, setVoiceOverride, suggestionsNotYetAdded, voiceSeed, VOICE_TONES,
} from "@/lib/bot-profile";

const label = (s: string) => s.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

export function ProfileTierFields({ ctx, effective }: { ctx: ScopeContext; effective?: Effective }) {
  const { draft, update, canEdit } = ctx;
  const p = effective?.fields.profile;
  if (!p) return null;
  const campaign = ctx.scope === "campaign";
  // a campaign's content fields only apply when the campaign runs its own bot
  const canOverride = canEdit && (!campaign || draft.mode === "own");
  const ov: ProfileOverrides | null = draft.profile_overrides ?? null;
  const set = (next: ProfileOverrides | null) => update({ profile_overrides: overridesOrNull(next) });
  const voiceOverridden = hasVoiceOverride(ov);
  const v = p.voice.value;
  const baseVoice = p.voice.workspace_value ?? v;
  const segs = p.segments.workspace_value;
  const picked = segmentChoice(ov, segs.map((s) => s.id));
  const questions = draft.qualification_questions ?? [];
  const suggestions = suggestionsNotYetAdded(effective?.profile_hints?.suggested_qualification_questions ?? [], questions);

  return (
    <Section
      id="bot-profile"
      title="From your Business profile"
      description={
        <>
          Your voice, audience and red lines are written once in the <Link to={PROFILE_HREF} className="font-medium text-primary underline underline-offset-2">Business profile</Link>. This bot follows them; change one here only when this bot should differ.
        </>
      }
      aside={!p.present ? <span className="text-sm text-muted-foreground">No profile yet</span> : undefined}
    >
      {!p.present && (
        <p className="rounded-lg border bg-muted/40 px-3 py-2.5 text-sm text-muted-foreground" role="note">
          The workspace has no Business profile yet. <Link to={PROFILE_HREF} className="font-medium text-primary underline underline-offset-2">Start one</Link> and this bot will use it.
        </p>
      )}

      <OverrideControl
        id="bot-profile-voice"
        label="Voice"
        hint="With 'Speak as me' the bot writes in the sender's own voice from the profile, the workspace default voice when they have none."
        overridden={voiceOverridden}
        canEdit={canOverride}
        onOverride={() => set(setVoiceOverride(ov, voiceSeed(v)))}
        onReset={() => set(clearVoiceOverride(ov))}
        inherited={
          v ? (
            <div className="space-y-1">
              {v.prompt ? <p className="whitespace-pre-wrap">{v.prompt}</p> : <Muted>No voice description.</Muted>}
              <p className="text-xs text-muted-foreground">
                {[v.tone && `Tone: ${label(v.tone)}`, v.audience && `Writing for: ${v.audience}`, v.forbiddenWords && `Avoids: ${v.forbiddenWords}`].filter(Boolean).join(" · ")}
              </p>
              <p className="text-xs text-muted-foreground">
                {p.voice.from === "sender" ? "The sender's own voice." : p.voice.from === "legacy" ? "Your content setup's voice." : "The workspace default voice. A sender with a voice of their own uses theirs."}
              </p>
            </div>
          ) : (
            <Muted>No voice yet. Until one is added in the Business profile the bot writes in a plain first-person style and does not make up a voice.</Muted>
          )
        }
        editor={
          <div className="space-y-3">
            <Field id="bot-voice-prompt" label="Voice description">
              <Textarea id="bot-voice-prompt" rows={3} maxLength={5000} readOnly={!canOverride} value={ov?.voice?.prompt ?? ""} onChange={(e) => set(setVoiceOverride(ov, { prompt: e.target.value }))} className="resize-none text-sm" />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Tone">
                <Select disabled={!canOverride} value={ov?.voice?.tone ?? baseVoice?.tone ?? "professional"} onValueChange={(t) => set(setVoiceOverride(ov, { tone: t }))}>
                  <SelectTrigger className="h-9 text-sm"><SelectValue /></SelectTrigger>
                  <SelectContent>{VOICE_TONES.map((t) => <SelectItem key={t} value={t}>{label(t)}</SelectItem>)}</SelectContent>
                </Select>
              </Field>
              <Field id="bot-voice-audience" label="Writing for">
                <Input id="bot-voice-audience" readOnly={!canOverride} maxLength={500} value={ov?.voice?.audience ?? ""} onChange={(e) => set(setVoiceOverride(ov, { audience: e.target.value }))} className="h-9 text-sm" />
              </Field>
            </div>
            <Field label="Words to avoid">
              <ChipInput
                ariaLabel="Words to avoid for this bot"
                disabled={!canOverride}
                values={(ov?.voice?.forbidden_words ?? "").split(",").map((w) => w.trim()).filter(Boolean)}
                onChange={(list) => set(setVoiceOverride(ov, { forbidden_words: list.join(", ") }))}
                placeholder="synergy, leverage"
                max={50}
                maxLength={160}
              />
            </Field>
          </div>
        }
      />

      <OverrideControl
        id="bot-profile-segments"
        label="Audience segments"
        hint="The bot checks how well a lead fits these segments and leads with the matching segment's angle. Poor fits are never pushed toward a meeting."
        overridden={picked.overridden}
        canEdit={canOverride && segs.length > 0}
        onOverride={() => set(setSegmentOverride(ov, segs.map((s) => s.id)))}
        onReset={() => set(setSegmentOverride(ov, null))}
        inherited={
          segs.length === 0 ? (
            <Muted>No audience segments yet, so there is no fit check.</Muted>
          ) : (
            <p>
              All {segs.length} segment{segs.length === 1 ? "" : "s"}: {segs.map((s) => s.name).join(", ")}.
            </p>
          )
        }
        editor={
          <div role="group" aria-label="Segments this bot targets" className="space-y-1.5">
            {segs.map((s) => {
              const on = picked.ids.includes(s.id);
              return (
                <label key={s.id} className="flex cursor-pointer items-center gap-2.5 rounded-md border px-3 py-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5">
                  <Checkbox
                    checked={on}
                    disabled={!canOverride || (on && picked.ids.length === 1)}
                    onCheckedChange={(c) => set(setSegmentOverride(ov, c ? [...picked.ids, s.id] : picked.ids.filter((x) => x !== s.id)))}
                  />
                  <span className="font-medium">{s.name}</span>
                  {s.is_primary && <span className="text-xs text-muted-foreground">primary</span>}
                </label>
              );
            })}
            <p className="text-xs text-muted-foreground">At least one stays selected.</p>
          </div>
        }
      />

      <Field
        label="Red lines"
        badge={<ProvenanceBadge kind="inherited" />}
        hint="Stricter wins: this bot can add topics under Safety, but never remove what the profile forbids."
      >
        <div className="grid gap-3 rounded-lg border bg-muted/30 px-3 py-2.5 text-sm sm:grid-cols-3" data-testid="profile-red-lines">
          {(
            [
              ["Topics never to discuss", p.red_lines.value.forbidden_topics],
              ["Claims never to make", p.red_lines.value.forbidden_claims],
              ["Words never to use", p.red_lines.value.forbidden_words],
            ] as const
          ).map(([title, list]) => (
            <div key={title} className="min-w-0">
              <p className="text-xs text-muted-foreground">{title}</p>
              {list.length ? <p className="break-words">{list.join(", ")}</p> : <Muted>None</Muted>}
            </div>
          ))}
        </div>
        <Button asChild variant="link" size="sm" className="h-auto justify-start px-0 text-xs">
          <Link to={PROFILE_HREF}>Edit red lines in the Business profile</Link>
        </Button>
      </Field>

      {suggestions.length > 0 && (
        <Field label="Qualification question suggestions" hint="From what your primary audience says a good fit looks like. Nothing is added until you press Add.">
          <ul className="space-y-1.5" data-testid="question-suggestions">
            {suggestions.map((q) => (
              <li key={q.key} className="flex items-center justify-between gap-3 rounded-md border px-3 py-2 text-sm">
                <span className="min-w-0">{q.text}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!canEdit || (campaign && draft.mode !== "own") || questions.length >= 10}
                  onClick={() => {
                    const next: QualificationQuestion = { key: nextQuestionKey(q.key, questions), text: q.text, required: false };
                    update({ qualification_questions: [...questions, next], ...(campaign && !draft.qualification_mode ? { qualification_mode: "extend" as const } : {}) });
                  }}
                >
                  <PlusIcon /> Add
                </Button>
              </li>
            ))}
          </ul>
        </Field>
      )}
    </Section>
  );
}
