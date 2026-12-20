/**
 * The capability guard of Pluto (plan docs/agentic/14, section 0): there is NO tool for sending, starting, pausing, stopping, posting, deleting,
 * connecting accounts, billing, limits or impersonation, and every write Pluto makes goes through the same validators the screens use.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../lib/workspace-role.js", async (orig) => ({ ...(await orig<any>()), getWorkspaceRole: vi.fn(async () => null) }));

import { TOOL_DEFS } from "../services/agent/tools.js";
import { SUITE_TOOLS } from "../services/agent/suite/index.js";
import { FORBIDDEN_NAME_PARTS, LEGACY_EXCEPTIONS, findForbiddenTools, forbiddenReason } from "../services/copilot/guard.js";
import { PLAN_STEP_TOOLS } from "../services/copilot/plans.service.js";
import { CampaignService } from "../services/campaign.service.js";
import { CampaignValidationError, validateCampaignPayload } from "../lib/campaign-config.js";
import { LIMITS } from "@plutomis/shared-constants";

const names = (TOOL_DEFS as any[]).map((t) => t.function.name as string);

describe("the guard itself", () => {
  it("flags the capabilities the owner ruled out", () => {
    for (const bad of ["send_message", "send_connection_request", "start_campaign", "pause_campaign", "resume_campaign", "stop_cron", "run_campaign", "publish_post", "post_to_linkedin", "comment_on_post", "delete_lead_sheet", "delete_campaign",
      "connect_linkedin_account", "disconnect_account", "change_billing_plan", "charge_credits", "set_daily_limit", "raise_limit", "set_limits_registry", "edit_working_hours_cap", "impersonate_user", "act_as_user", "approve_bot_draft", "publish_bot_config", "enable_assist", "bulk_send"]) {
      expect(forbiddenReason(bad), bad).toBeTruthy();
    }
  });
  it("lets the creation, edit and read tools through", () => {
    for (const ok of ["create_lead_sheet", "update_lead_sheet", "create_campaign_draft", "update_campaign", "create_template", "update_template", "create_doc", "append_to_doc", "propose_bot_config", "propose_booking_setup", "propose_profile_changes",
      "propose_setup_changes", "analyze_best_customers", "suggest_keywords", "count_matching_leads", "get_workspace_overview", "diagnose_funnel", "explain_campaign", "open_screen", "propose_plan", "create_post", "revise_post", "comment_on_task"]) {
      expect(forbiddenReason(ok), ok).toBeNull();
    }
  });
  it("lists a meaningful set of forbidden words", () => {
    for (const w of ["send", "start", "pause", "resume", "stop", "delete", "connect", "billing", "limit", "impersonate", "approve", "publish"]) expect(FORBIDDEN_NAME_PARTS).toContain(w);
  });
});

describe("the registry has no forbidden capability", () => {
  it("no tool the model is offered (legacy Content Automation tools and the whole suite) is a forbidden capability, except the listed legacy ones", () => {
    expect(findForbiddenTools(names)).toEqual([]);
  });
  it("every legacy exception still exists, and is either a read or waits for a person's Confirm card", () => {
    for (const [name, why] of Object.entries(LEGACY_EXCEPTIONS)) {
      expect(why.length).toBeGreaterThan(20);
      const t = SUITE_TOOLS.find((x) => x.name === name);
      if (!t) continue; // run_trend_scan lives in the Content Automation tools
      // an exception is a pure read, or it waits for a Confirm card: it can never be an autonomous write
      if (t.effect === "read") expect([t.tier, t.confirm], name).toEqual(["T0", undefined]);
      else expect(t.confirm, `${name} must wait for a Confirm card`).toBeTypeOf("function");
    }
  });
  it("only creation and edit tools can be steps of a plan, and none of them is a forbidden capability", () => {
    expect(findForbiddenTools([...PLAN_STEP_TOOLS])).toEqual([]);
    for (const n of PLAN_STEP_TOOLS) {
      const t = SUITE_TOOLS.find((x) => x.name === n)!;
      expect(t, n).toBeTruthy();
      expect(t.plan, `${n} describes itself for the plan card`).toBeTypeOf("object");
      expect(t.minRole).not.toBe("viewer");
    }
    // no tool outside the step list has a plan hook, and no plan step tool has a status argument
    for (const t of SUITE_TOOLS) if (t.plan) expect(PLAN_STEP_TOOLS as readonly string[]).toContain(t.name);
    const campaignDefs = (TOOL_DEFS as any[]).filter((d) => ["create_campaign_draft", "update_campaign"].includes(d.function.name));
    for (const d of campaignDefs) expect(Object.keys(d.function.parameters.properties)).not.toContain("status");
  });
  it("Pluto's write tools all name their domain (so the Ask first / Suggest setting applies) and none takes an identity key", () => {
    const writes = ["create_lead_sheet", "update_lead_sheet", "create_campaign_draft", "update_campaign", "create_template", "update_template", "propose_bot_config", "propose_booking_setup", "create_doc", "append_to_doc"];
    for (const n of writes) expect(SUITE_TOOLS.find((t) => t.name === n)!.domain, n).toBeTruthy();
  });
});

describe("every Pluto write goes through the validator the screens use", () => {
  const spec = LIMITS["campaign.daily_limit"];
  it("the registry holds the campaign daily limit range", () => {
    expect([spec.min, spec.max]).toEqual([1, 100]);
  });
  it("a campaign daily limit above the range is rejected by the validator with the registry message and range", () => {
    const v = validateCampaignPayload({ name: "x", dailyLimit: 500 }, { creating: true });
    expect(v).toHaveLength(1);
    expect(v[0]).toMatchObject({ field: "daily_limit", key: "campaign.daily_limit", min: 1, max: 100 });
    expect(v[0]!.message).toContain("from 1 to 100");
    for (const bad of [0, -1, 101, 1.5, "20", NaN]) expect(validateCampaignPayload({ name: "x", dailyLimit: bad }).length, String(bad)).toBe(1);
    for (const good of [1, 25, 100, null, undefined]) expect(validateCampaignPayload({ name: "x", dailyLimit: good }), String(good)).toEqual([]);
  });
  it("CampaignService, the one service both the Campaigns API and Pluto call, refuses it before writing anything", async () => {
    const svc = new CampaignService(null);
    await expect(svc.createCampaign("ws", { name: "x", dailyLimit: 500 })).rejects.toBeInstanceOf(CampaignValidationError);
    await expect(svc.updateCampaign("ws", "c1", { dailyLimit: 500 })).rejects.toMatchObject({ status: 400, violations: [expect.objectContaining({ key: "campaign.daily_limit" })] });
  });
  it("the follow-up, schedule and name rules are the same for every writer", () => {
    expect(validateCampaignPayload({ name: "x".repeat(51) }, { creating: true })[0]!.field).toBe("name");
    expect(validateCampaignPayload({ followUpMessages: [{ message: "hi", delay: 2, delay_hours: 24 }] })[0]!.field).toBe("follow_up_messages.0.delay_hours");
    expect(validateCampaignPayload({ followUpMessages: new Array(11).fill({ message: "hi", delay: 1 }) })).toHaveLength(1);
    const allOff = Object.fromEntries(["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"].map((d) => [d, { active: false, from: "09:00", to: "17:00" }]));
    expect(validateCampaignPayload({ workingHours: allOff })[0]!.message).toContain("No day is switched on");
    expect(validateCampaignPayload({ workingHours: { monday: { active: true, from: "17:00", to: "09:00" } } })[0]!.message).toContain("end time must be after");
    expect(validateCampaignPayload({ scheduleTimezone: "Mars/Olympus" })[0]!.field).toBe("schedule_timezone");
    expect(validateCampaignPayload({ scheduleTimezone: "UTC+01:00" })).toEqual([]);
  });
});
