"use client";

/** The settings of the timed steps (react, endorse, withdraw). The values shown and the limits are the ones the flow always had. */
import { SettingsPanel, NumberField } from "./FlowParts";
import { describeDelay, plural, type FlowStep } from "./flow-model";

export function DelayFields({
  step,
  title,
  daysFallback,
  hoursFallback,
  after,
  onChange,
}: {
  step: FlowStep;
  title: string;
  /** What the days input shows when the stored value is 0 or missing. */
  daysFallback: number;
  hoursFallback: number;
  /** Ends the sentence: "after reaching out". */
  after: string;
  onChange: (field: "days" | "hours", value: string) => void;
}) {
  const days = step.settings?.days || daysFallback;
  const hours = step.settings?.hours || hoursFallback;
  return (
    <SettingsPanel title={title}>
      <div className="grid max-w-md grid-cols-2 gap-3">
        <NumberField id={`${step.id}-days`} label="Days" unit={days === 1 ? "day" : "days"} min={0} max={30} value={days} onChange={(v) => onChange("days", v)} />
        <NumberField id={`${step.id}-hours`} label="Hours" unit={hours === 1 ? "hour" : "hours"} min={0} max={23} value={hours} onChange={(v) => onChange("hours", v)} />
      </div>
      <p className="mt-2.5 text-xs text-muted-foreground">
        {describeDelay(days, hours)} {after}
      </p>
    </SettingsPanel>
  );
}

const WITHDRAW_CHOICES = [3, 7, 14, 30] as const;

export function WithdrawField({ step, onChange }: { step: FlowStep; onChange: (value: string) => void }) {
  const id = `${step.id}-days`;
  const days = step.settings?.days || 7;
  return (
    <SettingsPanel title="Withdraw after">
      <label htmlFor={id} className="sr-only">
        Withdraw a pending request after
      </label>
      <select
        id={id}
        value={days}
        onChange={(e) => onChange(e.target.value)}
        className="h-11 w-full max-w-xs rounded-md border border-input bg-background px-3 text-sm text-foreground shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background sm:h-9"
      >
        {WITHDRAW_CHOICES.map((n) => (
          <option key={n} value={n}>
            {plural(n, "day")}
          </option>
        ))}
      </select>
      <p className="mt-2.5 text-xs text-muted-foreground">A request that has not been accepted by then is withdrawn.</p>
    </SettingsPanel>
  );
}
