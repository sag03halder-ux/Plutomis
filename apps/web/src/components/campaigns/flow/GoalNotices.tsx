"use client";

/**
 * The Goal of a step written by AI is required (lib/follow-up-goal.ts). What the follow-up editors say about it: the reason the Save button is
 * blocked, and, for a campaign that already has AI steps without a goal, a banner that says so and takes the person to each step.
 */
import { Button } from "@/components/ui/button";
import { InlineNotice } from "./FlowParts";

/** "1", "1 and 3", "1, 2 and 3" (1-based). */
const numbers = (idx: number[]) => {
  const n = idx.map((i) => String(i + 1));
  return n.length <= 1 ? n.join("") : `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`;
};

/** Why Save is blocked, in words: "Add a goal to message 2 to save." */
export function goalSaveReason(needIdx: number[], noun: string): string {
  return `Add a goal to ${noun}${needIdx.length > 1 ? "s" : ""} ${numbers(needIdx)} to save.`;
}

export function GoalBanner({ needIdx, noun, onGo }: { needIdx: number[]; noun: string; onGo: (index: number) => void }) {
  const n = needIdx.length;
  return (
    <div data-testid="goal-banner">
      <InlineNotice tone="warning" role="status">
        <p className="font-medium">{n === 1 ? "1 step needs a goal" : `${n} steps need a goal`}</p>
        <p className="mt-0.5 text-xs">
          {n === 1 ? "This follow-up was" : "These follow-ups were"} set up before a goal was required. {n === 1 ? "It keeps" : "They keep"} sending as before. To save changes or start the campaign, add a goal to {n === 1 ? "it" : "each"}.
        </p>
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {needIdx.map((i) => (
            <Button key={i} type="button" variant="outline" size="sm" className="h-9 sm:h-8" onClick={() => onGo(i)}>
              Go to {noun} {i + 1}
            </Button>
          ))}
        </div>
      </InlineNotice>
    </div>
  );
}
