import { describe, expect, it } from "vitest";
import { groupMessages, splitBody, toEditable, toStored, dayLabel } from "../messages-model";
import { backoffDelay, keysForEvent } from "@/lib/realtime";
import type { CommsMessage } from "@/lib/api/comms-api";

const msg = (id: string, author: string, at: string, extra: Partial<CommsMessage> = {}): CommsMessage => ({
  id, seq: 1, conversation_id: "c", thread_root_id: null, author_kind: "user", author_user_id: author, body_md: id, deleted: false,
  edited_at: null, created_at: at, agent_requested: false, reply_count: 0, last_reply_at: null, reactions: [], ...extra,
});

describe("mentions round trip", () => {
  it("stores picked names as gp:user refs, longest name first, and leaves other @ text alone", () => {
    const picked = new Map([["Ann", "u1"], ["Ann Lee", "u2"]]);
    expect(toStored("hi @Ann Lee and @Ann, mail me @ home", picked)).toBe(
      "hi [Ann Lee](gp:user/u2) and [Ann](gp:user/u1), mail me @ home",
    );
    expect(toStored("@Annabel", picked)).toBe("@Annabel");
  });

  it("turns stored text back into editable text with the picks restored", () => {
    const { text, picked } = toEditable("ping [Bob](gp:user/b1) about [Q4](gp:campaign/c9)");
    expect(text).toBe("ping @Bob about [Q4](gp:campaign/c9)");
    expect([...picked]).toEqual([["Bob", "b1"]]);
  });

  it("splits stored text into text, people, records and the agent marker", () => {
    expect(splitBody("[Bob](gp:user/b1) see [C](gp:campaign/c1) @agent please")).toEqual([
      { kind: "user", id: "b1", label: "Bob" },
      { kind: "text", text: " see " },
      { kind: "record", type: "campaign", id: "c1", label: "C" },
      { kind: "text", text: " " },
      { kind: "agent", text: "@agent" },
      { kind: "text", text: " please" },
    ]);
  });
});

describe("groupMessages", () => {
  it("groups by day and hides the header for the same author within five minutes", () => {
    const runs = groupMessages([
      msg("a", "u1", "2026-10-30T09:00:00Z"),
      msg("b", "u1", "2026-10-30T09:02:00Z"),
      msg("c", "u1", "2026-10-30T09:20:00Z"),
      msg("d", "u2", "2026-10-30T09:21:00Z"),
      msg("e", "u2", "2026-10-31T09:21:00Z"),
    ]);
    expect(runs.length).toBeGreaterThanOrEqual(2);
    const flat = runs.flatMap((r) => r.items.map((i) => [i.message.id, i.showHeader]));
    expect(flat).toEqual([["a", true], ["b", false], ["c", true], ["d", true], ["e", true]]);
  });

  it("labels today and yesterday", () => {
    const now = new Date(2026, 9, 31, 12);
    expect(dayLabel("2026-10-31", now)).toBe("Today");
    expect(dayLabel("2026-10-30", now)).toBe("Yesterday");
  });
});

describe("realtime helpers", () => {
  it("maps events to the queries they make stale", () => {
    expect(keysForEvent({ event: "notification.created", data: {} }, "w", "u")).toEqual([["notifications", "u"]]);
    expect(keysForEvent({ event: "message.created", data: { conversation_id: "c1" } }, "w", "u")).toContainEqual(["comms", "w", "messages", "c1"]);
    expect(keysForEvent({ event: "comment.changed", data: { parent_type: "campaign", parent_id: "x" } }, "w", "u")).toEqual([["comms", "w", "record", "campaign", "x"]]);
    expect(keysForEvent({ event: "nonsense", data: {} }, "w", "u")).toEqual([]);
  });

  it("backs off exponentially with jitter, capped at 30 seconds", () => {
    expect(backoffDelay(1, () => 1)).toBe(2000);
    expect(backoffDelay(1, () => 0)).toBe(1000);
    expect(backoffDelay(3, () => 1)).toBe(8000);
    expect(backoffDelay(20, () => 1)).toBe(30000);
    expect(backoffDelay(0, () => 0)).toBeGreaterThanOrEqual(500);
  });
});
