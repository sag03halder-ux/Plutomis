import { describe, expect, it } from "vitest";
import { addressesToText, blockedReasonLabel, enableImages, formatThreadTime, humanSize, initialsOf, leavesFolder, messageFrameDoc, parseRecipients, participantsLabel, selectionAfterRemoval, sendFailureMessage, snoozePresets, stepSelection } from "../email-inbox";

describe("email inbox model", () => {
  it("formats times", () => {
    const now = new Date("2026-11-01T12:00:00");
    expect(formatThreadTime("2026-11-01T11:59:40", now)).toBe("now");
    expect(formatThreadTime("2026-11-01T11:30:00", now)).toBe("30m");
    expect(formatThreadTime("2026-11-01T08:00:00", now)).toBe("4h");
    expect(formatThreadTime("2026-10-31T20:00:00", now)).toBe("Yesterday");
    expect(formatThreadTime("2026-10-15T20:00:00", now)).toBe("Oct 15");
    expect(formatThreadTime("2025-10-15T20:00:00", now)).toBe("Oct 15, 2025");
  });

  it("labels participants without the mailbox itself", () => {
    const list = [{ address: "me@x.com", name: null }, { address: "ada@y.com", name: "Ada" }, { address: "bob@y.com", name: null }];
    expect(participantsLabel(list, "ME@x.com")).toBe("Ada +1");
    expect(participantsLabel([list[0]!], "me@x.com")).toBe("me@x.com");
    expect(participantsLabel([], "me@x.com")).toBe("me@x.com");
    expect(initialsOf("ada.lovelace@y.com")).toBe("AL");
    expect(initialsOf("Grace")).toBe("G");
  });

  it("moves the selection with j and k and after an archive", () => {
    const ids = ["a", "b", "c"];
    expect(stepSelection(ids, null, 1)).toBe("a");
    expect(stepSelection(ids, "a", 1)).toBe("b");
    expect(stepSelection(ids, "c", 1)).toBe("c");
    expect(stepSelection(ids, "a", -1)).toBe("a");
    expect(stepSelection([], "a", 1)).toBeNull();
    expect(selectionAfterRemoval(ids, "b")).toBe("c");
    expect(selectionAfterRemoval(ids, "c")).toBe("b");
    expect(selectionAfterRemoval(["a"], "a")).toBeNull();
  });

  it("offers sensible snooze times", () => {
    const morning = snoozePresets(new Date("2026-11-03T09:00:00")); // Tuesday
    expect(morning.map((p) => p.id)).toEqual(["later", "tomorrow", "weekend", "next-week"]);
    expect(morning[1]!.at.getHours()).toBe(8);
    expect(morning[2]!.at.getDay()).toBe(6);
    expect(morning[3]!.at.getDay()).toBe(1);
    const evening = snoozePresets(new Date("2026-11-07T18:00:00")); // Saturday evening
    expect(evening.map((p) => p.id)).toEqual(["tomorrow", "next-week"]);
    for (const p of [...morning, ...evening]) expect(p.at.getTime()).toBeGreaterThan(Date.now() - 365 * 86400_000);
  });

  it("parses recipients", () => {
    expect(parseRecipients(`Ada <ADA@x.com>, bob@y.com; bad, ada@x.com\nzed@z.io`)).toEqual(["ada@x.com", "bob@y.com", "zed@z.io"]);
    expect(addressesToText([{ address: "a@b.co", name: "A" }, { address: "c@d.co", name: null }])).toBe("A <a@b.co>, c@d.co");
  });

  it("only switches images on when asked, and the frame forbids scripts and remote content by default", () => {
    const html = `<img data-blocked-src="https://x.test/a.png">`;
    expect(enableImages(html)).toBe(`<img src="https://x.test/a.png">`);
    const off = messageFrameDoc(html, false);
    expect(off).toContain('img-src data:"');
    expect(off).not.toContain(` src="https://`);
    expect(off).toContain("default-src 'none'");
    const on = messageFrameDoc(html, true);
    expect(on).toContain("img-src data: https: http:");
    expect(on).toContain(`src="https://x.test/a.png"`);
  });

  it("says plainly why a send did not go out", () => {
    expect(sendFailureMessage("blocked", "suppressed", null)).toContain("asked not to be contacted");
    expect(sendFailureMessage("blocked", "daily_limit", null)).toContain("daily sending limit");
    expect(sendFailureMessage("failed", "send_failed", "550 no such user")).toBe("Not sent: 550 no such user");
    expect(sendFailureMessage("failed", "unknown_outcome", null)).toContain("Sent folder");
  });

  it("knows which marks remove a thread from a folder", () => {
    expect(leavesFolder("inbox", "archive")).toBe(true);
    expect(leavesFolder("inbox", "star")).toBe(false);
    expect(leavesFolder("starred", "unstar")).toBe(true);
    expect(leavesFolder("archived", "unarchive")).toBe(true);
    expect(leavesFolder("all", "archive")).toBe(false);
  });

  it("formats sizes and blocked reasons", () => {
    expect(humanSize(512)).toBe("512 B");
    expect(humanSize(2048)).toBe("2 KB");
    expect(humanSize(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(blockedReasonLabel("too_large")).toBe("too large to store");
    expect(blockedReasonLabel(null)).toBe("not stored");
  });
});
