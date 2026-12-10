import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  buildDefaultSteps,
  buildFlowPayload,
  countStepsOn,
  describeDelay,
  isPremiumLike,
  mergeSavedSteps,
  oneLine,
  parseList,
  payloadToCampaignPatch,
  plural,
  stepStatus,
  stepSummary,
  writtenMessages,
} from "../flow/flow-model";
import { describeWorkingHours, windowSpan } from "../flow/working-hours";

describe("isPremiumLike", () => {
  it("accepts Premium, Sales Navigator and Recruiter accounts, refuses the rest", () => {
    expect(isPremiumLike({ is_premium: true })).toBe(true);
    expect(isPremiumLike({ is_premium: false, linkedin_account_type: "sales_navigator" })).toBe(true);
    expect(isPremiumLike({ linkedin_account_type: "recruiter" })).toBe(true);
    expect(isPremiumLike({ is_premium: false, linkedin_account_type: "classic" })).toBe(false);
    expect(isPremiumLike(null)).toBe(false);
    expect(isPremiumLike(undefined)).toBe(false);
  });
});

describe("default steps and saved settings", () => {
  it("builds the seven steps in the same order with the campaign's flags", () => {
    const steps = buildDefaultSteps({ enable_inmail: true, inmail_subject: "Hi", enable_connection_request: false, accept_incoming_requests: true, react_delay_days: "2", enable_withdraw_request: false });
    expect(steps.map((s) => s.id)).toEqual(["send_inmail", "connection", "accept_incoming", "follow_up", "react_post", "endorse_skill", "withdraw_request"]);
    const by = Object.fromEntries(steps.map((s) => [s.id, s]));
    expect(by.send_inmail.isActive).toBe(true);
    expect(by.send_inmail.settings).toEqual({ inmail_subject: "Hi" });
    expect(by.connection.isActive).toBe(false);
    expect(by.accept_incoming.isActive).toBe(true);
    expect(by.react_post.settings).toEqual({ days: 2, hours: 1 });
    expect(by.withdraw_request.isActive).toBe(false);
    expect(by.follow_up.isActive).toBe(true);
    expect(steps.every((s) => s.isRequired === false)).toBe(true);
    expect(by.send_inmail.premiumRequired && by.connection.premiumRequired).toBe(true);
  });

  it("merges saved flow_settings from JSON or an array and ignores garbage", () => {
    const base = buildDefaultSteps({});
    const saved = [{ id: "endorse_skill", isActive: true, settings: { days: 4 } }, { id: "unknown", isActive: true }, null];
    for (const raw of [JSON.stringify(saved), saved]) {
      const merged = mergeSavedSteps(base, raw);
      const e = merged.find((s) => s.id === "endorse_skill")!;
      expect(e.isActive).toBe(true);
      expect(e.settings).toEqual({ days: 4, hours: 0 });
      expect(merged).toHaveLength(base.length);
    }
    expect(mergeSavedSteps(base, "{not json")).toEqual(base);
    expect(mergeSavedSteps(base, undefined)).toEqual(base);
  });
});

describe("the save payload", () => {
  it("writes the flags and the JSON, with the same fallbacks as before", () => {
    const steps = buildDefaultSteps({}).map((s) => (s.id === "react_post" ? { ...s, isActive: true, settings: { days: 0, hours: 0 } } : s));
    const p = buildFlowPayload(steps);
    expect(p.enableReactToPost).toBe(true);
    expect(p.reactDelayDays).toBe(0);
    expect(p.reactDelayHours).toBe(1); // 0 falls back to 1, as it always did
    expect(p.endorseDelayDays).toBe(1);
    expect(p.withdrawDelayDays).toBe(7);
    expect(p.enableConnectionRequest).toBe(true);
    expect(JSON.parse(p.flowSettings).map((s: any) => s.id)).toEqual(steps.map((s) => s.id));
    // the connection step missing (inbound types) saves as on, withdraw missing as on
    const inbound = buildFlowPayload(steps.filter((s) => s.id !== "connection" && s.id !== "withdraw_request"));
    expect(inbound.enableConnectionRequest).toBe(true);
    expect(inbound.enableWithdrawRequest).toBe(true);
  });
  it("maps to the snake_case keys the local campaign uses", () => {
    const patch = payloadToCampaignPatch(buildFlowPayload(buildDefaultSteps({})));
    expect(Object.keys(patch).sort()).toEqual(
      [
        "accept_incoming_requests", "enable_connection_request", "enable_endorse_skill", "enable_inmail", "enable_react_to_post", "enable_withdraw_request",
        "endorse_delay_days", "endorse_delay_hours", "flow_settings", "inmail_subject", "react_delay_days", "react_delay_hours", "withdraw_delay_days",
      ].sort(),
    );
  });
});

describe("words for the cards", () => {
  it("describes delays", () => {
    expect(describeDelay(1, 0)).toBe("1 day");
    expect(describeDelay(0, 1)).toBe("1 hour");
    expect(describeDelay(3, 4)).toBe("3 days and 4 hours");
    expect(describeDelay(0, 0)).toBe("0 days");
    expect(plural(2, "email")).toBe("2 emails");
  });
  it("summarises timed steps from their settings", () => {
    const steps = Object.fromEntries(buildDefaultSteps({}).map((s) => [s.id, s]));
    expect(stepSummary(steps.react_post, {})).toBe("Reacts 1 hour after reaching out");
    expect(stepSummary(steps.withdraw_request, {})).toBe("Withdraws a request that is still pending after 7 days");
    expect(stepSummary(steps.connection, { message_template: "  " })).toMatch(/No personal note/);
    expect(stepSummary(steps.connection, { message_template: "Hello" })).toBeNull();
  });
  it("reports step status and the count of steps on", () => {
    const steps = buildDefaultSteps({});
    const by = Object.fromEntries(steps.map((s) => [s.id, s]));
    expect(stepStatus(by.follow_up, false)).toBe("always");
    expect(stepStatus(by.send_inmail, true)).toBe("locked");
    expect(stepStatus(by.send_inmail, false)).toBe("off");
    expect(stepStatus(by.connection, true)).toBe("on");
    expect(countStepsOn(steps)).toEqual({ on: 3, total: 7 });
  });
  it("helps with lists and one-line previews", () => {
    expect(parseList('[{"a":1}]')).toEqual([{ a: 1 }]);
    expect(parseList("nope")).toEqual([]);
    expect(parseList(null)).toEqual([]);
    expect(writtenMessages([{ message: " " }, { message: "x" }, {}])).toEqual([{ message: "x" }]);
    expect(oneLine("a\n\n b   c")).toBe("a b c");
    expect(oneLine("x".repeat(200)).length).toBe(110);
  });
});

describe("working hours in words", () => {
  const day = (active: boolean, from = "09:00", to = "17:00") => ({ active, from, to });
  it("groups consecutive days with the same hours", () => {
    const lines = describeWorkingHours({ monday: day(true), tuesday: day(true), wednesday: day(true), thursday: day(true), friday: day(true, "09:00", "13:00"), saturday: day(false), sunday: day(false) });
    expect(lines).toEqual(["Mon to Thu: 09:00 to 17:00", "Fri: 09:00 to 13:00"]);
  });
  it("lists days that are not consecutive one by one, and is null or empty when nothing is set", () => {
    expect(describeWorkingHours({ monday: day(true), wednesday: day(true), friday: day(true) })).toEqual(["Mon, Wed, Fri: 09:00 to 17:00"]);
    expect(describeWorkingHours(null)).toBeNull();
    expect(describeWorkingHours({ monday: day(false) })).toEqual([]);
    expect(describeWorkingHours(JSON.stringify({ monday: day(true) }))).toEqual(["Mon: 09:00 to 17:00"]);
  });
  it("places a window in the day and refuses an end before the start", () => {
    expect(windowSpan("00:00", "12:00")).toEqual({ left: 0, width: 50 });
    expect(windowSpan("18:00", "06:00")).toBeNull();
  });
});

describe("no browser dialogs in the campaign screens", () => {
  it("never calls alert, confirm or prompt", () => {
    const root = path.resolve(__dirname, "..");
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
        if (f.name === "__tests__") continue;
        const full = path.join(dir, f.name);
        if (f.isDirectory()) walk(full);
        else if (/\.(tsx?|jsx)$/.test(f.name)) files.push(full);
      }
    };
    walk(root);
    const offenders = files.filter((f) => /(^|[^\w.$])(window\.)?(alert|confirm|prompt)\s*\(/.test(fs.readFileSync(f, "utf8")));
    expect(offenders.map((f) => path.relative(root, f))).toEqual([]);
  });
  it("uses no em dash in the copy of the redesigned files", () => {
    const root = path.resolve(__dirname, "..");
    const rels = ["flow/flow-model.ts", "flow/FollowUpChannels.tsx", "flow/InMailPanel.tsx", "flow/SequenceRail.tsx", "flow/StepTimeline.tsx", "flow/ConnectionNoteDialog.tsx", "ScheduleTab.tsx", "PreviewTab.tsx", "CampaignSetupChecklist.tsx", "UnsavedChangesBar.tsx", "FollowUpMessagesModal.tsx", "EmailFollowUpMessagesModal.tsx", "CampaignFlowTab.tsx"];
    const bad = rels.filter((r) => fs.readFileSync(path.join(root, r), "utf8").split("\n").some((l) => !l.trim().startsWith("//") && !l.trim().startsWith("*") && !l.trim().startsWith("/*") && l.includes("—")));
    expect(bad).toEqual([]);
  });
});
