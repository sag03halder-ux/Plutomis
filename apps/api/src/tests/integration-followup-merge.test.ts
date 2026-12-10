/**
 * PR #187 (normaliseVariables at the top of personalizeMessage) together with PR #184 (a blank variable must not leave "Hi ,"; the email cron uses the shared personalizer):
 * the spelled-out variants of a variable ({{ first_name }}, {{First Name}}, {firstName}) are filled in AND, when the value is blank, the gap is closed; the AI tag is untouched
 * by the normaliser; and the cron's own call shape (leadContext + senderContext) gives the same result.
 */
import { describe, expect, it, vi } from "vitest";

const groq = vi.hoisted(() => vi.fn(async () => ({ generatedText: "WARM HELLO" })));
vi.mock("../services/generate-groq-response.service.js", () => ({ generateGroqResponse: groq }));

describe("personalizeMessage: normalised variables and blank values together", () => {
    const run = async (template: string, lead: any = {}, extra: any = {}) => {
        const { personalizeMessage } = await import("../lib/personalize-message.js");
        return personalizeMessage({ template, lead, account: { firstName: "Priya" }, ...extra });
    };
    it.each(["{{ first_name }}", "{{First Name}}", "{{first name}}", "{first_name}", "{firstName}", "{{FIRST_NAME}}"])("%s is filled in", async (v) => {
        expect(await run(`Hi ${v}, did you see my note?`, { firstName: "Jordan" })).toBe("Hi Jordan, did you see my note?");
    });
    it.each(["{{ first_name }}", "{{First Name}}", "{firstName}"])("%s with no value closes the gap before the comma (the #184 fix still works after #187's normalising)", async (v) => {
        expect(await run(`Hi ${v}, did you see my note?`, {})).toBe("Hi, did you see my note?");
    });
    it("a spaced variable that is blank closes the gap before a full stop and a question mark, and a double space", async () => {
        expect(await run("Hello {{ first_name }}. Quick note about {{ company }}?", {})).toBe("Hello. Quick note about?");
        expect(await run("Hi {{ first_name }} {{ last_name }}, hello", { firstName: "Jordan" })).toBe("Hi Jordan, hello");
    });
    it("an unknown name is left as written, and odd spacing written on purpose is kept when nothing was blank", async () => {
        expect(await run("Hi {{ nonsense_field }}, ok", { firstName: "Jordan" })).toContain("nonsense_field");
        expect(await run("Hi {{ first_name }} , two  spaces", { firstName: "Jordan" })).toBe("Hi Jordan , two  spaces");
    });
    it("an {{AI:...}} tag is not damaged by the normaliser and is still sent to the model once", async () => {
        groq.mockClear();
        const out = await run("{{AI:warm hello:Say hello to {{first_name}} warmly}} / {{ first_name }}", { firstName: "Jordan" });
        expect(groq).toHaveBeenCalledTimes(1);
        expect(out).toContain("WARM HELLO");
        expect(out).toContain("Jordan");
        expect(out).not.toMatch(/\{\{AI:/);
    });
    it("the email cron's call shape (leadContext + senderContext) fills the spelled-out variables and the sender's name", async () => {
        const { leadContext, senderContext } = await import("../lib/sender-context.js");
        const { personalizeMessage } = await import("../lib/personalize-message.js");
        const lead = { first_name: "Jordan", name: "Jordan Lee", current_company: "Northwind", headline: "Head of Sales" };
        const sender = { first_name: "Priya", last_name: "Shah" };
        const out = await personalizeMessage({ template: "Hi {{ first_name }} at {{ Company }}, {{Sender First Name}} here. Quick note on {{ headline }}.", lead: leadContext(lead), account: senderContext(sender), log: undefined });
        expect(out).toBe("Hi Jordan at Northwind, Priya here. Quick note on Head of Sales.");
    });
});
