import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { ReactNode } from "react";
import { FindingCard } from "../FindingCard";
import { EntryCard } from "../FillReview";
import { AREA_ORDER, SEVERITY_LABEL, listText, modelStateText, plural, scoreTone } from "../format";
import type { Finding, ProposalEntry } from "@/lib/api/brain-check-api";

const html = (node: ReactNode) => renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>);
const noop = () => undefined;

const finding = (over: Partial<Finding> = {}): Finding => ({
  id: "f1", fingerprint: "fp", check_id: "pricing.mismatch", area: "pricing", area_label: "Pricing", severity: "high", title: "The bot's price differs from the SOP", detail: "The bot says USD 99; the SOP says USD 149.",
  evidence: { expected: { label: "SOP: Pricing", quote: "The Growth plan costs USD 149 per month", source: { doc_id: "d1", doc_title: "Pricing", doc_version: 4, chunk_index: 1 } }, actual: { label: "Bot price item", text: "USD 99 per month", href: "/bot" } },
  fix: { kind: "pricing_item_update", label: "Change it to USD 149" }, status: "open", snoozed_until: null, first_seen_at: null, last_seen_at: null, resolved_at: null, decided_by: null, decided_at: null, fix_action_id: null, is_new: true, ...over,
});
const card = (f: Finding, o: { canRun?: boolean; canApply?: boolean } = {}) => html(<FindingCard f={f} canRun={o.canRun ?? true} canApply={o.canApply ?? true} busy={false} onFix={noop} onDismiss={noop} onSnooze={noop} onReopen={noop} />);

describe("FindingCard", () => {
  it("shows the severity word, the evidence on both sides with links, and the fix button", () => {
    const out = card(finding());
    expect(out).toContain("High");
    expect(out).toContain("The bot&#x27;s price differs from the SOP");
    expect(out).toContain("The Growth plan costs USD 149 per month");
    expect(out).toContain('href="/docs/d1"');
    expect(out).toContain("Pricing (version 4)");
    expect(out).toContain("USD 99 per month");
    expect(out).toContain('href="/bot"');
    expect(out).toContain("Change it to USD 149");
    expect(out).toContain("Snooze");
    expect(out).toContain("Dismiss");
    expect(out).toContain("New");
  });
  it("a member can dismiss and snooze but the fix button is disabled and says who can apply it", () => {
    const out = card(finding(), { canApply: false });
    expect(out).toMatch(/<button[^>]*disabled[^>]*>(?:(?!<\/button>).)*Change it to USD 149/s);
    expect(out).toContain("Ask an admin to apply the fix");
  });
  it("a viewer gets no buttons that change anything", () => {
    const out = card(finding(), { canRun: false, canApply: false });
    expect(out).not.toContain("Dismiss");
    expect(out).not.toContain("Snooze");
  });
  it("a contradiction shows both quotes and no fix; a dismissed finding offers Reopen", () => {
    const c = card(finding({ fix: null, evidence: { expected: { label: "SOP: A", quote: "Plan costs 99" }, other: { label: "SOP: B", quote: "Plan costs 149" } } }));
    expect(c).toContain("Plan costs 99");
    expect(c).toContain("Plan costs 149");
    expect(c).not.toContain("Fix");
    const d = card(finding({ status: "dismissed" }));
    expect(d).toContain("Dismissed");
    expect(d).toContain("Reopen");
    expect(d).not.toContain("Change it to");
  });
});

const entry = (over: Partial<ProposalEntry> = {}): ProposalEntry => ({
  id: "e1", fingerprint: "fp", label: "What we do", section: "company", field: "what_we_do", value_kind: "text", current: "", proposed: "We sell an AI sales assistant", confidence: "high",
  sources: [{ doc_id: "d1", doc_title: "Company SOP", doc_version: 3, chunk_index: 0, quote: "We sell an AI sales assistant to B2B software companies" }], decision: { status: "pending" }, ...over,
});
const row = (e: ProposalEntry, canDecide = true) => html(<EntryCard e={e} canDecide={canDecide} busy={false} onAccept={noop} onDismiss={noop} />);

describe("EntryCard (the review of one proposed field)", () => {
  it("shows now against proposed with the quote and its document, and Accept, Edit, Dismiss", () => {
    const out = row(entry());
    expect(out).toContain("Your profile now");
    expect(out).toContain("(empty)");
    expect(out).toContain("We sell an AI sales assistant");
    expect(out).toContain("We sell an AI sales assistant to B2B software companies");
    expect(out).toContain('href="/docs/d1"');
    expect(out).toContain("Company SOP (version 3, passage 1)");
    for (const w of ["Accept", "Edit", "Dismiss"]) expect(out).toContain(w);
    expect(out).toContain("high confidence");
  });
  it("lists mark what is new and an applied field is collapsed to its state", () => {
    const l = row(entry({ label: "Job titles", value_kind: "list", current: ["VP Sales"], proposed: ["VP Sales", "Head of Revenue"] }));
    expect(l).toContain("Head of Revenue");
    expect(l).toContain("border-primary/40 bg-primary/10");
    const done = row(entry({ decision: { status: "applied", edited: true } }));
    expect(done).toContain("Applied, edited");
    expect(done).not.toContain("Accept");
  });
  it("a viewer or member sees the proposal but no decision buttons", () => {
    const out = row(entry(), false);
    expect(out).toContain("Only admins and owners can accept or dismiss fields");
    expect(out).not.toContain(">Accept<");
  });
  it("a price item says plainly whether the bot can quote it", () => {
    const base = { label: "Price item", section: undefined, field: undefined, value_kind: undefined, area: "knowledge" as const, fix_kind: "knowledge_item_create", payload: { item_kind: "pricing_item", title: "Growth plan" }, current: null, proposed: "Growth plan\nPer seat\nPrice: USD 99" };
    expect(row(entry({ ...base, quote_eligible: true }))).toContain("Let the bot quote this price");
    expect(row(entry({ ...base, quote_eligible: false }))).toContain("will not be able to quote it");
  });
  it("an info only suggestion links to where to act and can only be dismissed", () => {
    const out = row(entry({ label: "Meeting type for Agencies", section: undefined, field: undefined, value_kind: undefined, area: "booking", payload: { info_only: true, href: "/calendar?tab=settings" }, current: "No meeting type", proposed: "Create one", sources: [] }));
    expect(out).toContain('href="/calendar?tab=settings"');
    expect(out).toContain("Done, dismiss");
    expect(out).not.toContain(">Accept<");
  });
});

describe("format helpers", () => {
  it("tone by score, labels, plurals and list text", () => {
    expect(scoreTone(90)).toBe("success");
    expect(scoreTone(60)).toBe("warning");
    expect(scoreTone(20)).toBe("danger");
    expect(scoreTone(null)).toBe("neutral");
    expect(SEVERITY_LABEL.info).toBe("Note");
    expect(AREA_ORDER[0]).toBe("messaging");
    expect(plural(1, "finding", "findings")).toBe("1 finding");
    expect(plural(1200, "finding", "findings")).toBe("1,200 findings");
    expect(listText(["a", "b"])).toBe("a, b");
    expect(listText(null)).toBe("");
    expect(modelStateText("budget")).toMatch(/budget/);
    expect(modelStateText("not_requested")).toMatch(/Deterministic/);
  });
  it("no copy uses an em dash", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const dir = path.resolve(__dirname, "..");
    for (const f of fs.readdirSync(dir).filter((x) => /\.(tsx?|ts)$/.test(x))) expect(fs.readFileSync(path.join(dir, f), "utf8"), f).not.toMatch(new RegExp(String.fromCharCode(0x2014)));
  });
});
