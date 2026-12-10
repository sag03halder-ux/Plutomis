/**
 * Safety: how much the bot does by itself (a level under the workspace ceiling), caps, banned topics, handoff rules and the pricing
 * policy. On a campaign these can only get stricter than the workspace values, in both campaign modes. The platform's own checks never show
 * here as a test: while they run, one neutral line says replies stay drafts.
 */
import { Loader2Icon, LockIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { AutonomyLevel, AutopilotSettings, ConfigResponse, Effective, HandoffRule, PricingPolicy } from "@/lib/api/bot-api";
import { AUTONOMY_INFO, PRICING_OPTIONS, autonomyChoices } from "@/lib/bot";
import { useAutonomyStatus } from "@/hooks/useBotAutonomy";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { FieldBlock, OptionCards, PhraseInput, Section, SourceChip } from "./BotBits";
import { Muted, NumberInput, type ScopeContext } from "./ScopedField";

const PRICING_STRICTNESS: Record<PricingPolicy, number> = { handoff: 0, range_only: 1, quote_allowed: 2 };

export function SafetyFields({ ctx, effective, meta }: { ctx: ScopeContext; effective?: Effective; meta?: ConfigResponse }) {
  const campaign = ctx.scope === "campaign";
  return (
    <div className="space-y-6">
      <AutonomySection ctx={ctx} effective={effective} meta={meta} />
      {meta?.autopilot_engine && <AutopilotFields ctx={ctx} effective={effective} meta={meta} />}
      <Section title="Limits" description={campaign ? "A campaign can lower these numbers, never raise them." : "Daily limits for the bot. Campaigns can only go lower."}>
        <CapField ctx={ctx} effective={effective} meta={meta} field="max_messages_per_day" label="Bot messages per day" rangeKey="max_messages_per_day" />
        <CapField ctx={ctx} effective={effective} meta={meta} field="max_new_conversations_per_day" label="New conversations per day" rangeKey="max_new_conversations_per_day" />
        <CapField ctx={ctx} effective={effective} meta={meta} field="max_bookings_per_day" label="Meetings the bot may book per day" rangeKey="max_bookings_per_day" />
      </Section>
      <Section title="Topics and handoff" description="What the bot never discusses and when it hands the conversation to a person.">
        <FieldBlock
          label="Banned topics"
          htmlFor="bot-banned"
          help={campaign ? "Topics from the workspace stay on. You can add more for this campaign." : "The bot will not talk about these. A campaign can add more, never remove."}
          chip={campaign ? <SourceChip result={effective?.fields.banned_topics.added.length ? { source: "overridden" } : { source: "inherited" }} /> : undefined}
          error={ctx.errors.banned_topics}
        >
          <PhraseInput
            id="bot-banned"
            values={ctx.draft.banned_topics ?? []}
            locked={campaign ? effective?.fields.banned_topics.workspace_value ?? [] : undefined}
            disabled={!ctx.canEdit}
            placeholder="Add a topic and press Enter"
            max={50}
            onChange={(v) => ctx.update({ banned_topics: campaign && v.length === 0 ? null : v })}
          />
        </FieldBlock>
        <HandoffEditor ctx={ctx} effective={effective} meta={meta} />
        <PricingField ctx={ctx} effective={effective} />
      </Section>
    </div>
  );
}

/** The neutral line shown while the platform finishes its own checks: it never names a test and never asks the person to do anything. */
export const CHECKS_LINE = "We are finishing our own checks on your bot, so replies stay as drafts until they are done.";

function AutonomySection({ ctx, effective, meta }: { ctx: ScopeContext; effective?: Effective; meta?: ConfigResponse }) {
  const { draft, update } = ctx;
  const campaign = ctx.scope === "campaign";
  const isOwner = meta?.permissions.can_raise_ceiling_and_edit_disclosure ?? false;
  const ceiling: AutonomyLevel = (campaign ? effective?.fields.autonomy_ceiling.value : draft.autonomy_ceiling) ?? "suggest";
  const selectable = meta?.selectable_autonomy_levels ?? ["off", "suggest", "assist"];
  const effectiveLevel = effective?.fields.autonomy_level;
  const current = campaign ? draft.autonomy_level ?? effectiveLevel?.value ?? "suggest" : draft.autonomy_level ?? "suggest";
  const status = useAutonomyStatus(campaign ? ctx.campaignId ?? null : null);
  const canRaise = !campaign && isOwner;
  const choices = autonomyChoices({ ceiling, selectable, canEdit: ctx.canEdit, autopilotNote: "Coming soon.", current, canRaiseCeiling: canRaise });
  const overridden = campaign && draft.autonomy_level !== null && draft.autonomy_level !== undefined;
  const rank = (l: AutonomyLevel) => LEVELS.indexOf(l);
  const s = status.data?.status;
  const savedLevel = s?.configured;
  const checking = !!s && (savedLevel === "assist" || savedLevel === "autopilot") && savedLevel === current && s.checks?.state === "checking";

  return (
    <Section title="How much the bot does by itself" description="Stop requests, your limits and a person taking over always win, at every level.">
      <FieldBlock
        label={campaign ? "Level for this campaign" : "Level"}
        help={campaign ? undefined : "Campaigns use this unless they pick a lower level."}
        chip={campaign ? <SourceChip result={overridden ? { source: "overridden" } : effectiveLevel} /> : undefined}
        onReset={campaign && overridden && ctx.canEdit ? () => update({ autonomy_level: null }) : undefined}
        error={ctx.errors.autonomy_level}
      >
        <OptionCards<AutonomyLevel>
          name="autonomy-level"
          legend="Level"
          columns={4}
          value={current}
          options={choices.map((c) => ({ value: c.value, label: c.label, summary: c.summary, disabled: c.disabled, reason: c.reason }))}
          disabled={!ctx.canEdit}
          onChange={(v) => update(canRaise && rank(v) > rank(ceiling) ? { autonomy_level: v, autonomy_ceiling: v } : { autonomy_level: v })}
        />
      </FieldBlock>
      {checking && (
        <p className="flex items-start gap-2 rounded-lg border bg-muted/30 px-3 py-2 text-sm text-muted-foreground" role="status" data-testid="checks-line">
          <Loader2Icon className="mt-0.5 size-4 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden />
          <span>{AUTONOMY_INFO[current].label} is on. {CHECKS_LINE}</span>
        </p>
      )}
      {!campaign && ctx.canEdit && (
        <FieldBlock
          label="Highest level for campaigns"
          help={isOwner ? "Campaigns can choose this level or lower." : "Campaigns can choose this level or lower. Only the workspace owner can raise it."}
          error={ctx.errors.autonomy_ceiling}
        >
          <OptionCards<AutonomyLevel>
            name="autonomy-ceiling"
            legend="Highest level for campaigns"
            columns={4}
            value={draft.autonomy_ceiling ?? "suggest"}
            options={LEVELS.map((l) => {
              const raise = rank(l) > rank(meta?.config.settings.autonomy_ceiling ?? "suggest");
              const notOffered = l === "autopilot" && !selectable.includes("autopilot");
              return { value: l, label: AUTONOMY_INFO[l].label, disabled: (raise && !isOwner) || notOffered, reason: notOffered ? "Coming soon." : raise && !isOwner ? "Only the workspace owner can raise it." : null };
            })}
            onChange={(v) => update(rank(v) < rank(current) ? { autonomy_ceiling: v, autonomy_level: v } : { autonomy_ceiling: v })}
          />
        </FieldBlock>
      )}
      {campaign && rank(ceiling) < rank("autopilot") && (
        <p className="text-sm text-muted-foreground">The workspace owner allows levels up to {AUTONOMY_INFO[ceiling].label}.</p>
      )}
    </Section>
  );
}

const LEVELS: AutonomyLevel[] = ["off", "suggest", "assist", "autopilot"];

/** The Autopilot knobs: a campaign can only make them stricter (turn things off, wait longer, send less). */
function AutopilotFields({ ctx, effective, meta }: { ctx: ScopeContext; effective?: Effective; meta?: ConfigResponse }) {
  const campaign = ctx.scope === "campaign";
  const own: AutopilotSettings = ctx.draft.autopilot ?? {};
  const eff = effective?.fields.autopilot;
  const shown = { auto_first_reply: true, nudge_enabled: false, nudge_after_days: 3, max_messages_per_hour: 6, ...(eff?.value ?? {}), ...Object.fromEntries(Object.entries(own).filter(([, v]) => v !== null && v !== undefined)) };
  const set = (patch: AutopilotSettings) => {
    const next = { ...own, ...patch };
    const empty = Object.values(next).every((v) => v === null || v === undefined);
    ctx.update({ autopilot: campaign && empty ? null : next });
  };
  const hourRange = meta?.ranges.max_messages_per_hour ?? { min: 1, max: 30, default: 6 };
  const daysRange = meta?.ranges.nudge_after_days ?? { min: 2, max: 14, default: 3 };
  const wsNudgeOff = campaign && eff && !eff.workspace_value.nudge_enabled;
  return (
    <Section title="Autopilot" description={campaign ? "Only used while Autopilot runs. A campaign can switch these off or make them stricter, never looser." : "Only used while Autopilot runs. Campaigns can switch these off or make them stricter."}>
      <FieldBlock
        label="Send the first reply by itself"
        help="When off, a person approves the first bot message of every conversation and Autopilot takes over after it."
        chip={campaign ? <SourceChip result={own.auto_first_reply !== null && own.auto_first_reply !== undefined ? { source: "overridden", limited: eff?.limited } : eff} /> : undefined}
        onReset={campaign && own.auto_first_reply !== null && own.auto_first_reply !== undefined && ctx.canEdit ? () => set({ auto_first_reply: null }) : undefined}
      >
        <div className="flex items-center gap-2">
          <Switch id="ap-first" checked={shown.auto_first_reply} disabled={!ctx.canEdit} onCheckedChange={(v) => set({ auto_first_reply: v })} />
          <Label htmlFor="ap-first" className="text-sm">{shown.auto_first_reply ? "On" : "Off"}</Label>
        </div>
      </FieldBlock>
      <FieldBlock
        label="One nudge after silence"
        help={wsNudgeOff ? "Turned off for the whole workspace. The workspace bot has to allow it first." : "At most one short follow up when a lead who was qualifying or picking a time goes quiet. Never a second one."}
        onReset={campaign && (own.nudge_enabled !== null && own.nudge_enabled !== undefined || own.nudge_after_days !== null && own.nudge_after_days !== undefined) && ctx.canEdit ? () => set({ nudge_enabled: null, nudge_after_days: null }) : undefined}
        error={ctx.errors["autopilot.nudge_after_days"]}
      >
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <div className="flex items-center gap-2">
            <Switch id="ap-nudge" checked={shown.nudge_enabled && !wsNudgeOff} disabled={!ctx.canEdit || !!wsNudgeOff} onCheckedChange={(v) => set({ nudge_enabled: v })} />
            <Label htmlFor="ap-nudge" className="text-sm">{shown.nudge_enabled && !wsNudgeOff ? "On" : "Off"}</Label>
          </div>
          <span className="text-muted-foreground">after</span>
          <NumberInput id="ap-nudge-days" min={daysRange.min} max={daysRange.max} disabled={!ctx.canEdit} value={shown.nudge_after_days} onChange={(v) => set({ nudge_after_days: v })} />
          <span className="text-muted-foreground">days</span>
        </div>
      </FieldBlock>
      <FieldBlock
        label="Bot messages per LinkedIn account per hour"
        help="Always inside the account's own daily message limit. Lower is safer."
        chip={campaign ? <SourceChip result={own.max_messages_per_hour !== null && own.max_messages_per_hour !== undefined ? { source: "overridden", limited: eff?.limited } : eff} /> : undefined}
        onReset={campaign && own.max_messages_per_hour !== null && own.max_messages_per_hour !== undefined && ctx.canEdit ? () => set({ max_messages_per_hour: null }) : undefined}
        error={ctx.errors["autopilot.max_messages_per_hour"]}
      >
        <NumberInput id="ap-hour" min={hourRange.min} max={hourRange.max} disabled={!ctx.canEdit} value={shown.max_messages_per_hour} onChange={(v) => set({ max_messages_per_hour: v })} />
      </FieldBlock>
      <p className="text-xs text-muted-foreground">Meetings the bot may book per day are under Limits below.</p>
    </Section>
  );
}

function CapField(props: {
  ctx: ScopeContext;
  effective?: Effective;
  meta?: ConfigResponse;
  field: "max_messages_per_day" | "max_new_conversations_per_day" | "max_bookings_per_day";
  rangeKey: string;
  label: string;
}) {
  const { ctx } = props;
  const campaign = ctx.scope === "campaign";
  const range = props.meta?.ranges[props.rangeKey] ?? { min: 1, max: 100, default: 10 };
  const value = ctx.draft.caps?.[props.field] ?? null;
  const result = props.effective?.fields.caps[props.field];
  const overridden = campaign && value !== null;
  const set = (v: number | null) => {
    const caps = { ...(ctx.draft.caps ?? {}), [props.field]: v };
    const empty = Object.values(caps).every((x) => x === null || x === undefined);
    ctx.update({ caps: campaign && empty ? null : caps });
  };
  return (
    <FieldBlock
      label={props.label}
      htmlFor={`bot-${props.field}`}
      chip={campaign ? <SourceChip result={overridden ? { source: "overridden", limited: result?.limited } : result} /> : undefined}
      onReset={overridden && ctx.canEdit ? () => set(null) : undefined}
      error={ctx.errors[`caps.${props.field}`]}
    >
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <NumberInput id={`bot-${props.field}`} min={range.min} max={range.max} disabled={!ctx.canEdit} value={campaign ? value : value ?? range.default} onChange={set} />
        {campaign && result && (
          <span className="text-muted-foreground">
            In effect: {result.value} (workspace: {result.workspace_value})
          </span>
        )}
      </div>
    </FieldBlock>
  );
}

function HandoffEditor({ ctx, effective, meta }: { ctx: ScopeContext; effective?: Effective; meta?: ConfigResponse }) {
  const campaign = ctx.scope === "campaign";
  const rules = ctx.draft.handoff_rules ?? [];
  const locked = meta?.locked_handoff_rules ?? effective?.fields.handoff_rules.value.locked ?? [];
  const workspaceRules = campaign ? effective?.fields.handoff_rules.workspace_value.custom ?? [] : [];
  const set = (next: HandoffRule[]) => ctx.update({ handoff_rules: campaign && next.length === 0 ? null : next });
  return (
    <FieldBlock
      label="Handoff rules"
      help="Situations where the bot stops and a person takes over. The locked ones are always on."
      chip={campaign ? <SourceChip result={rules.length > 0 ? { source: "overridden" } : { source: "locked" }} /> : undefined}
      error={ctx.errors.handoff_rules}
    >
      <ul className="space-y-1.5" aria-label="Locked handoff rules">
        {locked.map((r) => (
          <li key={r.key} className="flex items-center gap-2 rounded-lg border bg-muted/30 px-3 py-2 text-sm">
            <LockIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            {r.trigger}
          </li>
        ))}
        {workspaceRules.map((r) => (
          <li key={r.trigger} className="flex items-center gap-2 rounded-lg border bg-muted/30 px-3 py-2 text-sm">
            <LockIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            {r.trigger} <Muted>(workspace rule)</Muted>
          </li>
        ))}
      </ul>
      <div className="space-y-2">
        {rules.map((r, i) => (
          <div key={i} className="flex items-center gap-2">
            <Input aria-label={`Custom handoff rule ${i + 1}`} maxLength={200} readOnly={!ctx.canEdit} value={r.trigger} placeholder="For example: the lead mentions a competitor" onChange={(e) => set(rules.map((x, j) => (j === i ? { ...x, trigger: e.target.value } : x)))} />
            {ctx.canEdit && (
              <Button type="button" variant="ghost" size="icon" aria-label={`Remove handoff rule ${i + 1}`} onClick={() => set(rules.filter((_, j) => j !== i))}>
                <Trash2Icon />
              </Button>
            )}
          </div>
        ))}
        {ctx.canEdit && rules.length < 20 && (
          <Button type="button" variant="outline" size="sm" onClick={() => set([...rules, { trigger: "" }])}>
            <PlusIcon /> Add a custom rule
          </Button>
        )}
      </div>
    </FieldBlock>
  );
}

function PricingField({ ctx, effective }: { ctx: ScopeContext; effective?: Effective }) {
  const campaign = ctx.scope === "campaign";
  const f = effective?.fields.pricing_policy;
  const wsValue = (f?.workspace_value ?? "handoff") as PricingPolicy;
  const current = (ctx.draft.pricing_policy ?? (campaign ? f?.value : null) ?? "handoff") as PricingPolicy;
  const overridden = campaign && ctx.draft.pricing_policy !== null && ctx.draft.pricing_policy !== undefined;
  return (
    <FieldBlock
      label="If someone asks about price"
      help={campaign ? "A campaign can be stricter than the workspace, never looser. Discounts, custom quotes and contracts always go to a person." : "Discounts, custom quotes and contracts always go to a person, whatever you choose here."}
      chip={campaign ? <SourceChip result={overridden ? { source: "overridden", limited: f?.limited } : f} /> : undefined}
      onReset={overridden && ctx.canEdit ? () => ctx.update({ pricing_policy: null }) : undefined}
      error={ctx.errors.pricing_policy}
    >
      <OptionCards<PricingPolicy>
        name="pricing-policy"
        legend="Pricing policy"
        columns={1}
        value={current}
        options={PRICING_OPTIONS.map((o) => {
          const looser = campaign && PRICING_STRICTNESS[o.value] > PRICING_STRICTNESS[wsValue];
          return { value: o.value, label: o.label, summary: o.hint, disabled: looser, reason: looser ? "The workspace policy is stricter." : null };
        })}
        disabled={!ctx.canEdit}
        onChange={(v) => ctx.update({ pricing_policy: v })}
      />
    </FieldBlock>
  );
}
