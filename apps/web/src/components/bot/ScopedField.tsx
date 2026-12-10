/**
 * One setting of the bot as it appears at either level. At workspace level it is a plain editor. On a campaign it shows
 * where the value comes from: inherited (read-only, with a way to override), overridden (editor, with a reset to the
 * inherited value), or fixed because the campaign uses the workspace bot.
 */
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { BotSettings, FieldResult, SettingsPatch } from "@/lib/api/bot-api";
import { isOverridden } from "@/lib/bot";
import { FieldBlock, SourceChip } from "./BotBits";

export interface ScopeContext {
  scope: "workspace" | "campaign";
  /** the campaign this editor belongs to (null at workspace level) */
  campaignId?: string | null;
  draft: BotSettings;
  update: (patch: SettingsPatch) => void;
  canEdit: boolean;
  errors: Record<string, string>;
  /** the caller is an owner or admin: only they may change the AI disclosure switch (either way) */
  canChangeDisclosure?: boolean;
}

export function ScopedField(props: {
  ctx: ScopeContext;
  /** the settings key that holds the override (null on a campaign means inherited) */
  field: keyof BotSettings;
  /** every key written together when this field is overridden or reset (a delay is two keys) */
  keys?: (keyof BotSettings)[];
  label: string;
  help?: ReactNode;
  htmlFor?: string;
  /** the effective result for this field from the server, for the chip and the read-only value */
  result?: FieldResult<unknown> | null;
  /** the read-only text of the effective value */
  display: ReactNode;
  /** what to write when the person starts overriding: usually the effective value */
  seed: () => Partial<BotSettings>;
  editor: ReactNode;
  /** content fields only apply when the campaign has its own bot */
  contentField?: boolean;
  /** what the read-only state says when the campaign uses the workspace bot */
  inheritNote?: string;
}) {
  const { ctx } = props;
  const error = props.ctx.errors[props.field as string];
  if (ctx.scope === "workspace") {
    return (
      <FieldBlock label={props.label} help={props.help} htmlFor={props.htmlFor} error={error}>
        {props.editor}
      </FieldBlock>
    );
  }
  const own = !props.contentField || ctx.draft.mode === "own";
  const overridden = own && isOverridden(ctx.draft[props.field]);
  const keys = props.keys ?? [props.field];
  const reset = () => ctx.update(Object.fromEntries(keys.map((k) => [k, null])) as SettingsPatch);
  const chip = <SourceChip result={overridden ? { source: "overridden" } : props.result} />;

  if (overridden) {
    return (
      <FieldBlock label={props.label} help={props.help} htmlFor={props.htmlFor} chip={chip} onReset={ctx.canEdit ? reset : undefined} error={error}>
        {props.editor}
      </FieldBlock>
    );
  }
  return (
    <FieldBlock label={props.label} help={props.help} chip={chip} error={error}>
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-dashed bg-muted/30 px-3 py-2.5">
        <div className="min-w-0 flex-1 text-sm">{props.display}</div>
        {ctx.canEdit && own && (
          <Button type="button" variant="outline" size="sm" onClick={() => ctx.update(props.seed())}>
            Change for this campaign
          </Button>
        )}
      </div>
      {!own && props.inheritNote && <p className="text-xs text-muted-foreground">{props.inheritNote}</p>}
    </FieldBlock>
  );
}

export const Muted = ({ children }: { children: ReactNode }) => <span className="text-muted-foreground">{children}</span>;

export function NumberInput(props: {
  id: string;
  value: number | null | undefined;
  onChange: (v: number | null) => void;
  min: number;
  max: number;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <input
      id={props.id}
      type="number"
      inputMode="numeric"
      min={props.min}
      max={props.max}
      step={1}
      disabled={props.disabled}
      value={props.value ?? ""}
      onChange={(e) => props.onChange(e.target.value === "" ? null : Number(e.target.value))}
      className={
        props.className ??
        "flex h-9 w-28 rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
      }
    />
  );
}
