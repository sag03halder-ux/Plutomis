import { describe, expect, it } from "vitest";
import { buildSetupChecklist, campaignUsesDeckLink, setupProgress, startBlockers, type SetupInput } from "@/lib/campaign-setup";

const day = (active: boolean, from = "09:00", to = "17:00") => ({ active, from, to });
const hours = { monday: day(true), tuesday: day(false) };
const ready: SetupInput = { senderNames: ["QA Account"], hasLeadSheet: true, leadSheetName: "QA sheet", leadCount: 60, messageTemplate: "Hi", followUpProblem: null, workingHours: hours };
const by = (i: SetupInput, key: string) => buildSetupChecklist(i).find((x) => x.key === key)!;

describe("setup checklist", () => {
  it("is complete and has nothing blocking for a ready campaign", () => {
    const items = buildSetupChecklist(ready);
    expect(setupProgress(items)).toEqual({ done: 5, total: 5 });
    expect(startBlockers(items)).toEqual([]);
    expect(by(ready, "audience").detail).toBe("QA sheet, 60 leads");
  });
  it("blocks Start on exactly the three rules Start enforced: sender, follow-up message, hours that can send", () => {
    const bad: SetupInput = { ...ready, senderNames: [], followUpProblem: "x", workingHours: { monday: day(false) } };
    expect(startBlockers(buildSetupChecklist(bad)).map((x) => x.key)).toEqual(["sender", "follow_up", "hours"]);
    expect(startBlockers(buildSetupChecklist({ ...ready, workingHours: { monday: day(true, "17:00", "09:00") } })).map((x) => x.key)).toEqual(["hours"]);
  });
  it("advises but never blocks on audience, note and unset hours", () => {
    const sparse: SetupInput = { ...ready, hasLeadSheet: false, leadCount: 0, messageTemplate: "  ", workingHours: null };
    const items = buildSetupChecklist(sparse);
    expect(startBlockers(items)).toEqual([]);
    expect(items.filter((x) => !x.done).map((x) => x.key)).toEqual(["audience", "note", "hours"]);
    expect(by(sparse, "audience").tab).toBe("targeting");
    expect(by({ ...sparse, hasLeadSheet: true }, "audience").tab).toBe("audience");
    expect(by({ ...ready, leadCount: 1 }, "audience").detail).toBe("QA sheet, 1 lead");
  });
});

describe("pitch deck item", () => {
  it("appears only when a message uses the deck link and there is no deck; it never blocks Start and links to the Raise profile", () => {
    const items = buildSetupChecklist({ ...ready, usesDeckLink: true, hasDeck: false });
    expect(items.map((x) => x.key)).toEqual(["sender", "audience", "note", "follow_up", "hours", "deck"]);
    expect(items[items.length - 1]).toMatchObject({ key: "deck", done: false, blocking: false, href: "/raise/profile", action: "Upload your deck" });
    expect(items[items.length - 1]!.detail).not.toMatch(/[–—]/);
    expect(startBlockers(items)).toEqual([]);
  });
  it("is absent when the variable is not used, a deck exists, or it is not known yet (the counts of the checklist are unchanged)", () => {
    for (const over of [{ usesDeckLink: false, hasDeck: false }, { usesDeckLink: true, hasDeck: true }, { usesDeckLink: true, hasDeck: null }, {}]) {
      expect(setupProgress(buildSetupChecklist({ ...ready, ...over }))).toEqual({ done: 5, total: 5 });
    }
  });
  it("campaignUsesDeckLink reads the note, LinkedIn and email follow-ups (array or JSON string) and InMail", () => {
    expect(campaignUsesDeckLink({ message_template: "Hi {{deck_link}}" })).toBe(true);
    expect(campaignUsesDeckLink({ follow_up_messages: [{ message: "a" }, { message: "see {deck_link}" }] })).toBe(true);
    expect(campaignUsesDeckLink({ follow_up_messages: JSON.stringify([{ message: "see {{deck_link}}" }]) })).toBe(true);
    expect(campaignUsesDeckLink({ email_follow_up_messages: [{ subject: "x", body: "{{ Deck Link }}" }] })).toBe(true);
    expect(campaignUsesDeckLink({ inmail_message: "{{deck_link}}" })).toBe(true);
    expect(campaignUsesDeckLink({ message_template: "Hi", follow_up_messages: "not json", email_follow_up_messages: null })).toBe(false);
    expect(campaignUsesDeckLink(null)).toBe(false);
  });
});
