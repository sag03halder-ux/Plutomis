/** A variable with no value must not leave "Hi ,": the gap before the comma is closed, and only when a variable was empty. */
import { describe, expect, it, vi } from "vitest";

vi.mock("../services/generate-groq-response.service.js", () => ({ generateGroqResponse: async () => ({ generatedText: "" }) }));

describe("personalizeMessage with an empty variable", () => {
    it("closes the gap before a comma, a full stop or a question mark and the double space", async () => {
        const { personalizeMessage } = await import("../lib/personalize-message.js");
        const run = (template: string, lead: any = {}) => personalizeMessage({ template, lead, account: { firstName: "Priya" } });
        expect(await run("Hi {{first_name}}, did you see my note?")).toBe("Hi, did you see my note?");
        expect(await run("Hello {{first_name}}. Quick note about {{company}}?")).toBe("Hello. Quick note about?");
        expect(await run("Hi {{first_name}} {{last_name}}, hello", { firstName: "Jordan" })).toBe("Hi Jordan, hello");
        expect(await run("Thanks,\n{{Sender First Name}}")).toBe("Thanks,\nPriya");
    });
    it("leaves a template alone when every variable has a value, even odd spacing that was written on purpose", async () => {
        const { personalizeMessage } = await import("../lib/personalize-message.js");
        expect(await personalizeMessage({ template: "Hi {{first_name}} , two  spaces and a space before this ,", lead: { firstName: "Jordan" } })).toBe("Hi Jordan , two  spaces and a space before this ,");
    });
});
