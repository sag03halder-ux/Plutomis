/**
 * The Goal of a follow-up written by AI ("Pluto follow-ups") is mandatory. Same rule and same wording as the server
 * (appwrite-functions/api-server src/lib/sop-follow-up.ts: goalProblem, AI_GOAL_REQUIRED_MESSAGE); a test compares the two. A fixed-template step has no goal.
 */
export const AI_GOAL_MAX = 300;
export const AI_GOAL_REQUIRED_MESSAGE = "Add a goal so the AI knows what this follow-up should do.";

export interface GoalStep {
  mode?: string | null;
  ai_goal?: string | null;
}

/** The message to show, or null when the step is fine. */
export function goalProblem<T extends object>(stepIn: T | null | undefined): string | null {
  const step = stepIn as GoalStep | null | undefined;
  if (step?.mode !== "ai_sop") return null;
  const goal = typeof step.ai_goal === "string" ? step.ai_goal.trim() : "";
  if (!goal) return AI_GOAL_REQUIRED_MESSAGE;
  if (goal.length > AI_GOAL_MAX) return `The goal can be at most ${AI_GOAL_MAX} characters.`;
  return null;
}

/** 0-based indexes of the steps that need a goal. */
export function stepsNeedingGoal<T extends object>(steps: T[] | null | undefined): number[] {
  return (steps ?? []).flatMap((s, i) => (goalProblem(s) ? [i] : []));
}
