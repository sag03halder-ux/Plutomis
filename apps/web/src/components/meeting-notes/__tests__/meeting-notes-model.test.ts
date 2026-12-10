import { describe, expect, it } from "vitest";
import { NAV_ALL, NAV_SECTIONS, activeNavUrl } from "@/components/nav-config";
import { SHORTCUTS } from "@/lib/shortcuts";
import { titleForPath } from "@/lib/page-title";
import { ApiError } from "@/lib/api/http";
import { meetingNotesErrorMessage, noteErrorText } from "@/lib/api/meeting-notes-api";
import { formatMinutes } from "../notes-ui";
import { clock, segmentAt, transcriptText } from "../Transcript";

describe("transcript text", () => {
  it("formats the clock with hours only when needed", () => {
    expect(clock(0)).toBe("00:00");
    expect(clock(65_000)).toBe("01:05");
    expect(clock(3_725_000)).toBe("1:02:05");
  });
  it("copies timestamped You and Them lines", () => {
    const text = transcriptText(
      [
        { seq: 0, start_ms: 4000, end_ms: 9000, channel: "you", text: "Hi Priya" },
        { seq: 1, start_ms: 9000, end_ms: 12000, channel: "them", text: "Hello" },
        { seq: 2, start_ms: 12000, end_ms: 13000, channel: "mix", text: "Both" },
      ],
      true,
    );
    expect(text).toBe("[00:04] You: Hi Priya\n[00:09] Them: Hello\n[00:12] Speaker: Both");
  });
  it("says how long a call was in words", () => {
    expect(formatMinutes(0)).toBe("");
    expect(formatMinutes(20_000)).toBe("under a minute");
    expect(formatMinutes(28 * 60_000)).toBe("28 min");
    expect(formatMinutes(62 * 60_000)).toBe("1 h 2 min");
    expect(formatMinutes(60 * 60_000)).toBe("1 h");
  });
});

describe("opening the transcript at a moment of the call", () => {
  const segs = [
    { seq: 0, start_ms: 4000, end_ms: 9000, channel: "you" as const, text: "a" },
    { seq: 1, start_ms: 9000, end_ms: 18000, channel: "them" as const, text: "b" },
    { seq: 2, start_ms: 18000, end_ms: 24000, channel: "you" as const, text: "c" },
  ];
  it("finds the line a timestamp falls in: the last line that started at or before it", () => {
    expect(segmentAt(segs, 4000)).toBe(0);
    expect(segmentAt(segs, 12000)).toBe(1);
    expect(segmentAt(segs, 18000)).toBe(2);
    expect(segmentAt(segs, 99_000)).toBe(2);
  });
  it("a moment before the first line opens at the first line, and nothing to open at gives no target", () => {
    expect(segmentAt(segs, 0)).toBe(0);
    expect(segmentAt(segs, null)).toBeNull();
    expect(segmentAt([], 5000)).toBeNull();
  });
});

describe("error words", () => {
  it("explains the refusals of the next actions in plain words", () => {
    for (const code of ["flags_unconfirmed", "email_not_confirmed", "slot_required", "slot_taken", "no_email_account", "recipient_blocked", "no_channel", "doc_required", "too_soon", "kind_off", "in_progress"]) {
      const msg = meetingNotesErrorMessage(new ApiError("server text", 422, code));
      expect(msg, code).not.toBe("server text");
      expect(msg).not.toMatch(/—/);
    }
  });
  it("explains the failure codes of a note", () => {
    expect(noteErrorText("no_speech")).toMatch(/No speech/);
    expect(noteErrorText("groq_500")).toMatch(/transcription service/);
    expect(noteErrorText("something_new", "Custom reason")).toBe("Custom reason");
    expect(noteErrorText(null)).toMatch(/Something went wrong/);
  });
  it("maps the server's codes to plain messages and keeps the server text otherwise", () => {
    expect(meetingNotesErrorMessage(new ApiError("x", 422, "booking_required"))).toMatch(/booked meeting/);
    expect(meetingNotesErrorMessage(new ApiError("x", 422, "consent_required"))).toMatch(/accept the recording notice/);
    expect(meetingNotesErrorMessage(new ApiError("x", 415, "unsupported_audio"))).toMatch(/webm, mp3, m4a, mp4 or wav/);
    expect(meetingNotesErrorMessage(new ApiError("Your workspace has used its 600 minutes", 402, "minutes_cap_reached"))).toBe("Your workspace has used its 600 minutes");
    expect(meetingNotesErrorMessage(new Error("boom"))).toBe("boom");
  });
});

describe("navigation", () => {
  it("Meeting notes is one item in the Workspace group, not a new group, and no URL or shortcut is used twice", () => {
    const workspace = NAV_SECTIONS.find((s) => s.label === "Workspace")!;
    expect(workspace.items.map((i) => i.title)).toContain("Meeting notes");
    expect(NAV_SECTIONS.map((s) => s.label)).toEqual(["", "Outreach", "Automation", "Workspace"]);
    const urls = NAV_ALL.flatMap((s) => s.items.map((i) => i.url));
    expect(new Set(urls).size).toBe(urls.length);
    const shortcuts = NAV_ALL.flatMap((s) => s.items.map((i) => i.shortcut)).filter(Boolean);
    expect(new Set(shortcuts).size).toBe(shortcuts.length);
    const ids = SHORTCUTS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(SHORTCUTS.find((s) => s.id === "go-meeting-notes")?.keys).toEqual(["G", "N"]);
  });
  it("keeps the item highlighted on a note and titles both routes", () => {
    expect(activeNavUrl("/meeting-notes")).toBe("/meeting-notes");
    expect(activeNavUrl("/meeting-notes/3f1c")).toBe("/meeting-notes");
    expect(titleForPath("/meeting-notes")).toBe("Meeting notes");
    expect(titleForPath("/meeting-notes/3f1c")).toBe("Meeting notes");
  });
});

import { parseOutreachParams, writeOutreachParams } from "@/components/crm/outreach-state";

describe("the Has meeting notes chip lives in the address", () => {
  it("is read only in the Outreach view and is absent when off", () => {
    expect(parseOutreachParams(new URLSearchParams("view=outreach&notes=1")).notes).toBe(true);
    expect("notes" in parseOutreachParams(new URLSearchParams("view=outreach"))).toBe(false);
    expect("notes" in parseOutreachParams(new URLSearchParams("notes=1"))).toBe(false);
    expect("notes" in parseOutreachParams(new URLSearchParams("view=outreach&notes=0"))).toBe(false);
  });
  it("is written, removed with the filters, and dropped when leaving the view", () => {
    const base = new URLSearchParams("view=outreach&status=replied");
    expect(writeOutreachParams(base, { notes: true }).get("notes")).toBe("1");
    expect(writeOutreachParams(new URLSearchParams("view=outreach&notes=1"), { notes: false }).has("notes")).toBe(false);
    expect(writeOutreachParams(new URLSearchParams("view=outreach&notes=1&status=replied"), { view: "all" }).has("notes")).toBe(false);
    expect(writeOutreachParams(base, { notes: true }).get("status")).toBe("replied");
  });
});
