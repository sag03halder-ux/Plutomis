/**
 * Recruit agency mode in the web app model: with agency mode off the sidebar, command menu, board columns and the job form's request are exactly as
 * before; with it on, the Recruit group lists the agency pages, the board has the agency columns, and the job form sends the client. Money and fee words.
 */
import { describe, expect, it } from "vitest";
import { RECRUIT_AGENCY_SECTIONS, RECRUIT_SECTIONS, activeNavUrl, commandPages, sectionsForSuite } from "@/components/nav-config";
import { bodyOf } from "@/components/recruit/JobForm";
import { problemsOf as clientProblems, bodyOf as clientBody } from "@/components/recruit/agency/ClientForm";
import { AGENCY_BOARD_STAGES, BOARD_STAGES, boardStages } from "@/lib/recruit";
import { feeTermsText, moneyText, monthLabel } from "@/lib/recruit-agency";

describe("agency mode off: Recruit as before", () => {
  it("sidebar, command menu and columns are the in-house ones", () => {
    for (const funding of [false, true]) {
      expect(sectionsForSuite("recruit", { funding, recruit: true, agency: false })).toBe(RECRUIT_SECTIONS);
      expect(sectionsForSuite("recruit", { funding, recruit: true })).toBe(RECRUIT_SECTIONS);
      expect(commandPages({ funding, recruit: true, agency: false })).toEqual(commandPages({ funding, recruit: true }));
      // agency mode without the Recruit suite changes nothing either
      expect(sectionsForSuite("outreach", { funding, recruit: false, agency: true })).toBe(sectionsForSuite("outreach", { funding }));
    }
    expect(boardStages(false)).toBe(BOARD_STAGES);
  });
  it("the job form's request has no client field", () => {
    const f: any = { title: "X", status: "draft", location_text: "", locations: [], workplace: null, employment_type: null, seniority: null, min_years: "", max_years: "", description: "", must_haves: [], nice_to_haves: [], salary_min: "", salary_max: "", salary_currency: "", salary_period: "year", hiring_manager_id: null, hiring_manager_name: "", linkedin_account_id: null, meeting_type_id: null, client_id: "c1" };
    expect("client_id" in bodyOf(f)).toBe(false);
    expect(bodyOf(f, true).client_id).toBe("c1");
  });
});

describe("agency mode on", () => {
  it("the Recruit group lists Jobs, Clients, Talent pool, Placements and Find clients; other groups are shared", () => {
    const sections = sectionsForSuite("recruit", { recruit: true, agency: true });
    expect(sections).toBe(RECRUIT_AGENCY_SECTIONS);
    expect(sections.find((s) => s.label === "Recruit")!.items.map((i) => i.title)).toEqual(["Jobs", "Clients", "Talent pool", "Placements", "Find clients"]);
    expect(sections.length).toBe(RECRUIT_SECTIONS.length);
    expect(activeNavUrl("/recruit/clients/abc", sections)).toBe("/recruit/clients");
    expect(activeNavUrl("/recruit/jobs/1", sections)).toBe("/recruit");
    expect(commandPages({ recruit: true, agency: true }).filter((p) => p.group === "Recruit").map((p) => p.url)).toEqual(["/recruit", "/recruit/clients", "/recruit/pool", "/recruit/placements", "/recruit/find-clients"]);
  });
  it("the board has the client columns", () => {
    expect(boardStages(true)).toBe(AGENCY_BOARD_STAGES);
    expect(AGENCY_BOARD_STAGES).toEqual(["sourced", "contacted", "replied", "screening", "submitted", "client_interview", "offer", "placed", "rejected", "client_rejected"]);
  });
  it("money, fee and month words", () => {
    expect(moneyText({ EUR: 22000, USD: 5000 })).toBe("EUR 22,000 + USD 5,000");
    expect(moneyText({})).toBe("None yet");
    expect(feeTermsText({ type: "percent", percent: 20, fixed: null, currency: "EUR" })).toBe("20% of first year salary");
    expect(feeTermsText({ type: "fixed", percent: null, fixed: 15000, currency: "EUR" })).toBe("Fixed fee EUR 15,000");
    expect(feeTermsText({ type: null, percent: null, fixed: null, currency: null })).toBe("No fee terms yet");
    expect(monthLabel("2026-03")).toBe("Mar 2026");
  });
  it("the client form: fee rules and the request", () => {
    const base: any = { name: "Acme", website: "", status: "active", fee_type: "percent", fee_percent: "", fee_fixed: "", fee_currency: "", guarantee_days: "", notes: "", contacts: [], linkedin_company_id: "" };
    expect(clientProblems(base).fee_percent).toBeTruthy();
    expect(clientProblems({ ...base, fee_percent: "20", guarantee_days: "900" }).guarantee_days).toBeTruthy();
    expect(clientProblems({ ...base, fee_percent: "20", contacts: [{ name: "A", email: "nope", title: null, phone: null }] }).contacts).toBeTruthy();
    expect(clientBody({ ...base, fee_percent: "20", fee_fixed: "999", fee_currency: "eur", contacts: [{ name: " Robin ", email: "", title: null, phone: null }, { name: "", email: null, title: null, phone: null }] })).toEqual({
      name: "Acme", website: null, status: "active", fee_type: "percent", fee_percent: 20, fee_fixed: null, fee_currency: "EUR", guarantee_days: null, notes: null, contacts: [{ name: "Robin", title: null, email: null, phone: null }],
    });
  });
});
