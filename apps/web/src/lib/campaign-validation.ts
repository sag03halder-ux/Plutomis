/**
 * Same rule as the API (api-server lib/campaign-validation.ts): the Follow-up step switched on with no
 * follow-up message written means nobody is ever messaged after accepting. The API refuses to start
 * such a campaign; this lets the page say so first.
 */
function parseJson(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

export function followUpStepProblem(flowSettings: unknown, followUpMessages: unknown): string | null {
  const steps = parseJson(flowSettings);
  const step = Array.isArray(steps) ? steps.find((s: any) => s && s.id === "follow_up") : null;
  if (!step || (step as any).isActive !== true) return null;
  const messages = parseJson(followUpMessages);
  const hasMessage =
    Array.isArray(messages) &&
    messages.some((m: any) => String(m?.message ?? m?.text ?? "").trim().length > 0);
  if (hasMessage) return null;
  return "The Follow-up step is switched on but no follow-up message is written, so nobody would be messaged after accepting. Write a message in Campaign Flow → Follow-up, or switch the step off.";
}

const DAY_LABELS: Record<string, string> = {
  sunday: "Sunday", monday: "Monday", tuesday: "Tuesday", wednesday: "Wednesday",
  thursday: "Thursday", friday: "Friday", saturday: "Saturday",
};

/**
 * A schedule that can never send: no day switched on, or an active day whose end is not after its start.
 * The tab allowed both and the campaign then silently never ran. Null/absent hours are not a problem here
 * (the server treats them as always on); the Schedule tab saves explicit hours before this is checked.
 */
export function workingHoursProblem(raw: unknown): string | null {
  const hours = parseJson(raw);
  if (!hours || typeof hours !== "object") return null;
  const active = Object.entries(hours as Record<string, any>).filter(([, d]) => d && d.active === true);
  if (active.length === 0) return "No day is switched on in the Schedule tab, so the campaign would never send. Turn on at least one day.";
  for (const [day, d] of active) {
    if (String(d.to) <= String(d.from)) {
      return `${DAY_LABELS[day] ?? day}: the end time must be after the start time.`;
    }
  }
  return null;
}
