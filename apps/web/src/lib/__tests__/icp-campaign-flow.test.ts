import { describe, expect, it } from "vitest";
import { filterFlowStepsByCampaignType, getCampaignTypeInfo, getEffectiveCampaignType, isOutboundType } from "../leadSheetType";

const STEPS = ["profile_view", "connection", "send_inmail", "withdraw_request", "accept_incoming", "follow_up", "email"].map((id) => ({ id }));
const ids = (type: string) => filterFlowStepsByCampaignType(STEPS, type).map((s) => s.id);

describe("the steps of a campaign that uses a Daily ICP leads sheet", () => {
  it("shows the connection request (with its note), InMail and withdraw steps, exactly like a LinkedIn search campaign", () => {
    expect(ids("icp_daily")).toEqual(ids("linkedin_search"));
    expect(ids("icp_daily")).toEqual(expect.arrayContaining(["connection", "send_inmail", "withdraw_request", "follow_up"]));
    expect(ids("icp_daily")).not.toContain("accept_incoming");
  });
  it("is an outbound type with its own name, not the first type in the list", () => {
    expect(isOutboundType("icp_daily")).toBe(true);
    expect(getCampaignTypeInfo("icp_daily")).toMatchObject({ value: "icp_daily", label: "Daily ICP leads" });
  });
  it("takes the type from the campaign or its sheet", () => {
    expect(getEffectiveCampaignType({ source_type: "icp_daily" }, null)).toBe("icp_daily");
    expect(getEffectiveCampaignType(null, { type: "icp_daily" })).toBe("icp_daily");
  });
  it("left the other types as they were", () => {
    expect(ids("existing_connections")).not.toContain("connection");
    expect(ids("incoming_invitations")).toContain("accept_incoming");
  });
});
