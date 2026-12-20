import { describe, expect, it } from "vitest";
import { buildSetupChecklist, setupProgress, startBlockers, type SetupInput } from "@/lib/campaign-setup";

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
