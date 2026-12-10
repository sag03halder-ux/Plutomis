"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ChipInput, Field, ProvenanceBadge, Section } from "@/components/setup-kit";
import { POST_STYLES, TONES, labelOf, startMyVoice, type VoiceDraft } from "./draft";

/**
 * Voice is personal: each person has their own, and the workspace has a default that everyone without one uses. The reply bot speaks as the
 * sender, with the sender's own voice. A member edits their own voice; only an admin edits the workspace default.
 */
export function VoiceSection({
  mine,
  workspaceDefault,
  onMine,
  onDefault,
  canEditOwn,
  canEditDefault,
}: {
  mine: VoiceDraft | null;
  workspaceDefault: VoiceDraft;
  onMine: (v: VoiceDraft | null) => void;
  onDefault: (v: VoiceDraft) => void;
  canEditOwn: boolean;
  canEditDefault: boolean;
}) {
  const [tab, setTab] = useState<"mine" | "default">(canEditOwn ? "mine" : "default");
  const showingMine = tab === "mine";
  const voice = showingMine ? mine : workspaceDefault;
  const editable = showingMine ? canEditOwn : canEditDefault;

  const set = (patch: Partial<VoiceDraft>) => {
    if (showingMine) onMine({ ...(mine ?? startMyVoice(workspaceDefault)), ...patch });
    else onDefault({ ...workspaceDefault, ...patch });
  };

  return (
    <Section
      id="bp-voice"
      title="Voice"
      hint="How you sound. The reply bot writes in the sender's own voice, posts and comments use the workspace voice."
      actions={
        <div role="tablist" aria-label="Whose voice" className="inline-flex rounded-lg border bg-muted/40 p-0.5 text-sm">
          {(
            [
              ["mine", "Yours"],
              ["default", "Workspace default"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={cn("rounded-md px-3 py-1 font-medium transition-colors", tab === id ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground")}
            >
              {label}
            </button>
          ))}
        </div>
      }
    >
      {showingMine && !mine ? (
        <div className="space-y-3 rounded-lg border border-dashed bg-muted/30 px-4 py-5 text-sm">
          <p className="flex flex-wrap items-center gap-2 font-medium">
            You have no voice of your own
            <ProvenanceBadge kind="inherited" from="the workspace default" />
          </p>
          <p className="text-muted-foreground">When you send as yourself, the workspace default voice is used. Start from it and change what is different about you.</p>
          {canEditOwn && (
            <Button type="button" size="sm" variant="outline" onClick={() => onMine(startMyVoice(workspaceDefault))}>
              Create my own voice
            </Button>
          )}
        </div>
      ) : (
        voice && (
          <>
            {!editable && <p className="text-xs text-muted-foreground">{showingMine ? "You cannot edit your voice." : "Only admins and owners can change the workspace default."}</p>}
            <Field id="bp-voice-prompt" label="Describe the voice">
              <Textarea
                id="bp-voice-prompt"
                rows={3}
                maxLength={5000}
                readOnly={!editable}
                value={voice.voice_prompt}
                onChange={(e) => set({ voice_prompt: e.target.value })}
                placeholder="e.g. Dry, specific, founder to founder. Short sentences. Real numbers over adjectives."
                className="resize-none text-sm"
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Tone">
                <Select disabled={!editable} value={voice.tone} onValueChange={(v) => set({ tone: v })}>
                  <SelectTrigger className="h-9 text-sm"><SelectValue /></SelectTrigger>
                  <SelectContent>{TONES.map((t) => <SelectItem key={t} value={t}>{labelOf(t)}</SelectItem>)}</SelectContent>
                </Select>
              </Field>
              <Field label="Post style">
                <Select disabled={!editable} value={voice.post_style} onValueChange={(v) => set({ post_style: v })}>
                  <SelectTrigger className="h-9 text-sm"><SelectValue /></SelectTrigger>
                  <SelectContent>{POST_STYLES.map((t) => <SelectItem key={t} value={t}>{labelOf(t)}</SelectItem>)}</SelectContent>
                </Select>
              </Field>
              <Field id="bp-voice-audience" label="Writing for">
                <Input id="bp-voice-audience" readOnly={!editable} value={voice.audience} maxLength={500} onChange={(e) => set({ audience: e.target.value })} placeholder="B2B founders" className="h-9 text-sm" />
              </Field>
            </div>
            <Field label="Words and phrases to avoid" hint={showingMine ? "The workspace's avoid list always applies on top of yours." : undefined}>
              <ChipInput ariaLabel="Words to avoid in the voice" disabled={!editable} values={voice.forbidden_words} onChange={(forbidden_words) => set({ forbidden_words })} placeholder="synergy, leverage" max={50} maxLength={160} />
            </Field>
            {showingMine && canEditOwn && (
              <div>
                <Button type="button" variant="ghost" size="sm" onClick={() => onMine(null)}>
                  Use the workspace default instead
                </Button>
              </div>
            )}
          </>
        )
      )}
    </Section>
  );
}
