/**
 * Recruit agency mode, pure parts: the stage sets and how each mode reads the other's stages (in-house is #233 exactly), outreach moves in agency mode,
 * the fee and guarantee maths, the revenue summary, the client duplicate keys, the share token and the public candidate (only chosen fields, names hidden),
 * and a LinkedIn job posting as Find clients shows it.
 */
import { describe, expect, it } from "vitest";
import { STAGES, effectiveStage } from "../services/recruit/stages.js";
import { AGENCY_STAGES, checkMoveIn, effectiveStageIn, stageLabel, viewReason, viewStage } from "../services/recruit/agency-stages.js";
import { clientNameKey, computeFee, domainOf, guaranteeEnd, summarize } from "../services/recruit/fees.js";
import { DEFAULT_FIELDS, TOKEN_RE, cleanFields, hashToken, newToken, publicCandidate } from "../services/recruit/shortlists.service.js";
import { toHiringRole } from "../services/recruit/bd.service.js";
import { profileForAdd } from "../services/recruit/pool.service.js";
import { entriesFromLeads, normalizePhone, planList, sourceOfLead, withOnePrimary } from "../services/recruit/contacts.service.js";
import { toCandidateProfile } from "../services/recruit/profile.js";

describe("stages per mode", () => {
    it("in-house reads every in-house stage as itself and behaves exactly like effectiveStage", () => {
        const leads = [null, { contacted: true }, { replied: true }, { contacted: true, replied: true }];
        for (const s of STAGES) {
            expect(viewStage(s, "in_house")).toBe(s);
            for (const l of leads) expect(effectiveStageIn(s, l, "in_house")).toEqual(effectiveStage(s, l));
        }
        expect(viewStage("bogus", "in_house")).toBe("sourced");
    });
    it("each mode reads the other's stages as its nearest own stage", () => {
        expect(viewStage("interview", "agency")).toBe("client_interview");
        expect(viewStage("hired", "agency")).toBe("placed");
        expect(viewStage("submitted", "in_house")).toBe("screening");
        expect(viewStage("client_interview", "in_house")).toBe("interview");
        expect(viewStage("placed", "in_house")).toBe("hired");
        expect(viewStage("client_rejected", "in_house")).toBe("rejected");
        for (const s of AGENCY_STAGES) expect(viewStage(s, "agency")).toBe(s);
    });
    it("agency outreach: moves Sourced forward to Contacted and Replied only, never a candidate with the client, placed or out", () => {
        expect(effectiveStageIn("sourced", { replied: true }, "agency")).toEqual({ stage: "replied", auto: true });
        expect(effectiveStageIn("screening", { replied: true }, "agency")).toEqual({ stage: "screening", auto: false });
        for (const s of ["submitted", "client_interview", "offer", "placed", "rejected", "client_rejected"]) expect(effectiveStageIn(s, { replied: true }, "agency").auto).toBe(false);
    });
    it("moves check the stage set of the mode and the reason list of the rejection", () => {
        expect(checkMoveIn("in_house", "placed", null)).toBe("Choose a stage");
        expect(checkMoveIn("agency", "hired", null)).toBe("Choose a stage");
        expect(checkMoveIn("agency", "client_rejected", "culture")).toBeNull();
        expect(checkMoveIn("agency", "client_rejected", "no_reply")).toMatch(/client's reason/);
        expect(checkMoveIn("agency", "rejected", "culture")).toMatch(/rejection reason/);
        expect(viewReason("culture", "rejected")).toBeNull();
        expect(stageLabel("client_interview")).toBe("Client interview");
        expect(stageLabel("interview")).toBe("Interview");
    });
});

describe("fees, guarantee, revenue", () => {
    it("percent of salary, fixed, and nothing to work out", () => {
        expect(computeFee({ fee_type: "percent", fee_percent: 18.5, fee_fixed: null }, 120000)).toBe(22200);
        expect(computeFee({ fee_type: "fixed", fee_percent: null, fee_fixed: 9000 }, null)).toBe(9000);
        expect(computeFee({ fee_type: "percent", fee_percent: 20, fee_fixed: null }, null)).toBeNull();
        expect(computeFee(null, 100000)).toBeNull();
    });
    it("guarantee end is the start plus the days (UTC), across a leap day", () => {
        expect(guaranteeEnd("2028-02-01", 30)).toBe("2028-03-02");
        expect(guaranteeEnd("2026-03-02", 90)).toBe("2026-05-31");
        expect(guaranteeEnd("2026-03-02", 0)).toBeNull();
        expect(guaranteeEnd("March", 30)).toBeNull();
    });
    it("summary adds each currency on its own, per month, client and recruiter", () => {
        const s = summarize([
            { start_date: "2026-01-10", client_id: "a", client_name: "A", recruiter_id: "r1", currency: "EUR", fee_amount: 100, invoice_status: "paid" },
            { start_date: "2026-01-20", client_id: "a", client_name: "A", recruiter_id: "r2", currency: "USD", fee_amount: 50, invoice_status: "sent" },
            { start_date: "2026-02-01", client_id: null, client_name: null, recruiter_id: "r1", currency: "EUR", fee_amount: null, invoice_status: "not_sent" },
        ]);
        expect(s.totals).toEqual({ placements: 3, fees: { EUR: 100, USD: 50 }, paid: { EUR: 100 }, unpaid: { USD: 50 } });
        expect(s.by_month).toEqual([{ month: "2026-01", placements: 2, fees: { EUR: 100, USD: 50 } }, { month: "2026-02", placements: 1, fees: {} }]);
        expect(s.by_client.map((c) => c.name)).toEqual(["A", "No client"]);
        expect(s.by_recruiter[0]).toEqual({ recruiter_id: "r1", placements: 2, fees: { EUR: 100 } });
    });
    it("client keys: the same company in different spellings, and a usable website", () => {
        expect(clientNameKey("ACME, Inc.")).toBe(clientNameKey("Acme"));
        expect(clientNameKey("Müller GmbH")).toBe("muller");
        expect(clientNameKey("The Company")).toBe("the company");
        expect(domainOf("https://www.Acme.com/jobs")).toBe("acme.com");
        expect(domainOf("acme.io")).toBe("acme.io");
        expect(domainOf("javascript:alert(1)")).toBeNull();
        expect(domainOf("localhost")).toBeNull();
    });
});

describe("the share token and the public candidate", () => {
    it("tokens are 256 random bits in base64url, hashed with SHA-256", () => {
        const a = newToken(), b = newToken();
        expect(a).toMatch(TOKEN_RE);
        expect(a).not.toBe(b);
        expect(hashToken(a)).toMatch(/^[0-9a-f]{64}$/);
        expect(hashToken(a)).not.toContain(a);
    });
    const item = { id: "i1", note: "Strong Go engineer.", name_revealed: 0, name_requested_at: null, feedback: null, feedback_comment: null };
    const cand = {
        id: "c1", name: "Robin Lee", headline: "Backend Engineer", location: "Berlin", current_title: "Engineer", current_company: "Shop", fit_ai_line: null,
        fit_json: JSON.stringify({ line: "Meets 2 of 2 must-haves", years: 7.6, met: [{ requirement: "Go", where: "skills" }] }),
        profile_json: JSON.stringify({ skills: ["Go", "SQL"], email: "x@y.z" }), email: "robin@shop.com", phone: "+49", profile_url: "https://linkedin.com/in/robin", tags_json: "[\"vip\"]", lead_id: "L1",
    };
    it("default fields: name, headline, role, location, years, note, fit; nothing else", () => {
        const p = publicCandidate(0, item, cand, DEFAULT_FIELDS, false);
        expect(p).toEqual({
            item_id: "i1", label: "Candidate 1", name: "Robin Lee", name_hidden: false, name_requested: false, feedback: null, feedback_comment: null,
            headline: "Backend Engineer", current_role: "Engineer at Shop", location: "Berlin", years: 8, note: "Strong Go engineer.", fit: { summary: "Meets 2 of 2 must-haves", matches: ["Go"] },
        });
        const text = JSON.stringify(p);
        for (const bad of ["robin@shop.com", "+49", "linkedin", "vip", "L1", "x@y.z", "SQL"]) expect(text).not.toContain(bad);
    });
    it("hidden names stay hidden until revealed; only chosen fields; unknown fields are dropped", () => {
        expect(publicCandidate(2, item, cand, ["skills"], true)).toEqual({ item_id: "i1", label: "Candidate 3", name: null, name_hidden: true, name_requested: false, feedback: null, feedback_comment: null, skills: ["Go", "SQL"] });
        expect(publicCandidate(0, { ...item, name_revealed: 1 }, cand, [], true).name).toBe("Robin Lee");
        expect(cleanFields(["email", "note", "headline", "note", "owner"])).toEqual(["headline", "note"]);
    });
});

describe("Find clients and the pool round trip", () => {
    it("a job posting: title, company, posted date, a LinkedIn link only", () => {
        expect(toHiringRole({ id: "77", title: "SRE", company: { id: 5, name: "Initech" }, posted_at: "2026-11-01T00:00:00Z", url: "https://evil.example/x" })).toEqual({
            company_id: "5", company: "Initech", role: { title: "SRE", url: "https://www.linkedin.com/jobs/view/77", posted_at: "2026-11-01T00:00:00.000Z", location: null },
        });
        expect(toHiringRole({ title: "" })).toBeNull();
        expect(toHiringRole({ title: "X", company: "Plain Co", url: "https://www.linkedin.com/jobs/view/9" })!.role.url).toBe("https://www.linkedin.com/jobs/view/9");
    });
    it("a stored profile goes back into a job with its positions and dates", () => {
        const p = toCandidateProfile({ id: "ACo1", name: "A B", work_experience: [{ position: "Eng", company: "Z", start: "2015-03", current: true }], skills: ["Go"] })!;
        const back = toCandidateProfile(profileForAdd({ profile_json: JSON.stringify(p), name: "A B", profile_id: "ACo1", open_to_work: 0 }))!;
        expect(back.positions[0]).toMatchObject({ title: "Eng", company: "Z", start: p.positions[0].start, current: true });
        expect(back.profile_id).toBe("ACo1");
        expect(back.skills).toEqual(["Go"]);
    });
});

describe("contact details, pure parts", () => {
    it("phones: tidied, 6 to 20 digits, nothing else", () => {
        expect(normalizePhone(" +49  30 1234-5678 ")).toBe("+49 30 1234-5678");
        expect(normalizePhone("(030) 123.456")).toBe("(030) 123.456");
        expect(normalizePhone("12345")).toBeNull();
        expect(normalizePhone("call me")).toBeNull();
        expect(normalizePhone("+1 555 <script>")).toBeNull();
    });
    it("lead sources in this feature's words", () => {
        expect(["linkedin", "chat_confirmed", "manual", null, "import", "finder"].map(sourceOfLead)).toEqual(["linkedin", "reply", "manual", "csv", "csv", "csv"]);
    });
    it("a new list keeps known sources, adds typed values as manual, one primary, rejects bad values and too many", () => {
        const known = [{ value: "li@x.co", source: "linkedin" as const, primary: true, at: "2026-01-01T00:00:00.000Z", by: null }];
        const out = planList("email", known, [{ value: " LI@x.co " }, { value: "new@x.co", primary: true }, { value: "new@x.co" }], "u1", "2026-02-02T00:00:00.000Z");
        expect(out).toEqual([
            { value: "li@x.co", source: "linkedin", primary: false, at: "2026-01-01T00:00:00.000Z", by: null },
            { value: "new@x.co", source: "manual", primary: true, at: "2026-02-02T00:00:00.000Z", by: "u1" },
        ]);
        expect(() => planList("email", [], [{ value: "nope" }], "u1", "t")).toThrow(/not an email/);
        expect(() => planList("phone", [], [{ value: "1" }, { value: "2" }].map((x, i) => ({ value: `+49 30 00000${i}${x.value}` })).concat([{ value: "+49 30 0000099" }, { value: "+49 30 0000098" }]), "u1", "t")).toThrow(/Up to 3/);
        expect(withOnePrimary([{ value: "a", source: "manual", primary: false, at: null, by: null }, { value: "b", source: "manual", primary: false, at: null, by: null }]).map((e) => e.primary)).toEqual([true, false]);
    });
    it("a lead's emails become entries: the lead's own email with its source, the rest from LinkedIn", () => {
        expect(entriesFromLeads([{ email: "A@x.co", email_source: "chat_confirmed", contact_emails: JSON.stringify(["a@x.co", "b@x.co", "bad"]), updated_at: null }]).map((e) => [e.value, e.source])).toEqual([["a@x.co", "reply"], ["b@x.co", "linkedin"]]);
    });
});
