/**
 * Variables in message text ({{first_name}}): AI written text arrives as {{ first_name }}, {firstName}, {{First Name}}, {{your_name}} and so on.
 * normaliseVariables turns every spelling it knows into the one form the editor draws as a pill and the sender fills in. This file proves the
 * rewrite (a shared case table, also run by the web app's own copy), that Pluto's tools and the sender use it, and what it must never touch.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("../services/generate-groq-response.service.js", () => ({ generateGroqResponse: vi.fn(async () => ({ generatedText: "AI TEXT" })) }));
vi.mock("@plutomis/db", () => ({ query: vi.fn(async () => []), queryOne: vi.fn(), execute: vi.fn() }));
vi.mock("../lib/workspace-role.js", async (orig) => ({ ...(await orig<any>()), getWorkspaceRole: vi.fn(async () => null) }));

import { normaliseVariables } from "../lib/normalise-variables.js";
import { personalizeMessage } from "../lib/personalize-message.js";
import { checkTemplate, templateErrors } from "../lib/template-checks.js";
import { buildProposal } from "../services/learning/targets.js";
import { createCampaignDraftTool, createTemplateTool, updateCampaignTool, updateTemplateTool } from "../services/agent/suite/tools-copilot-build.js";

const cases: { label: string; input: string; expected: string }[] = JSON.parse(readFileSync(new URL("./fixtures/normalise-variables-cases.json", import.meta.url), "utf8"));

describe("normaliseVariables: the case table", () => {
    it("has at least 30 cases", () => expect(cases.length).toBeGreaterThanOrEqual(30));
    it.each(cases.map((c) => [c.label, c.input, c.expected]))("%s", (_label, input, expected) => {
        expect(normaliseVariables(input as string)).toBe(expected);
    });
    it("is idempotent on every case", () => {
        for (const c of cases) expect(normaliseVariables(normaliseVariables(c.input)), c.label).toBe(normaliseVariables(c.input));
    });
    it("never changes the length of the text outside the variables", () => {
        expect(normaliseVariables("a\n\n  b {{ first_name }}\t c")).toBe("a\n\n  b {{first_name}}\t c");
    });
    it("passes anything that is not a string through", () => {
        for (const v of [undefined, null, 5, {}, []]) expect(normaliseVariables(v as any)).toBe(v);
    });
});

describe("every variable it produces is one the checks and the sender accept", () => {
    it("known spellings come out without a template-check error", () => {
        const known = cases.filter((c) => !/unknown|guessed|json|code|bracket|long|non ascii|only braces|empty|spaces only|no braces|^AI tag (untouched|with spaces)/.test(c.label));
        for (const c of known) {
            const errs = templateErrors(checkTemplate({ message: normaliseVariables(c.input), type: "follow_up" }));
            expect(errs, c.label).toEqual([]);
        }
    });
    it("a variable the app does not know is left as written, so the checks still refuse it", () => {
        const out = normaliseVariables("Hi {{ nickname }}");
        expect(out).toBe("Hi {{ nickname }}");
        expect(templateErrors(checkTemplate({ message: out, type: "follow_up" })).length).toBeGreaterThan(0);
    });
});

describe("the sender fills in every spelling (send time)", () => {
    const lead = { firstName: "Esha", lastName: "Shah", fullName: "Esha Shah", company: "Acme", headline: "Founder at Acme", occupation: "Founder", location: "Pune" };
    const account = { firstName: "Sam", name: "Sam Lee", currentCompany: "Growco" };
    const send = (template: string) => personalizeMessage({ template, lead, account, skipAi: true });

    it("{{ first_name }} with spaces", async () => expect(await send("Hi {{ first_name }}!")).toBe("Hi Esha!"));
    it("{firstName} and {{First Name}} and {{FIRST_NAME}}", async () => expect(await send("{firstName}/{{First Name}}/{{FIRST_NAME}}")).toBe("Esha/Esha/Esha"));
    it("{{Lead Location}} is no longer sent as written", async () => expect(await send("from {{Lead Location}}")).toBe("from Pune"));
    it("{{your_name}} and {{sender_first_name}}", async () => expect(await send("{{your_name}} / {{sender_first_name}}")).toBe("Sam Lee / Sam"));
    it("{{job_title}} is the job title", async () => expect(await send("{{job_title}}")).toBe("Founder"));
    it("an unknown variable is still sent as written (never invented)", async () => expect(await send("Hi {{nickname}}")).toBe("Hi {{nickname}}"));
    it("canonical text is unchanged", async () => expect(await send("Hi {{first_name}} at {{company}}")).toBe("Hi Esha at Acme"));
    it("AI tags are untouched by normalising, and the same call fills the variables around them", async () => {
        expect(await personalizeMessage({ template: "{{ first_name }} {{AI:x:Write about {{ company }}}}", lead, account, skipAi: true })).toContain("{{AI:x:Write about {{ company }}}}");
    });
});

describe("Pluto's tools normalise AI written text before it is checked and stored", () => {
    it("follow-up messages and the connection note of a new campaign draft", () => {
        const a: any = createCampaignDraftTool.schema.parse({
            name: "N", linkedin_account_ids: ["acc"], connection_note: "Hi {{ firstName }}", schedule: { days: ["monday"], from: "09:00", to: "17:00", timezone: "UTC" },
            follow_ups: [{ message: "Thanks {first_name}, from {{your_name}}", delay_days: 2 }],
        });
        expect(a.connection_note).toBe("Hi {{first_name}}");
        expect(a.follow_ups[0].message).toBe("Thanks {{first_name}}, from {{Sender Full Name}}");
    });
    it("update_campaign", () => {
        const a: any = updateCampaignTool.schema.parse({ campaign_id: "c1", connection_note: "Hi {{ First Name }}", follow_ups: [{ message: "{{ company }}?", delay_days: 1 }] });
        expect(a.connection_note).toBe("Hi {{first_name}}");
        expect(a.follow_ups[0].message).toBe("{{company}}?");
        expect(updateCampaignTool.schema.parse({ campaign_id: "c1", connection_note: null }).connection_note).toBeNull();
    });
    it("create_template and update_template (the text and the subject)", () => {
        const c: any = createTemplateTool.schema.parse({ name: "T", type: "email", subject: "{{ firstName }}, a question", message: "Hi {{ first_name }}" });
        expect(c).toMatchObject({ subject: "{{first_name}}, a question", message: "Hi {{first_name}}" });
        const u: any = updateTemplateTool.schema.parse({ template_id: "t1", subject: null, message: "{company}" });
        expect(u).toMatchObject({ subject: null, message: "{{company}}" });
    });
});

describe("the learning proposals (an AI rewrite of a template) are normalised before they are checked and stored", () => {
    const targets: any = { docs: [], rules: [], templates: [{ handle: "M1", id: "t1", name: "Intro", type: "follow_up", message: "Hello {{first_name}}", subject: null, version: 2 }] };
    it("the stored text and the diff carry the one form, and a spacing variant is no longer refused as an unknown variable", async () => {
        const built: any = await buildProposal("ws", { kind: "template_edit", target: "M1", title: "t", rationale: "r", signals: ["S1"], change: { message: "Hi { firstName }, quick question about {{ Company }}" } } as any, targets);
        expect(built.diff.after).toBe("Hi {{first_name}}, quick question about {{company}}");
    });
    it("a text that only differs from the current one by variable spelling is still the same text", async () => {
        await expect(buildProposal("ws", { kind: "template_edit", target: "M1", title: "t", rationale: "r", signals: ["S1"], change: { message: "Hello {{ first_name }}" } } as any, targets)).rejects.toThrow(/same/);
    });
    it("an unknown variable is still dropped", async () => {
        await expect(buildProposal("ws", { kind: "template_edit", target: "M1", title: "t", rationale: "r", signals: ["S1"], change: { message: "Hi {{ nickname }}" } } as any, targets)).rejects.toThrow(/Message Library checks/);
    });
});
