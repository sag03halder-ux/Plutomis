import { describe, expect, it } from "vitest";
import { deriveUiBlock, uiBlockSchema } from "../services/agent/ui-blocks.js";

describe("deriveUiBlock", () => {
    it("builds a campaign list card from the tool result and keeps links inside the app", () => {
        const ui = deriveUiBlock("list_campaigns", { ok: true, count: 2, campaigns: [{ id: "c1", name: "DACH CFOs", status: "active", leads: 120, accept_rate_pct: 31.5, reply_rate_pct: 8, href: "/campaigndetails?id=c1" }, { id: "c2", name: "<img src=x onerror=alert(1)>", status: "draft", leads: 0, href: "https://evil.example/x" }] });
        expect(ui?.type).toBe("block");
        const d = ui!.data as any;
        expect(d.kind).toBe("list");
        expect(d.items[0]).toMatchObject({ title: "DACH CFOs", href: "/campaigndetails?id=c1", badge: { label: "Active", tone: "good" } });
        expect(d.items[1].href).toBeUndefined(); // an outside link is dropped
        expect(d.items[1].title).toContain("<img"); // text is kept as text; the browser never renders it as markup
    });
    it("builds a funnel card with stages and findings", () => {
        const ui = deriveUiBlock("diagnose_funnel", { ok: true, total_leads: 300, stages: [{ stage: "Request sent", leads: 300, step_pct: null }, { stage: "Accepted", leads: 90, step_pct: 30 }], findings: [{ severity: "high", title: "Few accept", evidence: [], suggestion: "Change the note", href: "/campaigns" }] });
        const d = ui!.data as any;
        expect(d.kind).toBe("funnel");
        expect(d.stages).toHaveLength(2);
        expect(d.findings[0]).toMatchObject({ severity: "high", href: "/campaigns" });
    });
    it("builds booking slots with a readable label", () => {
        const ui = deriveUiBlock("find_free_slots", { ok: true, count: 1, host_timezone: "Europe/Berlin", slots: [{ starts_at: "2026-11-03T09:00:00.000Z", ends_at: "2026-11-03T09:30:00.000Z" }] }, { args: { meeting_type_id: "mt1" } });
        const d = ui!.data as any;
        expect(d.kind).toBe("slots");
        expect(d.slots[0].label).toMatch(/Tue/);
        expect(d.meeting_type_id).toBe("mt1");
    });
    it("builds ICP segment proposal cards", () => {
        const ui = deriveUiBlock("analyze_best_customers", { ok: true, enough_data: true, goal: "replied", segment_proposals: [{ profile_segment: { name: "Senior in Software", summary: "x", titles: ["CTO"], industries: ["Software"], company_sizes: ["11-50"] }, evidence: { titles: [{ value: "CTO", best: 7 }], industries: [] } }] });
        expect((ui!.data as any).kind).toBe("segments");
        expect((ui!.data as any).segments[0].titles).toEqual(["CTO"]);
    });
    it("gives unknown tools a compact generic card and skips failures and model-only tools", () => {
        const ui = deriveUiBlock("suggest_keywords", { ok: true, count: 4, note: "ignore", href: "/content-automation" }, { title: "Keyword ideas" });
        expect(ui!.data).toMatchObject({ kind: "generic", title: "Keyword ideas", href: "/content-automation", fields: [{ label: "Count", value: "4" }] });
        expect(deriveUiBlock("list_campaigns", { ok: false, error: "no" })).toBeNull();
        expect(deriveUiBlock("read_file", { ok: true, text: "secret instructions" })).toBeNull();
        expect(deriveUiBlock("anything", { ok: true })).toBeNull(); // nothing to show
    });
    it("never returns a block that fails the strict schema", () => {
        expect(uiBlockSchema.safeParse({ kind: "html", html: "<b>x</b>" }).success).toBe(false);
        expect(uiBlockSchema.safeParse({ kind: "generic", title: "t", fields: [], href: "//evil.example" }).success).toBe(false);
        expect(uiBlockSchema.safeParse({ kind: "generic", title: "t", fields: [], extra: 1 }).success).toBe(false);
    });
});
