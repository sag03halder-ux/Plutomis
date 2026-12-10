import { describe, expect, it, vi } from "vitest";
import { QueryClient, MutationObserver } from "@tanstack/react-query";
import {
  MODAL_SECTIONS,
  assembleHeader,
  assembleLeadBlock,
  assembleLeadBlocks,
  crmAccess,
  isTypingTarget,
  leadActionRequest,
  leadActionsFor,
  neighbourRow,
  visibleSections,
} from "../lead-modal-model";
import { applyPersonPatch, personSaveOptions, type PersonPatch } from "../PersonDetailsFields";
import { scopeItems } from "../OutreachScopeList";
import { queryKeys } from "@/lib/query";
import type { OutreachLead, PersonDetail, PersonRow, Tag } from "@/lib/api/crm-api";

const DAY = 86_400_000;
const NOW = Date.parse("2026-10-31T12:00:00Z");
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();

const lead = (over: Partial<OutreachLead> = {}): OutreachLead => ({
  id: "l1",
  status: "connection_sent",
  campaign_id: "c1",
  campaign_name: "Q4 outreach",
  lead_sheet_id: "s1",
  sheet_name: "Founders",
  messages_sent: 2,
  last_activity_label: "Request sent",
  last_activity_at: ago(9),
  created_at: ago(20),
  sent_date: ago(9),
  total_score: 72,
  score_grade: "hot",
  ...over,
});

const row = (over: Partial<PersonRow> = {}): PersonRow => ({
  id: "p1", full_name: "Jane Doe", headline: "CTO", location: null, avatar_url: null, profile_url: null, company: { id: "co1", name: "Acme" }, company_name: "Acme",
  primary_email: null, owner_user_id: null, hidden: false, last_interaction_at: null, created_at: null, lead_count: 1, tags: [], properties: {},
  outreach: { status: "connection_sent", lead_count: 1, messages_sent: 2, last_activity_at: ago(9), last_activity_label: "Request sent", campaigns: [], leads: [lead()] },
  ...over,
});

describe("modal data assembly: the lead tracker side", () => {
  it("names the block after the campaign and shows the lead sheet under it", () => {
    const b = assembleLeadBlock(lead(), NOW);
    expect(b).toMatchObject({ title: "Q4 outreach", subtitle: "Founders", campaignName: "Q4 outreach", sheetId: "s1", sheetName: "Founders", status: "connection_sent", messagesSent: 2, score: 72, grade: "hot" });
  });
  it("a lead with no campaign is named after its sheet, and with neither says No campaign", () => {
    expect(assembleLeadBlock(lead({ campaign_name: null }), NOW)).toMatchObject({ title: "Founders", subtitle: null });
    expect(assembleLeadBlock(lead({ campaign_name: null, sheet_name: null }), NOW).title).toBe("No campaign");
  });
  it("waiting N days appears for a request still waiting after a week, and only then", () => {
    expect(assembleLeadBlock(lead(), NOW).waitingDays).toBe(9);
    expect(assembleLeadBlock(lead({ sent_date: ago(3) }), NOW).waitingDays).toBeNull();
    expect(assembleLeadBlock(lead({ status: "accepted" }), NOW).waitingDays).toBeNull();
  });
  it("lists the dates the lead has, oldest first: added, request sent, accepted, replied", () => {
    const b = assembleLeadBlock(lead({ status: "replied", accepted_date: ago(5), response_date: ago(1) }), NOW);
    expect(b.dates.map((d) => d.key)).toEqual(["added", "sent", "accepted", "replied"]);
    expect(assembleLeadBlock(lead({ sent_date: null, created_at: null }), NOW).dates).toEqual([]);
  });
  it("knows an ignored lead", () => {
    expect(assembleLeadBlock(lead({ status: "ignored" }), NOW).ignored).toBe(true);
    expect(assembleLeadBlock(lead(), NOW).ignored).toBe(false);
  });
  it("one block per lead of the person", () => {
    const r = row({ outreach: { ...row().outreach!, leads: [lead(), lead({ id: "l2", campaign_name: "Q3" })] } });
    expect(assembleLeadBlocks(r, NOW).map((b) => b.id)).toEqual(["l1", "l2"]);
    expect(assembleLeadBlocks({ outreach: null })).toEqual([]);
  });
});

describe("modal data assembly: header and the CRM side", () => {
  it("the header has the name, headline and company, and links to the full record", () => {
    const h = assembleHeader(row());
    expect(h).toMatchObject({ name: "Jane Doe", subtitle: "CTO · Acme", recordPath: "/crm/people/p1", noProfile: false });
  });
  it("a LinkedIn link comes from the profile url, else the slug identifier", () => {
    expect(assembleHeader(row({ profile_url: "https://www.linkedin.com/in/jane" })).linkedinUrl).toBe("https://www.linkedin.com/in/jane");
    const detail = { identifiers: [{ kind: "linkedin_slug", value: "jane-doe" }], profile_url: null } as unknown as PersonDetail;
    expect(assembleHeader(row(), detail).linkedinUrl).toBe("https://www.linkedin.com/in/jane-doe");
    expect(assembleHeader(row()).linkedinUrl).toBeNull();
  });
  it("a lead without a person ('No profile') still gets a header, from the lead data, and no record page", () => {
    const r = row({ id: "lead:l9", unlinked: true, full_name: "Sam", headline: null, company: null, company_name: null, outreach: { ...row().outreach!, leads: [lead({ headline: "Founder", current_company: "Globex", profile_picture_url: "http://x/p.png" })] } });
    expect(assembleHeader(r)).toMatchObject({ name: "Sam", subtitle: "Founder · Globex", avatarUrl: "http://x/p.png", recordPath: null, noProfile: true });
  });
  it("CRM details are editable for a person with a record, read-only for viewers, and absent for a lead with no record (explained, never invented)", () => {
    expect(crmAccess({ unlinked: false }, true)).toEqual({ kind: "editable" });
    expect(crmAccess({ unlinked: false }, false).kind).toBe("read_only");
    const none = crmAccess({ unlinked: true }, true);
    expect(none.kind).toBe("no_record");
    expect((none as { reason: string }).reason).toMatch(/LinkedIn profile id or an email/);
    expect(crmAccess({ unlinked: true }, false).kind).toBe("no_record");
  });
  it("roles: viewers have no lead actions, members may ignore, only the workspace owner may delete", () => {
    expect(leadActionsFor("viewer", false)).toEqual({ ignore: false, delete: false });
    expect(leadActionsFor("member", true)).toEqual({ ignore: true, delete: false });
    expect(leadActionsFor("admin", true)).toEqual({ ignore: true, delete: false });
    expect(leadActionsFor("owner", true)).toEqual({ ignore: true, delete: true });
    expect(leadActionsFor(null, true).delete).toBe(false);
  });
  it("sections: Actions only for people who may act and have leads; CRM always (it explains itself)", () => {
    expect(visibleSections(row(), true)).toEqual(MODAL_SECTIONS.map((s) => s.id));
    expect(visibleSections(row(), false)).toEqual(["outreach", "meetings", "email", "crm", "profile"]);
    // a person with no lead yet still has meetings (found by the person) and email threads linked to them
    expect(visibleSections({ outreach: null, unlinked: false }, true)).toEqual(["meetings", "email", "crm", "profile"]);
    // a lead without a person record: its own meetings and email threads (by lead), no person to edit
    expect(visibleSections(row({ unlinked: true }), true)).toEqual(MODAL_SECTIONS.map((s) => s.id));
  });
});

describe("lead actions", () => {
  it("Ignore, Stop ignoring and Delete are the existing bulk-action endpoint with one lead of its sheet", () => {
    const block = { id: "l1", sheetId: "s1" };
    expect(leadActionRequest("ignore", block)).toEqual({ lead_sheet_id: "s1", action: "ignore", lead_ids: ["l1"] });
    expect(leadActionRequest("unignore", block)?.action).toBe("unignore");
    expect(leadActionRequest("delete", block)?.action).toBe("delete");
  });
  it("a lead without a sheet cannot be acted on from here", () => {
    expect(leadActionRequest("ignore", { id: "l1", sheetId: null })).toBeNull();
  });
});

describe("keyboard: previous and next row", () => {
  const rows = [{ id: "a" }, { id: "b" }, { id: "c" }];
  it("moves between rows and stops at the ends", () => {
    expect(neighbourRow(rows, "b", 1)?.id).toBe("c");
    expect(neighbourRow(rows, "b", -1)?.id).toBe("a");
    expect(neighbourRow(rows, "a", -1)).toBeNull();
    expect(neighbourRow(rows, "c", 1)).toBeNull();
    expect(neighbourRow(rows, "zzz", 1)).toBeNull();
    expect(neighbourRow(rows, null, 1)).toBeNull();
  });
  it("does not react to keys typed into a field or a menu", () => {
    const el = (tagName: string, extra: Record<string, unknown> = {}) => ({ tagName, isContentEditable: false, getAttribute: () => null, closest: () => null, ...extra }) as unknown as EventTarget;
    expect(isTypingTarget(el("INPUT"))).toBe(true);
    expect(isTypingTarget(el("TEXTAREA"))).toBe(true);
    expect(isTypingTarget(el("DIV", { isContentEditable: true }))).toBe(true);
    expect(isTypingTarget(el("BUTTON", { getAttribute: (n: string) => (n === "role" ? "combobox" : null) }))).toBe(true);
    expect(isTypingTarget(el("DIV"))).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });
});

describe("rail names", () => {
  const data = {
    lists: [{ id: "s1", name: "QA sheet", lead_count: 60 }, { id: "s2", name: "PERF big sheet", lead_count: 3395 }],
    campaigns: [{ id: "c1", name: "QA campaign", status: "active", lead_count: 60 }, { id: "c2", name: "Draft", status: "draft", lead_count: 0 }],
  };
  it("lists the lead sheets or the campaigns with their lead counts, depending on the option", () => {
    expect(scopeItems(data, "sheets")).toEqual([{ id: "s1", name: "QA sheet", count: 60 }, { id: "s2", name: "PERF big sheet", count: 3395 }]);
    expect(scopeItems(data, "campaigns")).toEqual([{ id: "c1", name: "QA campaign", count: 60, active: true }, { id: "c2", name: "Draft", count: 0, active: false }]);
  });
  it("only a campaign gets the Active marker, and only when it is running", () => {
    expect(scopeItems(data, "sheets").some((i) => i.active)).toBe(false);
    expect(scopeItems(data, "campaigns").filter((i) => i.active).map((i) => i.id)).toEqual(["c1"]);
  });
  it("is searchable by name, ignoring case", () => {
    expect(scopeItems(data, "sheets", "perf").map((i) => i.id)).toEqual(["s2"]);
    expect(scopeItems(data, "campaigns", "  ZZZ ")).toEqual([]);
  });
  it("copes with an API that has no campaigns field yet, and with no data", () => {
    expect(scopeItems({ lists: data.lists }, "campaigns")).toEqual([]);
    expect(scopeItems(undefined, "sheets")).toEqual([]);
  });
});

describe("editable save paths: owner, tags and custom properties", () => {
  const tags: Tag[] = [{ id: "t1", name: "Hot", color: null }, { id: "t2", name: "Warm", color: null }];
  const person = { id: "p1", owner_user_id: null, tags: [tags[0]!], properties: { d1: "old", d2: 5 } } as unknown as PersonDetail;

  it("applies an owner, tag and property change at once, leaving the rest alone", () => {
    expect(applyPersonPatch(person, { owner_user_id: "u9" }, tags)).toMatchObject({ owner_user_id: "u9", tags: [tags[0]], properties: { d1: "old", d2: 5 } });
    expect(applyPersonPatch(person, { tag_ids: ["t1", "t2"] }, tags).tags.map((t) => t.id)).toEqual(["t1", "t2"]);
    expect(applyPersonPatch(person, { tag_ids: [] }, tags).tags).toEqual([]);
    expect(applyPersonPatch(person, { properties: { d1: "new" } }, tags).properties).toEqual({ d1: "new", d2: 5 });
    expect(applyPersonPatch(person, { owner_user_id: null }, tags).owner_user_id).toBeNull();
  });
  it("an unknown tag id is skipped instead of crashing the optimistic step", () => {
    expect(applyPersonPatch(person, { tag_ids: ["t1", "gone"] }, tags).tags.map((t) => t.id)).toEqual(["t1"]);
  });

  const run = async (update: (id: string, patch: PersonPatch) => Promise<PersonDetail>, patch: PersonPatch) => {
    const qc = new QueryClient();
    const key = queryKeys.crm.person("ws", "p1");
    qc.setQueryData(key, person);
    const notify = vi.fn();
    const seen: PersonDetail[] = [];
    const obs = new MutationObserver(qc, personSaveOptions({ qc, workspaceId: "ws", personId: "p1", tags, update, notify }));
    const done = obs.mutate(patch).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 0));
    seen.push(qc.getQueryData<PersonDetail>(key)!); // while the request is in flight
    return { qc, key, notify, done, seen };
  };

  it("shows the change while the request is in flight and keeps the server's answer after it", async () => {
    let finish!: (p: PersonDetail) => void;
    const update = vi.fn(() => new Promise<PersonDetail>((r) => { finish = r; }));
    const { qc, key, done, seen, notify } = await run(update, { properties: { d1: "new" } });
    expect(update).toHaveBeenCalledWith("p1", { properties: { d1: "new" } });
    expect(seen[0]!.properties.d1).toBe("new"); // optimistic
    finish({ ...person, properties: { d1: "new (server)" } } as PersonDetail);
    await done;
    expect(qc.getQueryData<PersonDetail>(key)!.properties.d1).toBe("new (server)");
    expect(notify).not.toHaveBeenCalled();
  });
  it("puts the old value back and tells the user when the save fails", async () => {
    const update = vi.fn(async () => { throw new Error("Forbidden"); });
    const { qc, key, done, notify } = await run(update, { owner_user_id: "u9" });
    await done;
    expect(qc.getQueryData<PersonDetail>(key)!.owner_user_id).toBeNull();
    expect(notify).toHaveBeenCalledWith("Could not save the change", "Forbidden");
  });
});
