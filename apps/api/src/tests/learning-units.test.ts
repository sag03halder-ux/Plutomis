import { describe, expect, it } from "vitest";
import {
    contentFingerprint, isHeavyEdit, leaksPersonalData, lineDiff, outputProblem, parseProposalReply, proposalFingerprint, redactSignalText, signalQualifies, usablePhrases, wordDiff,
} from "../lib/learning.js";
import { armCounts, compareArms } from "../lib/experiment-stats.js";

describe("redaction of signal text", () => {
    const FIXTURES: [string, string[], string[]][] = [
        ["Hi Priya Raman, mail me at priya.raman@acme-corp.com or call +1 (415) 555-0132. See https://acme-corp.com/pricing?x=1", ["Priya Raman"], ["priya", "Raman", "acme-corp.com", "555", "https://"]],
        ["My name is Daniel Okafor and our site is www.okafor-labs.io. Thanks, Daniel", [], ["Daniel", "Okafor", "okafor-labs"]],
        ["Dear Mr. Schneider, can you do 49151234567890? Reach @dschneider on LinkedIn", [], ["Schneider", "49151234567890", "dschneider"]],
        ["Cheers Maria\nthanks for the quote, it costs too much for our small team", ["Maria Lopez"], ["Maria"]],
        ["linkedin.com/in/jane-doe-123 said no", [], ["linkedin.com", "jane-doe"]],
    ];
    for (const [input, names, gone] of FIXTURES) {
        it(`removes personal data from: ${input.slice(0, 40)}`, () => {
            const out = redactSignalText(input, { names });
            for (const g of gone) expect(out.toLowerCase(), out).not.toContain(g.toLowerCase());
            expect(leaksPersonalData(out), out).toBe(false);
        });
    }
    it("keeps what an SOP is about and marks what was removed", () => {
        const out = redactSignalText("Hi Priya, how does your Salesforce integration handle SSO? Her address is priya@x.com", { names: ["Priya"] });
        expect(out).toContain("Salesforce integration");
        expect(out).toContain("[name]");
        expect(out).toContain("[email]");
    });
    it("drops the whole contact request, not only the address", () => {
        expect(redactSignalText("It is too expensive for a team of our size. Call me on +44 20 7946 0958")).toBe("It is too expensive for a team of our size");
        expect(redactSignalText("How does onboarding work for a team? Mail priya@x.com")).toBe("How does onboarding work for a team?");
        expect(redactSignalText("Our site is https://x.example/pricing, see it")).toContain("[link]");
    });
    it("clips to the maximum", () => {
        expect(redactSignalText("word ".repeat(200), { max: 50 }).length).toBeLessThanOrEqual(50);
    });
    it("does not eat part of a longer word when removing a short name", () => {
        expect(redactSignalText("Anna asked about Annapolis offices", { names: ["Anna"] })).toBe("[name] asked about Annapolis offices");
    });
});

describe("fingerprints", () => {
    it("the same question in other words gets the same fingerprint, a different one does not", () => {
        const a = contentFingerprint("question", "How much does onboarding cost for a team?");
        expect(contentFingerprint("question", "How much does onboarding cost for teams")).toBe(a);
        expect(contentFingerprint("question", "Do you integrate with HubSpot?")).not.toBe(a);
        expect(contentFingerprint("objection", "How much does onboarding cost for a team?")).not.toBe(a);
    });
});

describe("draft edits", () => {
    it("finds what a person removed and added", () => {
        const d = wordDiff("Hi, we are the best agency in the world and we guarantee results. Can we book a call this week?", "Hi, thanks for replying. Can we book a call this week?");
        expect(d.removed.join(" | ")).toMatch(/guarantee results/);
        expect(d.added.join(" | ")).toMatch(/thanks for replying/);
        expect(isHeavyEdit(d)).toBe(true);
    });
    it("a typo fix is not a heavy edit", () => {
        const d = wordDiff("Thanks for your message, happy to explain how it works on a call.", "Thanks for your message, happy to explain how it works on a call!");
        expect(isHeavyEdit(d)).toBe(false);
    });
    it("identical text has ratio 0", () => {
        expect(wordDiff("same words here", "same words here")).toMatchObject({ ratio: 0, changed: 0 });
    });
    it("keeps phrases of two to twelve words with content", () => {
        expect(usablePhrases(["we guarantee results", "ok", "the the a", "a b c d e f g h i j k l m n"])).toEqual(["we guarantee results"]);
        expect(usablePhrases(["We guarantee results within 30 days and we are the best agency in the market. Ok then"])).toEqual(["We guarantee results within 30 days", "we are the best agency in the market"]);
    });
    it("a line diff marks additions and removals", () => {
        const d = lineDiff("a\nb\nc", "a\nc\nd");
        expect(d.filter((x) => x.op === "del").map((x) => x.text)).toEqual(["b"]);
        expect(d.filter((x) => x.op === "add").map((x) => x.text)).toEqual(["d"]);
    });
});

describe("what the model may write", () => {
    it("rejects ids, addresses, links, phones and prices", () => {
        expect(outputProblem("send it to a@b.com")).toBe("an email address");
        expect(outputProblem("see https://x.io")).toBe("a link");
        expect(outputProblem("call +44 20 7946 0958")).toBe("a phone number");
        expect(outputProblem("it costs $499 a month")).toBe("a price");
        expect(outputProblem("about 20 EUR")).toBe("a price");
        expect(outputProblem("id 123e4567-e89b-12d3-a456-426614174000")).toBe("an id");
        expect(outputProblem("We explain the pricing model on a call")).toBeNull();
    });
    const ok = { proposals: [{ kind: "new_faq", title: "Add an SSO answer", rationale: "Asked 4 times", signals: ["s1", "S2"], change: { question: "Do you support SSO?", answer: "Yes, SAML SSO is available on the team plan." } }] };
    it("accepts a valid reply and upper cases the handles", () => {
        const r = parseProposalReply(ok)!;
        expect(r.proposals).toHaveLength(1);
        expect(r.proposals[0]!.signals).toEqual(["S1", "S2"]);
    });
    it("drops proposals with ids, unknown keys, missing signals, wrong target handles and prices instead of repairing them", () => {
        const bad = {
            proposals: [
                { ...ok.proposals[0], change: { question: "q?", answer: "Reply to 123e4567-e89b-12d3-a456-426614174000" } },
                { ...ok.proposals[0], extra: 1 },
                { ...ok.proposals[0], signals: [] },
                { ...ok.proposals[0], signals: ["123e4567-e89b-12d3-a456-426614174000"] },
                { kind: "template_edit", title: "t", rationale: "r", signals: ["S1"], change: { message: "Hello {{first_name}}" } },
                { kind: "template_edit", target: "D1", title: "t", rationale: "r", signals: ["S1"], change: { message: "Hello" } },
                { ...ok.proposals[0], change: { question: "How much?", answer: "It is $99 per month." } },
                { kind: "playbook_rule_tweak", target: "R1", title: "t", rationale: "r", signals: ["S1"], change: { field: "delay_minutes" } },
            ],
        };
        const r = parseProposalReply(bad)!;
        expect(r.proposals).toHaveLength(0);
        expect(r.dropped).toHaveLength(8);
    });
    it("returns null for a reply that is not the object shape", () => {
        expect(parseProposalReply([])).toBeNull();
        expect(parseProposalReply({ proposals: "x" })).toBeNull();
    });
    it("fingerprints a proposal by what it says, not by its wording order", () => {
        const a = proposalFingerprint("new_faq", null, { question: "Do you support SSO?", answer: "Yes, SAML." });
        expect(proposalFingerprint("new_faq", null, { question: "Do you support SSO?", answer: "Yes, SAML." })).toBe(a);
        expect(proposalFingerprint("new_faq", null, { question: "Do you integrate with HubSpot?", answer: "Yes." })).not.toBe(a);
    });
});

describe("thresholds", () => {
    it("a signal qualifies from the minimum count, never when dismissed, never when it is context only", () => {
        expect(signalQualifies({ kind: "objection", count: 2, status: "new" }, 3)).toBe(false);
        expect(signalQualifies({ kind: "objection", count: 3, status: "new" }, 3)).toBe(true);
        expect(signalQualifies({ kind: "objection", count: 9, status: "dismissed" }, 3)).toBe(false);
        expect(signalQualifies({ kind: "outcome_pattern", count: 50, status: "new" }, 3)).toBe(false);
        expect(signalQualifies({ kind: "question", count: 5, status: "used" }, 5)).toBe(true);
    });
});

describe("experiment statistics", () => {
    it("a clear winner: 100 per arm is not enough to say anything about 10 vs 30 successes, 400 per arm is", () => {
        const c = compareArms({ trials: 400, successes: 40 }, { trials: 400, successes: 80 }, 100);
        expect(c.state).toBe("winner");
        expect(c.winner).toBe("B");
        expect(c.diff).toBeCloseTo(0.1, 5);
        expect(c.diff_ci![0]).toBeGreaterThan(0);
        expect(c.p_value!).toBeLessThan(0.001);
    });
    it("the other way round names A", () => {
        expect(compareArms({ trials: 400, successes: 90 }, { trials: 400, successes: 50 }, 100).winner).toBe("A");
    });
    it("a tie: enough data, same rates, interval includes 0, no winner", () => {
        const c = compareArms({ trials: 500, successes: 100 }, { trials: 500, successes: 104 }, 100);
        expect(c.state).toBe("no_clear_difference");
        expect(c.winner).toBeNull();
        expect(c.diff_ci![0]).toBeLessThan(0);
        expect(c.diff_ci![1]).toBeGreaterThan(0);
    });
    it("never declares a winner under the minimum sample, however large the difference", () => {
        const c = compareArms({ trials: 60, successes: 3 }, { trials: 60, successes: 40 }, 100);
        expect(c.state).toBe("not_enough_data");
        expect(c.winner).toBeNull();
        expect(c.leader).toBe("B");
        expect(c.missing_trials).toBe(40);
        expect(c.notes.join(" ")).toMatch(/Not enough data yet/);
    });
    it("directional at the minimum sample when an arm has fewer than 20 successes", () => {
        const c = compareArms({ trials: 150, successes: 4 }, { trials: 150, successes: 15 }, 100);
        expect(c.state).toBe("directional");
        expect(c.winner).toBeNull();
        expect(c.leader).toBe("B");
    });
    it("directional when an arm has fewer than 20 failures (almost everything succeeded)", () => {
        expect(compareArms({ trials: 100, successes: 95 }, { trials: 100, successes: 99 }, 100).state).toBe("directional");
    });
    it("no activity in an arm is not enough data, with no rates", () => {
        const c = compareArms({ trials: 0, successes: 0 }, { trials: 50, successes: 5 }, 100);
        expect(c.state).toBe("not_enough_data");
        expect(c.diff).toBeNull();
        expect(c.a.rate).toBeNull();
    });
    it("caps successes above trials and says so", () => {
        const c = compareArms({ trials: 10, successes: 12 }, { trials: 10, successes: 1 }, 100);
        expect(c.a.successes).toBe(10);
        expect(c.notes.join(" ")).toMatch(/capped/);
    });
    it("counts only what happened after the baseline", () => {
        const now = { sent: 300, accepted: 120, messages: 500, replies: 60 };
        const base = { sent: 100, accepted: 50, messages: 200, replies: 30 };
        expect(armCounts("acceptance_rate", now, base)).toEqual({ trials: 200, successes: 70 });
        expect(armCounts("reply_rate", now, base)).toEqual({ trials: 300, successes: 30 });
        expect(armCounts("reply_rate", now, null)).toEqual({ trials: 500, successes: 60 });
        expect(armCounts("reply_rate", { sent: 0, accepted: 0, messages: 10, replies: 0 }, { sent: 0, accepted: 0, messages: 50, replies: 5 })).toEqual({ trials: 0, successes: 0 });
    });
});
