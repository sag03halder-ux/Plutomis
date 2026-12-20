/**
 * Small building blocks of the Bot screens: the inherited / overridden chip, radio cards, a labelled field row with a
 * reset action, a list input for short phrases, and the unsaved-changes bar (Save makes changes live). Built on the shared shadcn components.
 */
import { useId, useState, type ReactNode } from "react";
import { LockIcon, RotateCcwIcon, XIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { CLASS_INFO, chipFor, type Chip } from "@/lib/bot";
import type { Classification, FieldResult } from "@/lib/api/bot-api";

const CHIP_STYLE: Record<Chip["kind"], string> = {
  inherited: "border-border bg-muted text-muted-foreground",
  overridden: "border-primary/30 bg-primary/10 text-primary",
  locked: "border-border bg-muted text-foreground",
  legacy: "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200",
};

/** The chip beside a campaign field. The text is always there, colour is only a hint. */
export function SourceChip({ result }: { result: Pick<FieldResult, "source" | "limited" | "origin"> | null | undefined }) {
  const chip = chipFor(result);
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <span
        title={chip.hint}
        data-chip={chip.kind}
        className={cn("inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium", CHIP_STYLE[chip.kind])}
      >
        {chip.kind === "locked" && <LockIcon className="size-3" aria-hidden />}
        {chip.kind === "overridden" && <span className="size-1.5 rounded-full bg-primary" aria-hidden />}
        {chip.label}
      </span>
      {chip.limited && <span className="text-xs text-amber-700 dark:text-amber-300">Workspace limit applies</span>}
    </span>
  );
}

export function ClassBadge({ classification }: { classification: Classification | null }) {
  if (!classification)
    return (
      <Badge variant="outline" className="border-amber-300 text-amber-800 dark:border-amber-500/40 dark:text-amber-200" title="Not classified yet. The bot treats it as internal and never quotes it.">
        No class yet
      </Badge>
    );
  return (
    <Badge variant={classification === "shareable" ? "secondary" : "outline"} title={CLASS_INFO[classification].hint}>
      {CLASS_INFO[classification].label}
    </Badge>
  );
}

/** A labelled setting row: label, optional chip and reset, help text, the control, and an error line. */
export function FieldBlock(props: {
  label: string;
  htmlFor?: string;
  help?: ReactNode;
  chip?: ReactNode;
  onReset?: () => void;
  resetLabel?: string;
  error?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("space-y-2", props.className)}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Label htmlFor={props.htmlFor} className="text-sm font-medium">
          {props.label}
        </Label>
        {props.chip}
        {props.onReset && (
          <Button type="button" variant="ghost" size="sm" className="-my-1 h-7 px-2 text-xs text-muted-foreground" onClick={props.onReset}>
            <RotateCcwIcon className="size-3" /> {props.resetLabel ?? "Reset to inherited"}
          </Button>
        )}
      </div>
      {props.help && <p className="text-sm text-muted-foreground">{props.help}</p>}
      {props.children}
      {props.error && (
        <p role="alert" className="text-sm text-destructive">
          {props.error}
        </p>
      )}
    </div>
  );
}

export interface CardOption<T extends string> {
  value: T;
  label: string;
  summary?: string;
  disabled?: boolean;
  reason?: string | null;
  warning?: string;
}

/** Radio cards. Real radio inputs, so arrow keys and screen readers work; the card shows the selection. */
export function OptionCards<T extends string>(props: {
  name: string;
  legend: string;
  value: T | null;
  options: CardOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  columns?: 1 | 2 | 4;
}) {
  const uid = useId();
  const cols = props.columns === 4 ? "sm:grid-cols-2 xl:grid-cols-4" : props.columns === 2 ? "sm:grid-cols-2" : "grid-cols-1";
  return (
    <fieldset className="min-w-0" disabled={props.disabled}>
      <legend className="sr-only">{props.legend}</legend>
      <div className={cn("grid gap-3", cols)} role="radiogroup" aria-label={props.legend}>
        {props.options.map((o) => {
          const id = `${uid}-${o.value}`;
          const off = props.disabled || o.disabled;
          return (
            <label
              key={o.value}
              htmlFor={id}
              className={cn(
                "relative flex cursor-pointer flex-col gap-1 rounded-lg border bg-card p-3 text-left text-sm transition-colors",
                "has-[:checked]:border-primary has-[:checked]:bg-primary/5 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
                off ? "cursor-not-allowed opacity-60" : "hover:bg-muted/50",
              )}
            >
              <input
                id={id}
                type="radio"
                name={`${props.name}-${uid}`}
                className="sr-only"
                checked={props.value === o.value}
                disabled={off}
                onChange={() => props.onChange(o.value)}
              />
              <span className="font-medium">{o.label}</span>
              {o.summary && <span className="text-muted-foreground">{o.summary}</span>}
              {o.reason && <span className="text-xs text-muted-foreground">{o.reason}</span>}
              {o.warning && props.value === o.value && <span className="text-xs font-medium text-amber-700 dark:text-amber-300">{o.warning}</span>}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/** A list of short phrases (banned topics): type, press Enter to add, remove with the x. */
export function PhraseInput(props: {
  id: string;
  values: string[];
  onChange: (values: string[]) => void;
  placeholder?: string;
  disabled?: boolean;
  /** shown as fixed chips that cannot be removed here (the workspace list in a campaign) */
  locked?: string[];
  max?: number;
}) {
  const [text, setText] = useState("");
  const add = () => {
    const v = text.trim();
    if (!v || props.values.some((x) => x.toLowerCase() === v.toLowerCase()) || (props.locked ?? []).some((x) => x.toLowerCase() === v.toLowerCase())) return setText("");
    if (props.max && props.values.length >= props.max) return;
    props.onChange([...props.values, v]);
    setText("");
  };
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {(props.locked ?? []).map((t) => (
          <Badge key={`l-${t}`} variant="secondary" className="gap-1" title="Set for the whole workspace">
            <LockIcon className="size-3" aria-hidden /> {t}
          </Badge>
        ))}
        {props.values.map((t) => (
          <Badge key={t} variant="outline" className="gap-1 pr-1">
            {t}
            {!props.disabled && (
              <button type="button" aria-label={`Remove ${t}`} className="rounded-sm p-0.5 hover:bg-muted" onClick={() => props.onChange(props.values.filter((x) => x !== t))}>
                <XIcon className="size-3" />
              </button>
            )}
          </Badge>
        ))}
        {(props.locked ?? []).length + props.values.length === 0 && <span className="text-sm text-muted-foreground">None yet.</span>}
      </div>
      {!props.disabled && (
        <div className="flex gap-2">
          <Input
            id={props.id}
            value={text}
            placeholder={props.placeholder}
            maxLength={100}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                add();
              }
            }}
          />
          <Button type="button" variant="outline" onClick={add} disabled={!text.trim()}>
            Add
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * Unsaved changes: always reachable. Save makes them live at once (every save is kept in the history). `waiting` is a change someone else
 * prepared (Pluto, a Company Brain fix) that is not live yet: the same Save makes it live, Discard drops it.
 */
export function DraftBar(props: {
  changes: number;
  saving: boolean;
  canEdit: boolean;
  onSave: () => void;
  onDiscard: () => void;
  waiting?: boolean;
  className?: string;
}) {
  if (!props.canEdit || (props.changes === 0 && !props.waiting)) return null;
  return (
    <div
      role="region"
      aria-label="Unsaved changes"
      className={cn("sticky z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3 shadow-md", props.className ?? "bottom-4")}
    >
      <p className="text-sm font-medium">
        {props.changes > 0 ? `${props.changes} unsaved change${props.changes === 1 ? "" : "s"}` : "Suggested changes are waiting for you"}
      </p>
      <div className="flex gap-2">
        <Button variant="ghost" size="sm" onClick={props.onDiscard} disabled={props.saving}>
          Discard
        </Button>
        <Button size="sm" onClick={props.onSave} disabled={props.saving}>
          {props.saving ? "Saving" : "Save"}
        </Button>
      </div>
    </div>
  );
}

/** A titled group of settings. */
export function Section(props: { title: string; description?: ReactNode; children: ReactNode; aside?: ReactNode; id?: string }) {
  return (
    <section id={props.id} className="rounded-xl border bg-card">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b px-5 py-4">
        <div className="space-y-1">
          <h2 className="text-base font-semibold leading-none tracking-tight">{props.title}</h2>
          {props.description && <p className="text-sm text-muted-foreground">{props.description}</p>}
        </div>
        {props.aside}
      </header>
      <div className="space-y-6 px-5 py-5">{props.children}</div>
    </section>
  );
}
