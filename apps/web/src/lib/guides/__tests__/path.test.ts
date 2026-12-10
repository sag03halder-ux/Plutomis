import { describe, expect, it } from "vitest";
import { EMPTY_SIGNALS, campaignFacts, derivePath, summarizePath, type PathSignals } from "../path";

const base: PathSignals = {
  linkedin: { total: 0, active: 0 },
  email: { total: 0, active: 0 },
  lists: { lists: 0, people: 0 },
  messages: { count: 0 },
  campaigns: { total: 0, withSequence: 0, started: 0 },
};
const by = (rows: ReturnType<typeof derivePath>) => Object.fromEntries(rows.map((r) => [r.id, r.status]));

describe("derivePath", () => {
  it("a brand new workspace: everything not yet, and LinkedIn is the next step", () => {
    const s = by(derivePath(base));
    expect(s).toEqual({ linkedin: "next", email: "todo", list: "todo", sequence: "todo", campaign: "todo", start: "todo", reply: "none" });
  });

  it("ticks what the workspace shows and moves Next on", () => {
    const rows = derivePath({
      linkedin: { total: 1, active: 1 },
      email: { total: 0, active: 0 },
      lists: { lists: 1, people: 40 },
      messages: { count: 2 },
      campaigns: { total: 1, withSequence: 1, started: 0 },
    });
    expect(by(rows)).toEqual({ linkedin: "done", email: "todo", list: "done", sequence: "done", campaign: "done", start: "next", reply: "none" });
    expect(rows[0]!.detail).toBe("1 account connected.");
    expect(rows[2]!.detail).toBe("40 people in 1 list.");
  });

  it("never makes the optional email step the Next step", () => {
    const rows = derivePath({ ...base, linkedin: { total: 1, active: 1 } });
    expect(rows.find((r) => r.status === "next")!.id).toBe("list");
    expect(rows.find((r) => r.id === "email")!.status).toBe("todo");
  });

  it("an account that needs a new sign in is flagged for attention, not called done", () => {
    const rows = derivePath({ ...base, linkedin: { total: 1, active: 0 } });
    const li = rows[0]!;
    expect(li.status).toBe("attention");
    expect(li.detail).toMatch(/sign in again/);
  });

  it("a list with nobody in it is not done", () => {
    const rows = derivePath({ ...base, lists: { lists: 2, people: 0 } });
    const l = rows.find((r) => r.id === "list")!;
    expect(l.status).not.toBe("done");
    expect(l.detail).toMatch(/nobody in it/);
  });

  it("a draft campaign counts as created but not started", () => {
    const s = by(derivePath({ ...base, campaigns: { total: 1, withSequence: 0, started: 0 } }));
    expect(s.campaign).toBe("done");
    expect(s.start).toMatch(/todo|next/);
  });

  it("NO SIGNAL: a request that failed gives the step no status at all, never 'not yet'", () => {
    const rows = derivePath(EMPTY_SIGNALS);
    expect(rows.every((r) => r.status === "none")).toBe(true);
    expect(rows.every((r) => r.detail === null)).toBe(true);
    expect(summarizePath(rows).unknown).toBe(true);
  });

  it("one unreadable source blanks only its own steps", () => {
    const rows = derivePath({ ...base, linkedin: null, campaigns: null, messages: null });
    const s = by(rows);
    expect(s.linkedin).toBe("none");
    expect(s.sequence).toBe("none");
    expect(s.campaign).toBe("none");
    expect(s.start).toBe("none");
    expect(s.list).toBe("next");
    expect(s.email).toBe("todo");
  });

  it("the sequence step is not 'not yet' when only one of its two sources could be read", () => {
    expect(by(derivePath({ ...base, messages: null }))["sequence"]).toBe("none");
    expect(by(derivePath({ ...base, campaigns: null }))["sequence"]).toBe("none");
    expect(by(derivePath({ ...base, messages: null, campaigns: { total: 1, withSequence: 1, started: 0 } }))["sequence"]).toBe("done");
    expect(by(derivePath({ ...base, campaigns: null, messages: { count: 3 } }))["sequence"]).toBe("done");
  });

  it("the reply step has no signal: it stays blank until the person ticks it", () => {
    expect(by(derivePath(base)).reply).toBe("none");
    const rows = derivePath(base, ["reply"]);
    const r = rows.find((x) => x.id === "reply")!;
    expect(r.status).toBe("done");
    expect(r.marked).toBe(true);
    expect(r.detail).toBe("Marked as done by you.");
  });

  it("a tick never overrides a real signal", () => {
    const rows = derivePath(base, ["linkedin", "list"]);
    expect(rows.find((r) => r.id === "linkedin")!.status).toBe("next");
    expect(rows.find((r) => r.id === "linkedin")!.marked).toBe(false);
  });
});

describe("summarizePath", () => {
  it("counts required steps only", () => {
    const rows = derivePath({ ...base, linkedin: { total: 1, active: 1 }, email: { total: 1, active: 1 } }, ["reply"]);
    const sum = summarizePath(rows);
    expect(sum).toMatchObject({ done: 2, total: 6, unknown: false });
  });
});

describe("campaignFacts", () => {
  it("reads rows as the API returns them (JSON strings included)", () => {
    const facts = campaignFacts([
      { status: "draft", follow_up_messages: "[]" },
      { status: "active", follow_up_messages: JSON.stringify([{ message: "Hi {{first_name}}" }]) },
      { status: "paused", message_template: "A note" },
      { status: "completed" },
    ]);
    expect(facts).toEqual({ total: 4, withSequence: 2, started: 3 });
  });
  it("an empty message or broken JSON is not a sequence", () => {
    expect(campaignFacts([{ status: "draft", follow_up_messages: JSON.stringify([{ message: "  " }]) }, { status: "draft", follow_up_messages: "{oops" }])).toEqual({ total: 2, withSequence: 0, started: 0 });
  });
  it("is null when the response is not a list (no signal)", () => {
    expect(campaignFacts(null)).toBeNull();
    expect(campaignFacts({ error: true })).toBeNull();
  });
  it("an empty workspace is a real zero, not an unknown", () => {
    expect(campaignFacts([])).toEqual({ total: 0, withSequence: 0, started: 0 });
  });
});
