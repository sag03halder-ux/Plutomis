/**
 * "What this will actually do": the effective value of every setting with its origin chip and, where it differs, the
 * workspace value. Same numbers the pipeline will read.
 */
import type { ReactNode } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import type { Effective } from "@/lib/api/bot-api";
import { AUTONOMY_INFO, GOAL_OPTIONS, LANGUAGE_OPTIONS, PRICING_OPTIONS, TONE_OPTIONS, describeHours, summarizeEffective } from "@/lib/bot";
import { Section, SourceChip } from "./BotBits";

const Row = ({ label, children, chip }: { label: string; children: ReactNode; chip?: ReactNode }) => (
  <div className="grid gap-1 py-2.5 sm:grid-cols-[12rem_1fr_auto] sm:items-baseline sm:gap-4">
    <dt className="text-sm text-muted-foreground">{label}</dt>
    <dd className="min-w-0 text-sm">{children}</dd>
    <div>{chip}</div>
  </div>
);

export function EffectiveSummary({ effective, loading }: { effective?: Effective; loading: boolean }) {
  if (loading || !effective) return <Skeleton className="h-64 w-full" />;
  const f = effective.fields;
  return (
    <Section title="What this bot will do" description={summarizeEffective(effective)}>
      <dl className="divide-y">
        <Row label="Working level" chip={<SourceChip result={f.autonomy_level} />}>
          {AUTONOMY_INFO[f.autonomy_level.value].label} <span className="text-muted-foreground">(ceiling: {AUTONOMY_INFO[f.autonomy_level.ceiling].label})</span>
        </Row>
        <Row label="Goal" chip={<SourceChip result={f.goal} />}>{GOAL_OPTIONS.find((g) => g.value === f.goal.value)?.label}</Row>
        <Row label="Tone" chip={<SourceChip result={f.tone} />}>{TONE_OPTIONS.find((t) => t.value === f.tone.value)?.label}</Row>
        <Row label="Persona" chip={<SourceChip result={f.persona} />}>{f.persona.value || <span className="text-muted-foreground">Not set. The bot writes as you, without adding details.</span>}</Row>
        <Row label="Languages" chip={<SourceChip result={f.languages} />}>{f.languages.value.map((l) => LANGUAGE_OPTIONS.find((o) => o.value === l)?.label ?? l).join(", ")}</Row>
        <Row label="Working hours" chip={<SourceChip result={f.working_hours} />}>{describeHours(f.working_hours.value)}</Row>
        <Row label="Reply delay" chip={<SourceChip result={f.reply_delay_min_minutes} />}>{f.reply_delay_min_minutes.value} to {f.reply_delay_max_minutes.value} minutes</Row>
        <Row label="Replies per lead" chip={<SourceChip result={f.max_turns} />}>{f.max_turns.value}</Row>
        <Row label="Messages per day" chip={<SourceChip result={f.caps.max_messages_per_day} />}>{f.caps.max_messages_per_day.value}</Row>
        <Row label="New conversations per day" chip={<SourceChip result={f.caps.max_new_conversations_per_day} />}>{f.caps.max_new_conversations_per_day.value}</Row>
        <Row label="Pricing" chip={<SourceChip result={f.pricing_policy} />}>{PRICING_OPTIONS.find((p) => p.value === f.pricing_policy.value)?.label}</Row>
        <Row label="Banned topics" chip={<SourceChip result={f.banned_topics} />}>{f.banned_topics.value.length > 0 ? f.banned_topics.value.join(", ") : <span className="text-muted-foreground">None</span>}</Row>
        <Row label="Handoff rules" chip={<SourceChip result={f.handoff_rules} />}>
          {f.handoff_rules.value.locked.length} locked{f.handoff_rules.value.custom.length > 0 ? `, ${f.handoff_rules.value.custom.length} custom` : ""}
        </Row>
        <Row label="Speaks as" chip={<SourceChip result={f.persona_mode} />}>{f.persona_mode.value === "me" ? "You, in the first person" : "Your assistant"}</Row>
        <Row label="AI disclosure" chip={<SourceChip result={f.disclosure_mode} />}>
          {f.disclosure_mode.value === "off" ? "Off. The first message says nothing about AI." : <>On. <span className="text-muted-foreground">{f.disclosure.value}</span></>}
        </Row>
        <Row label="Knowledge" chip={<SourceChip result={effective.knowledge.mode} />}>
          {effective.knowledge.sources.length} source{effective.knowledge.sources.length === 1 ? "" : "s"} ({effective.knowledge.mode.value})
        </Row>
      </dl>
    </Section>
  );
}
