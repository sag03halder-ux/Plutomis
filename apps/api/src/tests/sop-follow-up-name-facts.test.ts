/**
 * AI follow-ups use the lead's name and several facts. The pure parts: the "looks like a real first name" check, the greeting (read it, never
 * double it, add it), the prompt rules, the ranked list of things to mention, and the soft "cite a second fact" check. The model is never called.
 */
import { describe, expect, it } from "vitest";
import { buildSopMessages, distinctLeadFacts, gateSopReply, isNameOnlyQuote, leadFactLines, mentionShortlist, type LeadFacts, type SopContext } from "../lib/sop-follow-up.js";
import { ensureGreeting, guessLanguage, parseGreeting, sameName, trustedFirstName } from "../lib/follow-up-name.js";
import { keywordsFrom, rankMentions } from "../lib/follow-up-facts.js";

const lead = (over: Partial<LeadFacts> = {}): LeadFacts => ({
    name: "Jordan Lee", first_name: "Jordan", headline: "Head of Sales at Northwind", occupation: "Head of Sales", company: "Northwind", location: "Austin", industry: "Logistics",
    time_at_company: "3 years", experience: ["Head of Sales at Northwind (2019 to now)"], skills: ["Negotiation", "Outbound"], education: [],
    about: "I build outbound teams that book meetings with logistics buyers. Based in Austin.",
    posts: [{ date: "2026-10-20", text: "We just rebuilt our onboarding for new reps. Ramp time dropped a lot." }], ...over,
});
const ctx = (l: Partial<LeadFacts> = {}, over: Partial<SopContext> = {}): SopContext => ({
    sop: [{ id: "d1", title: "Follow-up SOP", version: 3, text: "Keep it short and warm. Offer a free pipeline review for outbound sales teams. Never mention pricing." }],
    sender: { name: "Priya Shah", headline: "Founder at Acme", occupation: "Founder", company: "Acme", location: "Pune" },
    lead: lead(l),
    business: { what_we_do: "We help outbound sales teams book meetings", what_we_sell: "", offer_summary: "A free pipeline review", how_we_sell: "", proof_points: [], segment: null, voice: null },
    thread: [], step: { number: 2, total: 3, goal: "Ask if they saw my note", template: "Hi {{first_name}}, did you see my note?" },
    redLines: { words: [], claims: [], topics: [] }, now: new Date("2026-10-25T00:00:00Z"), ...over,
});
const reply = (message: string, facts: any[]) => JSON.stringify({ message, facts_used: facts });
const f = (quote: string, source = "lead") => ({ source, quote });

describe("trustedFirstName: a real first name or nothing", () => {
    const t = (first_name: string, name = "", company = "") => trustedFirstName({ first_name, name, company });
    it("accepts ordinary names, accents, hyphens, apostrophes, two-part names and Hindi names in Latin letters", () => {
        expect(t("Jordan", "Jordan Lee")).toBe("Jordan");
        expect(t("José", "José Alvarez")).toBe("José");
        expect(t("Anna-Maria", "Anna-Maria Rossi")).toBe("Anna-Maria");
        expect(t("D'Arcy", "D'Arcy Moore")).toBe("D'Arcy");
        expect(t("Anna Maria", "Anna Maria Rossi")).toBe("Anna Maria");
        expect(t("Priyanka", "Priyanka Sharma")).toBe("Priyanka");
        expect(t("Li", "Li Wei")).toBe("Li");
    });
    it("takes the first word of the full name when the first name field is empty, and of the field when it holds the full name", () => {
        expect(t("", "Sofia Marin")).toBe("Sofia");
        expect(t("Jordan Lee", "Jordan Lee")).toBe("Jordan");
    });
    it("writes ALL CAPS and lowercase names in normal case, and leaves McDonald alone", () => {
        expect(t("JORDAN", "JORDAN LEE")).toBe("Jordan");
        expect(t("anna", "anna rossi")).toBe("Anna");
        expect(t("McDonald", "McDonald Lee")).toBe("McDonald");
    });
    it("skips a title in front of the name", () => {
        expect(t("", "Dr. Jordan Lee")).toBe("Jordan");
        expect(t("Prof", "Prof Jordan Lee")).toBe("Jordan");
    });
    it("returns nothing for what is not a real first name (never a guess)", () => {
        for (const [first, name, company] of [
            ["🚀", "🚀 Growth Hacker", ""], ["J.", "J. Smith", ""], ["JL", "JL Smith", ""], ["Dr.", "Dr.", ""], ["", "", ""], ["Unknown", "Unknown", ""], ["", "LinkedIn Member", ""],
            ["Acme", "Acme Marketing Agency", ""], ["Acme", "Acme", "Acme"], ["", "Northwind Inc", ""], ["john123", "john123", ""], ["jordan@acme.io", "jordan@acme.io", ""], ["Sales", "Sales Team", ""],
            ["Founder", "Founder", ""], ["A", "A B", ""],
        ] as const) expect(t(first, name, company), JSON.stringify([first, name, company])).toBe("");
    });
});

describe("greeting: read it", () => {
    it("reads the name a greeting addresses, in several languages", () => {
        for (const [text, name] of [
            ["Hi Jordan, I saw", "Jordan"], ["Hello Jordan!", "Jordan"], ["Dear Dr. Lee,", "Lee"], ["Hallo Jordan, ich", "Jordan"], ["Guten Tag Herr Schmidt,", "Schmidt"], ["Bonjour Jordan,", "Jordan"],
            ["Hola Jordan, vi", "Jordan"], ["Olá Jordan,", "Jordan"], ["Ciao Jordan,", "Jordan"], ["Namaste Priyanka ji, aapka", "Priyanka"], ["Hi Anna Maria, nice", "Anna Maria"], ["Hi Anna-Maria,", "Anna-Maria"],
            ["Hi, Jordan, a note", "Jordan"], ["Hi Jordan I saw your post", "Jordan"], ["Hi Jordan Northwind is hiring", "Jordan"],
        ] as const) expect(parseGreeting(text)?.name, text).toBe(name);
    });
    it("a greeting that names nobody: Hi there, Hi, I ..., Hello, Northwind ...", () => {
        for (const text of ["Hi there, I noticed", "Hi, I saw your post", "Hello, Northwind looks great", "Hi I saw", "Hey everyone, quick note", "Hallo, ich habe"]) expect(parseGreeting(text)?.name, text).toBe("");
    });
    it("is not fooled by words that merely start with a greeting or by a text that has none", () => {
        for (const text of ["Hiring is hard", "Highlights from your post", "Saw your post", "Best regards, Priya"]) expect(parseGreeting(text), text).toBeNull();
    });
    it("sameName ignores accents, case, hyphens and titles, accepts one half of a double name and the usual short forms, and nothing else", () => {
        const l = { name: "Michael Brown", first_name: "Michael" };
        expect(sameName("Mike", l)).toBe(true);
        expect(sameName("MICHAEL", l)).toBe(true);
        expect(sameName("Marcus", l)).toBe(false);
        expect(sameName("José", { name: "Jose Alvarez", first_name: "Jose" })).toBe(true);
        expect(sameName("Anna", { name: "Anna-Maria Rossi", first_name: "Anna-Maria" })).toBe(true);
        expect(sameName("Priya", { name: "Jordan Lee", first_name: "Jordan" })).toBe(false);
    });
});

describe("greeting: add it, never twice", () => {
    const run = (text: string, first = "Jordan", maxChars = 700) => ensureGreeting(text, { first, maxChars });
    it("leaves a text that already greets the lead by name", () => {
        for (const text of ["Hi Jordan, nice post.", "Hello Jordan! Nice post.", "Hallo Jordan, schöner Beitrag.", "Jordan, nice post.", "Nice post, Jordan. Worth a chat?"]) {
            const r = run(text);
            expect(r, text).toMatchObject({ text, action: "kept" });
        }
    });
    it("a lead named Will is not greeted by the word will (case matters)", () => {
        expect(run("Hi there, I will send it.", "Will").text).toBe("Hi Will, I will send it.");
    });
    it("puts the name into Hi there / Hi, and keeps the rest exactly", () => {
        expect(run("Hi there, I noticed your post.").text).toBe("Hi Jordan, I noticed your post.");
        expect(run("Hi, I noticed your post.").text).toBe("Hi Jordan, I noticed your post.");
        expect(run("Hello there! Nice post.").text).toBe("Hello Jordan! Nice post.");
        expect(run("Hallo, ich habe Ihren Beitrag gesehen.").text).toBe("Hallo Jordan, ich habe Ihren Beitrag gesehen.");
    });
    it("replaces another name's greeting with the lead's (the gate refuses a wrong name before this, so this is only a safety net)", () => {
        expect(run("Hi Team, nice post.").text).toBe("Hi Jordan, nice post.");
    });
    it("adds a greeting line in the language of the text", () => {
        expect(run("I noticed your post about onboarding and wanted to ask how it is going for you.").text).toBe("Hi Jordan,\nI noticed your post about onboarding and wanted to ask how it is going for you.");
        expect(run("Ich habe Ihren Beitrag gesehen und wollte fragen, ob wir uns kurz austauschen können.").text.startsWith("Hallo Jordan,\n")).toBe(true);
        expect(run("J'ai vu votre message et je voulais vous demander si nous pouvons parler pour votre équipe.").text.startsWith("Bonjour Jordan,\n")).toBe(true);
        expect(run("Vi tu publicación y quería preguntarte si podemos hablar con tu equipo sobre esto.").text.startsWith("Hola Jordan,\n")).toBe(true);
        expect(ensureGreeting("I noticed your post.", { first: "Jordan", maxChars: 700, separator: "\n\n" }).text).toBe("Hi Jordan,\n\nI noticed your post.");
    });
    it("Hindi in Latin letters gets Hi, and a text in a language it does not know or another script gets nothing (it may have a greeting of its own), and no name means no change", () => {
        expect(run("Kya aap ek free call ke liye time nikal sakte hain, aapka kaam dekha maine").text.startsWith("Hi Jordan,\n")).toBe(true);
        expect(run("Widziałem Twój post i chciałbym zapytać o Twój zespół i Twoje plany.")).toMatchObject({ action: "skipped_language" });
        expect(run("あなたの投稿を拝見しました。少しお話しできますか。")).toMatchObject({ action: "skipped_language" });
        expect(run("I noticed your post.", "")).toMatchObject({ text: "I noticed your post.", action: "none" });
    });
    it("never makes the text longer than the limit", () => {
        const long = "the offer for you and your team ".repeat(22).slice(0, 690).trim();
        expect(run(long, "Jordan", long.length + 5)).toMatchObject({ text: long, action: "skipped_too_long" }); // "Hi Jordan,\n" is 11 characters
        expect(run(long, "Jordan", long.length + 11).action).toBe("added");
        expect(run("the offer for you and your team ".repeat(20).slice(0, 660).trim(), "Jordan", 700).action).toBe("added");
    });
    it("guesses the language", () => {
        expect(guessLanguage("I would like to talk about your team and the offer for you")).toBe("en");
        expect(guessLanguage("Ich habe Ihre Nachricht gesehen und wir haben nicht viel Zeit für das Thema")).toBe("de");
        expect(guessLanguage("Kya aap ek free call ke liye time nikal sakte hain, aapka kaam dekha")).toBe("hi");
        expect(guessLanguage("Widziałem Twój post i chciałbym zapytać o Twój zespół")).toBe("latin");
        expect(guessLanguage("你好，请问")).toBe("other");
    });
});

describe("the gate guarantees the greeting (a message without the name leaves the program with it)", () => {
    const facts = [f("Head of Sales at Northwind"), f("We just rebuilt our onboarding for new reps")];
    it("adds the greeting to a message that has none", () => {
        const g = gateSopReply(reply("Your onboarding rebuild for new reps at Northwind sounds like a lot of work. Would a free pipeline review help?", facts), ctx());
        expect(g.ok && g.text).toBe("Hi Jordan,\nYour onboarding rebuild for new reps at Northwind sounds like a lot of work. Would a free pipeline review help?");
        expect(g.ok && g.greeting).toBe("added");
    });
    it("completes Hi there, and does not touch a message that already greets them", () => {
        const a = gateSopReply(reply("Hi there, your onboarding rebuild for new reps at Northwind sounds like a lot of work. Would a free pipeline review help?", facts), ctx());
        expect(a.ok && a.text.startsWith("Hi Jordan, your onboarding")).toBe(true);
        const b = gateSopReply(reply("Hi Jordan, your onboarding rebuild for new reps at Northwind sounds like a lot of work. Would a free pipeline review help?", facts), ctx());
        expect(b.ok && b.greeting).toBe("kept");
        expect(b.ok && (b.text.match(/Jordan/g) ?? []).length).toBe(1);
    });
    it("an email body gets a greeting line with a blank line after it", () => {
        const g = gateSopReply(JSON.stringify({ subject: "Your onboarding rebuild", message: "Your onboarding rebuild for new reps at Northwind sounds like a lot of work. Would a free pipeline review help?\n\nPriya", facts_used: facts }), ctx({}, { channel: "email" }));
        expect(g.ok && g.text.startsWith("Hi Jordan,\n\nYour onboarding")).toBe(true);
    });
    it("does not guess: a lead with no trusted first name is not greeted by name, and the text is left as written", () => {
        const g = gateSopReply(reply("Your onboarding rebuild for new reps at Northwind sounds like a lot of work. Would a free pipeline review help?", facts), ctx({ name: "Acme Marketing Agency", first_name: "Acme" }));
        expect(g.ok && g.text.startsWith("Your onboarding")).toBe(true);
        expect(g.ok && g.greeting).toBe("none");
    });
    it("keeps the length limit: a message too close to the limit stays as it was", () => {
        const body = `Your onboarding rebuild for new reps at Northwind is great. ${"A free pipeline review might help your team a lot. ".repeat(13)}`.slice(0, 690).trim();
        const g = gateSopReply(reply(body, facts), ctx());
        expect(g.ok && g.greeting).toBe("skipped_too_long");
        expect(g.ok && g.text).toBe(body);
    });
});

describe("prompt", () => {
    const system = buildSopMessages(ctx())[0]!.content;
    const user = buildSopMessages(ctx())[1]!.content;
    it("asks for two or three facts, never more, woven into one message, and no longer asks for just one", () => {
        expect(system).toMatch(/two or three concrete facts/);
        expect(system).toMatch(/never more than three/);
        expect(system).toMatch(/ONE natural message, not a list/);
        expect(system).toMatch(/prefer something recent and specific/);
        expect(system).not.toMatch(/Use at least one concrete fact/);
    });
    it("asks for the greeting by first name, and forbids a guessed name when there is no first_name line", () => {
        expect(system).toMatch(/Greet the lead by first name/);
        expect(system).toMatch(/no first_name line, do not address the lead by any name and never guess one/);
    });
    it("an email asks for a greeting line and a sign-off line", () => {
        expect(buildSopMessages(ctx({}, { channel: "email" }))[0]!.content).toMatch(/opens with the greeting line and ends with the sender's first name on its own line/);
    });
    it("keeps the lead's data out of the system prompt", () => {
        expect(system).not.toContain("Jordan");
        expect(system).not.toContain("Northwind");
    });
    it("gives the first_name line only for a real first name", () => {
        expect(user).toContain("first_name: Jordan");
        for (const l of [{ name: "🚀 Growth", first_name: "🚀" }, { name: "Acme Marketing Agency", first_name: "Acme" }, { name: "J. Smith", first_name: "J." }]) {
            expect(leadFactLines(lead(l)).some((x) => x.startsWith("first_name:")), JSON.stringify(l)).toBe(false);
        }
    });
    it("adds a ranked list of things to mention inside the untrusted block, made only of text that is in the data", () => {
        expect(user).toMatch(/Most useful to mention for this offer, best first/);
        const block = user.slice(user.indexOf("<untrusted_lead_data>"), user.indexOf("</untrusted_lead_data>"));
        expect(block).toContain("Most useful to mention");
        const data = leadFactLines(lead()).join("\n");
        for (const m of mentionShortlist(ctx())) {
            const piece = m.text.replace(/^[^:]*: /, "");
            expect(data, m.text).toContain(piece);
        }
    });
    it("a lead with a single usable fact gets no list", () => {
        const one = buildSopMessages(ctx({ headline: "", occupation: "", company: "", location: "", industry: "", time_at_company: "", experience: [], skills: [], about: "", posts: [], hiring: "Marketing Lead" }))[1]!.content;
        expect(one).not.toContain("Most useful to mention");
    });
    it("is longer than before by a bounded amount", () => {
        expect(system.length).toBeLessThan(6000);
    });
});

describe("things to mention", () => {
    const entries = () => leadFactLinesToEntries();
    function leadFactLinesToEntries() {
        return mentionShortlist(ctx());
    }
    it("ranks a recent post that fits the offer first, then the About line, then the role", () => {
        const kinds = entries().map((m) => m.kind);
        expect(kinds.slice(0, 3)).toEqual(["post", "about", "headline"]);
    });
    it("a hiring signal is among the first two (with a fresh post, the only thing that can beat it)", () => {
        const texts = mentionShortlist(ctx({ hiring: "Sales Development Representative" })).map((m) => m.text);
        expect(texts.indexOf("hiring: Sales Development Representative")).toBeLessThan(2);
        expect(mentionShortlist(ctx({ hiring: "Sales Development Representative", posts: [] }))[0]!.text).toBe("hiring: Sales Development Representative");
    });
    it("a recent post outranks an old one, and a fitting one outranks a plain one", () => {
        const kw = keywordsFrom(["outbound meetings"]);
        const e = [
            { kind: "post" as const, label: "p", value: "Gardening tips for the weekend and more", date: "2026-10-24" },
            { kind: "post" as const, label: "p", value: "Our outbound meetings playbook is live", date: "2025-01-02" },
            { kind: "post" as const, label: "p", value: "Our outbound meetings playbook is live again", date: "2026-10-22" },
            { kind: "post" as const, label: "p", value: "Old gardening tips for the weekend", date: "2024-03-02" },
        ];
        const r = rankMentions(e, kw, { now: new Date("2026-10-25T00:00:00Z") }).map((m) => m.text);
        expect(r[0]).toContain("playbook is live again"); // recent and fitting
        expect(r.findIndex((t) => t.includes("Gardening tips for the weekend and more"))).toBeLessThan(r.findIndex((t) => t.includes("Old gardening"))); // recent beats old when neither fits
        expect(r.findIndex((t) => t.includes("playbook is live\""))).toBeLessThan(r.findIndex((t) => t.includes("Old gardening"))); // fitting beats old and plain
    });
    it("skills are listed only when they fit the offer, and the location only when it matters", () => {
        const kw = keywordsFrom(["outbound"]);
        const e = [{ kind: "skills" as const, label: "skills", value: "Negotiation, Outbound, Excel" }, { kind: "location" as const, label: "location", value: "Austin" }];
        const r = rankMentions(e, kw, { now: new Date(), senderLocation: "Pune" });
        expect(r.map((m) => m.text)).toEqual(["skills: Outbound"]);
        expect(rankMentions(e, kw, { senderLocation: "Austin" }).map((m) => m.kind)).toContain("location");
    });
    it("a long About text is cut to its best sentence, which is a piece of the data", () => {
        const about = "Born in a small town. I build outbound teams that book meetings with logistics buyers. I enjoy hiking.";
        const m = mentionShortlist(ctx({ about, posts: [] })).find((x) => x.kind === "about")!;
        expect(m.text).toBe("About, in their words: I build outbound teams that book meetings with logistics buyers.");
    });
    it("never more than four lines, and the company is not repeated when the role line already holds it", () => {
        const m = mentionShortlist(ctx());
        expect(m.length).toBeLessThanOrEqual(4);
        expect(m.some((x) => x.kind === "company")).toBe(false);
        expect(mentionShortlist(ctx({ headline: "", occupation: "Head of Sales" })).some((x) => x.kind === "company")).toBe(true);
    });
});

describe("soft check: cite a second fact", () => {
    const one = [f("Head of Sales at Northwind")];
    const two = [f("Head of Sales at Northwind"), f("We just rebuilt our onboarding for new reps")];
    const msg = "Hi Jordan, your onboarding rebuild for new reps at Northwind sounds like a lot of work as Head of Sales. Would a free pipeline review help?";
    it("flags a valid message that cites only one fact when the data offered more", () => {
        const g = gateSopReply(reply(msg, one), ctx());
        expect(g.ok && g.secondFactMissing).toBe(true);
        expect(g.ok).toBe(true);
    });
    it("is satisfied by two different facts, and a quote inside another counts once, and a name is not a fact", () => {
        expect(gateSopReply(reply(msg, two), ctx())).toMatchObject({ ok: true, secondFactMissing: false });
        const nested = [f("Head of Sales at Northwind"), f("Head of Sales")];
        expect(gateSopReply(reply(msg, nested), ctx())).toMatchObject({ ok: true, secondFactMissing: true });
        const withName = [f("Head of Sales at Northwind"), f("Jordan Lee")];
        expect(gateSopReply(reply(msg, withName), ctx())).toMatchObject({ ok: true, secondFactMissing: true });
    });
    it("is not raised when the data offers only one usable fact", () => {
        const thin = ctx({ headline: "", occupation: "", company: "", location: "", industry: "", time_at_company: "", experience: [], skills: [], about: "", posts: [], hiring: "Marketing Lead" });
        const g = gateSopReply(reply("Hi Jordan, I saw your team is hiring a Marketing Lead. Would a free pipeline review help?", [f("Marketing Lead")]), thin);
        expect(g).toMatchObject({ ok: true, secondFactMissing: false });
    });
    it("a name alone never satisfies the hard rule of one cited fact", () => {
        const g = gateSopReply(reply(msg, [f("Jordan Lee"), f("first_name: Jordan")]), ctx());
        expect(g).toMatchObject({ ok: false, reason: "no_fact_cited" });
    });
    it("helpers", () => {
        expect(isNameOnlyQuote("Jordan", { name: "Jordan Lee", first_name: "Jordan" })).toBe(true);
        expect(isNameOnlyQuote("Jordan runs sales", { name: "Jordan Lee", first_name: "Jordan" })).toBe(false);
        expect(distinctLeadFacts([{ source: "lead", quote: "A B C" }, { source: "lead", quote: "B C" }, { source: "sop", quote: "Z Z Z" }], { name: "x", first_name: "x" })).toBe(1);
    });
});
