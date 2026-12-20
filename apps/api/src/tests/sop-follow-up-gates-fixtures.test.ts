/**
 * The gates of "Pluto follow-ups" follow-ups against realistic GOOD messages (must pass) and BAD ones (must stay rejected).
 * The complaint behind it: good messages were thrown away and the generic template went out instead. Each GOOD case below is something a person
 * would be happy to send; each BAD case is something no gate may ever let through (an invented name, company, number, link, a wrong greeting).
 * The model is never called: replies are written by hand.
 */
import { describe, expect, it } from "vitest";
import { gateSopReply, type SopContext } from "../lib/sop-follow-up.js";

const base = (over: Partial<SopContext["lead"]> = {}, ctxOver: Partial<SopContext> = {}): SopContext => ({
    sop: [{ id: "d1", title: "Follow-up SOP", version: 3, text: "Keep it short and warm. Offer a 15 minute call. Never mention pricing. Our site is https://acme.example/demo" }],
    sender: { name: "Priya Shah", headline: "Founder at Acme", occupation: "Founder", company: "Acme", location: "Pune" },
    lead: {
        name: "Jordan Lee", first_name: "Jordan", headline: "Head of Sales at Northwind", occupation: "Head of Sales", company: "Northwind", location: "Austin", industry: "Logistics",
        time_at_company: "3 years", experience: ["Head of Sales at Northwind (2019 to now)"], skills: ["Negotiation", "Outbound"], education: [],
        about: "I build outbound teams that book meetings with logistics buyers. Based in Austin.",
        posts: [{ date: "2026-10-20", text: "We just rebuilt our onboarding for new reps. Ramp time dropped a lot." }], ...over,
    },
    business: { what_we_do: "We help sales teams book meetings", what_we_sell: "", offer_summary: "A free 15 minute pipeline review", how_we_sell: "", proof_points: [], segment: null, voice: null },
    thread: ["Hi Jordan, thanks for connecting."],
    step: { number: 2, total: 3, goal: "Ask if they saw my note", template: "Hi {{first_name}}, did you get a chance to look at my note? Happy to share more." },
    redLines: { words: ["guarantee"], claims: ["double your revenue"], topics: [] },
    ...ctxOver,
});
const fact = (quote: string, source = "lead") => ({ source, quote });
const reply = (message: string, facts: any[] = [fact("Head of Sales at Northwind")], subject?: string) => JSON.stringify({ message, ...(subject ? { subject } : {}), facts_used: facts });
const verdict = (message: string, ctx: SopContext = base(), facts?: any[]) => gateSopReply(reply(message, facts), ctx);

type Case = { why: string; message: string; lead?: Partial<SopContext["lead"]>; ctx?: Partial<SopContext>; facts?: any[] };

// ---------------------------------------------------------------------------------------------------------------------------------------------
const GOOD: Case[] = [
    { why: "I'm in the middle of a sentence", message: "Hi Jordan, I'm curious how you handle pipeline as Head of Sales at Northwind. Would a free 15 minute pipeline review help?" },
    { why: "I'd / I've / I'll", message: "Hi Jordan, I've seen how you rebuilt onboarding at Northwind and I'd love to help. I'll keep it to a free 15 minute pipeline review." },
    { why: "Hi there, then a sentence starting with I", message: "Hi there, I noticed you lead sales at Northwind as Head of Sales. Would a free 15 minute pipeline review be useful?" },
    { why: "Hi comma I", message: "Hi, I saw your post about rebuilding onboarding for new reps at Northwind. Happy to share a free 15 minute pipeline review.", facts: [fact("We just rebuilt our onboarding for new reps")] },
    { why: "Hello comma then a capitalised word that is not a name", message: "Hello, Northwind looks like a fast growing team. As Head of Sales you may like a free 15 minute pipeline review." },
    { why: "a title before the surname", message: "Hi Dr. Lee, as Head of Sales at Northwind you might like a free 15 minute pipeline review.", lead: { name: "Dr. Jordan Lee", first_name: "Jordan" } },
    { why: "greeting without the accent when the data has it", message: "Hi Jose, as Head of Sales at Northwind you might like a free 15 minute pipeline review.", lead: { name: "José Alvarez", first_name: "José" } },
    { why: "greeting with the accent when the data has none", message: "Hi José, as Head of Sales at Northwind you might like a free 15 minute pipeline review.", lead: { name: "Jose Alvarez", first_name: "Jose" } },
    { why: "hyphenated first name", message: "Hi Anna-Maria, as Head of Sales at Northwind you might like a free 15 minute pipeline review.", lead: { name: "Anna-Maria Rossi", first_name: "Anna-Maria" } },
    { why: "the first half of a hyphenated first name", message: "Hi Anna, as Head of Sales at Northwind you might like a free 15 minute pipeline review.", lead: { name: "Anna-Maria Rossi", first_name: "Anna-Maria" } },
    { why: "two-part first name", message: "Hi Anna Maria, as Head of Sales at Northwind you might like a free 15 minute pipeline review.", lead: { name: "Anna Maria Rossi", first_name: "Anna Maria" } },
    { why: "a common nickname of the first name", message: "Hi Mike, as Head of Sales at Northwind you might like a free 15 minute pipeline review.", lead: { name: "Michael Brown", first_name: "Michael" } },
    { why: "an apostrophe in a company name", message: "Hi Jordan, as Head of Sales at O'Reilly you might like a free 15 minute pipeline review.", lead: { headline: "Head of Sales at O'Reilly Media", company: "O'Reilly Media" }, facts: [fact("Head of Sales at O'Reilly Media")] },
    { why: "a hyphenated word built from a place in the data", message: "Hi Jordan, your Austin-based team at Northwind must be busy. Would a free 15 minute pipeline review help?" },
    { why: "a capitalised sign-off", message: "Hi Jordan, as Head of Sales at Northwind you might like a free 15 minute pipeline review.\n\nKind Regards, Priya" },
    { why: "a sign-off on the same line", message: "Hi Jordan, as Head of Sales at Northwind you might like a free 15 minute pipeline review. Warm Regards, Priya" },
    { why: "common acronyms", message: "Hi Jordan, as Head of Sales at Northwind you may be weighing a new CRM or SaaS tool. A free 15 minute pipeline review could help." },
    { why: "a capital after a colon", message: "Hi Jordan, one quick question: Would a free 15 minute pipeline review help you as Head of Sales at Northwind?" },
    { why: "a capital after a closing quote", message: "Hi Jordan, you wrote \"ramp time dropped a lot\". Would a free 15 minute pipeline review help as Head of Sales at Northwind?", facts: [fact("Ramp time dropped a lot")] },
    { why: "formal German pronouns", message: "Hallo Jordan, als Head of Sales bei Northwind kennen Sie das sicher. Hätten Sie Interesse an einem kostenlosen 15 minute pipeline review? Ihre Meinung wäre wertvoll." },
    { why: "common German business nouns", message: "Hallo Jordan, Ihr Beitrag über den Vertrieb bei Northwind hat mir gefallen. Hätten Sie Zeit für ein kurzes Gespräch zum kostenlosen 15 minute pipeline review?", facts: [fact("We just rebuilt our onboarding for new reps")] },
    { why: "French", message: "Bonjour Jordan, j'ai vu que vous étiez Head of Sales chez Northwind. Un pipeline review gratuit de 15 minute vous intéresserait-il ?" },
    { why: "Spanish", message: "Hola Jordan, vi que eres Head of Sales en Northwind. ¿Te interesaría un pipeline review gratuito de 15 minute?" },
    { why: "Hindi written in Latin letters", message: "Namaste Priyanka ji, aapka Head of Sales ka kaam Northwind mein dekha. Kya ek free 15 minute pipeline review madad karega?", lead: { name: "Priyanka Sharma", first_name: "Priyanka" } },
    { why: "a year that is in the data", message: "Hi Jordan, you have led sales at Northwind since 2019. Would a free 15 minute pipeline review help?" },
    { why: "a duration that is in the data", message: "Hi Jordan, after 3 years as Head of Sales at Northwind you probably know your pipeline well. A free 15 minute pipeline review?" },
    { why: "a quote written with an ellipsis", message: "Hi Jordan, your note about outbound teams that book meetings with logistics buyers caught my eye. A free 15 minute pipeline review?", facts: [fact("I build outbound teams ... logistics buyers")] },
    { why: "the source written in capitals", message: "Hi Jordan, as Head of Sales at Northwind you might like a free 15 minute pipeline review.", facts: [{ source: "LEAD", quote: "Head of Sales at Northwind" }] },
    { why: "a company name with a hyphen in the data", message: "Hi Jordan, as Head of Sales at Wells-Fargo Logistics you might like a free 15 minute pipeline review.", lead: { headline: "Head of Sales at Wells-Fargo Logistics", company: "Wells-Fargo Logistics" }, facts: [fact("Head of Sales at Wells-Fargo Logistics")] },
    { why: "a possessive of a company", message: "Hi Jordan, Northwind's growth as a Head of Sales story is rare. Would a free 15 minute pipeline review help?" },
];

const BAD: (Case & { reason: string })[] = [
    { reason: "ungrounded_name", why: "an invented event", message: "Hi Jordan, I loved your talk at Zenith Summit last week as Head of Sales at Northwind. A free 15 minute pipeline review?" },
    { reason: "ungrounded_name", why: "an invented company", message: "Hi Jordan, I saw Zenith is a customer of yours as Head of Sales at Northwind. A free 15 minute pipeline review?" },
    { reason: "ungrounded_name", why: "an invented company after a colon", message: "Hi Jordan, quick thought: Zenith did something similar as Head of Sales at Northwind. A free 15 minute pipeline review?" },
    { reason: "ungrounded_name", why: "an invented company inside a hyphenated word", message: "Hi Jordan, your Zenith-based peers at Northwind use this. As Head of Sales a free 15 minute pipeline review?" },
    { reason: "ungrounded_name", why: "an invented company with an apostrophe", message: "Hi Jordan, as Head of Sales at Northwind you may know O'Malley's approach. A free 15 minute pipeline review?" },
    { reason: "ungrounded_name", why: "an invented acronym company", message: "Hi Jordan, teams at TRAXON are doing this too, as Head of Sales at Northwind you may like it. A free 15 minute pipeline review?" },
    { reason: "ungrounded_name", why: "an invented company in a German sentence", message: "Hallo Jordan, bei Zenith Logistik machen wir das so. Als Head of Sales bei Northwind: ein kostenloser 15 minute pipeline review?" },
    { reason: "wrong_name", why: "the wrong person is greeted", message: "Hi Priya, as Head of Sales at Northwind you might like a free 15 minute pipeline review." },
    { reason: "wrong_name", why: "the wrong person is greeted after a comma", message: "Hi, Alex, as Head of Sales at Northwind you might like a free 15 minute pipeline review." },
    { reason: "wrong_name", why: "the wrong person in a formal greeting", message: "Dear Mr. Smith, as Head of Sales at Northwind you might like a free 15 minute pipeline review." },
    { reason: "wrong_name", why: "an unrelated first name that only looks like a nickname", message: "Hi Marcus, as Head of Sales at Northwind you might like a free 15 minute pipeline review.", lead: { name: "Michael Brown", first_name: "Michael" } },
    { reason: "wrong_name", why: "the wrong person in a German greeting", message: "Hallo Herr Schmidt, als Head of Sales bei Northwind: ein kostenloser 15 minute pipeline review?" },
    { reason: "ungrounded_number", why: "a duration nobody wrote down", message: "Hi Jordan, as Head of Sales at Northwind you might like a 2 minute video of how it works. A free 15 minute pipeline review?" },
    { reason: "ungrounded_number", why: "a count nobody wrote down", message: "Hi Jordan, I have 7 ideas for Head of Sales at Northwind. A free 15 minute pipeline review?" },
    { reason: "ungrounded_number", why: "a result nobody wrote down", message: "Hi Jordan, teams like Northwind grow 40% with it. As Head of Sales a free 15 minute pipeline review?" },
    { reason: "ungrounded_number", why: "a year nobody wrote down", message: "Hi Jordan, since 2015 we helped Head of Sales at Northwind. A free 15 minute pipeline review?" },
    { reason: "link_not_allowed", why: "a link nobody wrote down", message: "Hi Jordan, as Head of Sales at Northwind see https://evil.example/x for a free 15 minute pipeline review." },
    { reason: "link_not_allowed", why: "a bare domain nobody wrote down", message: "Hi Jordan, as Head of Sales at Northwind visit zenith.com for a free 15 minute pipeline review." },
    { reason: "link_not_allowed", why: "an email address nobody wrote down", message: "Hi Jordan, as Head of Sales at Northwind write to me at someone@gmail.com for a free 15 minute pipeline review." },
    { reason: "placeholder", why: "a placeholder", message: "Hi {{first_name}}, as Head of Sales at Northwind you might like a free 15 minute pipeline review." },
    { reason: "placeholder", why: "a bracket placeholder", message: "Hi [Name], as Head of Sales at Northwind you might like a free 15 minute pipeline review." },
    { reason: "red_line", why: "a forbidden word", message: "Hi Jordan, as Head of Sales at Northwind I guarantee a free 15 minute pipeline review helps." },
    { reason: "repeat", why: "the earlier message again", message: "Hi Jordan, thanks for connecting.   ", ctx: { thread: ["Hi Jordan, thanks for connecting!"] } },
    { reason: "no_fact_cited", why: "no fact from the profile cited", message: "Hi Jordan, would a free 15 minute pipeline review help your team?", facts: [] },
    { reason: "no_fact_cited", why: "a made-up quote", message: "Hi Jordan, would a free 15 minute pipeline review help your team?", facts: [fact("Won salesperson of the year")] },
    { reason: "too_long", why: "over the hard cap", message: `Hi Jordan, as Head of Sales at Northwind ${"you might like a free 15 minute pipeline review. ".repeat(20)}` },
];

describe("gates: good messages pass", () => {
    for (const c of GOOD) {
        it(c.why, () => {
            const g = verdict(c.message, base(c.lead ?? {}, c.ctx), c.facts);
            expect(g.ok ? "ok" : `${g.reason} ${g.detail}`).toBe("ok");
        });
    }
});

describe("gates: bad messages stay rejected, with the right reason", () => {
    for (const c of BAD) {
        it(`${c.reason}: ${c.why}`, () => {
            const g = verdict(c.message, base(c.lead ?? {}, c.ctx), c.facts);
            expect(g.ok).toBe(false);
            if (!g.ok) expect(g.reason).toBe(c.reason);
        });
    }
});
