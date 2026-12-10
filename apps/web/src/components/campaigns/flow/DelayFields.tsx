"use client";

/** Days and hours of a follow-up's delay, plus the sentence that says what they mean. */
import { NumberField } from "./FlowParts";
import { describeDelay } from "./flow-model";

export function FollowUpDelay({
  index,
  days,
  hours,
  onDays,
  onHours,
}: {
  index: number;
  days: number;
  hours: number;
  onDays: (v: string) => void;
  onHours: (v: string) => void;
}) {
  const after = index === 0 ? "after the lead connects" : "after the previous message";
  return (
    <div>
      <p className="mb-1.5 text-xs font-medium text-muted-foreground">Send</p>
      <div className="grid grid-cols-2 gap-2">
        <NumberField id="follow-up-days" label="Days" unit="days" min={0} value={days} onChange={onDays} />
        <NumberField id="follow-up-hours" label="Hours" unit="hrs" min={0} max={23} value={hours} onChange={onHours} />
      </div>
      <p className="mt-1.5 text-xs text-muted-foreground">
        {describeDelay(days, hours)} {after}. A reply from the lead stops the sequence.
      </p>
    </div>
  );
}
