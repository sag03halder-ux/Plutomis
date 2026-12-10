/** Email parsing for the scheduling bot: extraction, validation, typo hints, the yes or no to "is that right?", refusals, other recipients. */
import { describe, expect, it } from "vitest";
import { __confirmationLists, asksForLink, editDistance, extractEmails, parseConfirmation, parseEmailReply, refusesEmail, typoHint, validateEmail } from "../lib/bot-email.js";

describe("validateEmail", () => {
    it.each([
        ["anna@gmail.com", "anna@gmail.com"], ["Anna.Berg@Example.COM", "anna.berg@example.com"], ["a+tag@sub.example.co.uk", "a+tag@sub.example.co.uk"], ["<anna@gmail.com>", "anna@gmail.com"],
        ["anna@gmail.com.", "anna@gmail.com"], ["mailto:anna@gmail.com", "anna@gmail.com"], ["o'brien@example.ie", "o'brien@example.ie"], ["x_y-z@my-company.io", "x_y-z@my-company.io"], ["j@x.de", "j@x.de"],
    ])("accepts %s", (raw, email) => expect(validateEmail(raw)).toEqual({ ok: true, email }));
    it.each([
        ["anna", "format"], ["anna@", "format"], ["@gmail.com", "format"], ["anna@gmail", "format"], ["anna@@gmail.com", "format"], ["anna@gmail..com", "format"], [".anna@gmail.com", "format"], ["anna.@gmail.com", "format"],
        ["an..na@gmail.com", "format"], ["anna@-gmail.com", "format"], ["anna@gmail.c", "format"], ["anna@gmail.123", "format"], ["anna smith@gmail.com", "format"], ["noreply@company.com", "role"], [`${"a".repeat(65)}@x.com`, "format"], [`a@${"b".repeat(250)}.com`, "too_long"],
    ])("rejects %s (%s)", (raw, reason) => expect(validateEmail(raw)).toEqual({ ok: false, reason }));
});

describe("typo hints", () => {
    it.each([
        ["anna@gmial.com", "anna@gmail.com"], ["anna@gmai.com", "anna@gmail.com"], ["anna@gamil.com", "anna@gmail.com"], ["anna@gnail.com", "anna@gmail.com"], ["anna@gmail.con", "anna@gmail.com"], ["anna@gmail.co", "anna@gmail.com"],
        ["anna@gmail.cm", "anna@gmail.com"], ["anna@hotmial.com", "anna@hotmail.com"], ["anna@outlok.com", "anna@outlook.com"], ["anna@yaho.com", "anna@yahoo.com"], ["anna@icloud.con", "anna@icloud.com"], ["anna@company.con", "anna@company.com"],
        ["anna@firm.cmo", "anna@firm.com"], ["anna@gmx.ed", "anna@gmx.de"], ["anna@web.dee", "anna@web.de"],
    ])("%s suggests %s", (email, hint) => expect(typoHint(email as string)).toBe(hint));
    it.each(["anna@gmail.com", "anna@acme.io", "anna@company.de", "anna@my-startup.co", "anna@yahoo.com", "anna@web.de", "anna@example.org"])("%s is left alone", (email) => expect(typoHint(email)).toBeNull());
    it("edit distance counts a swap as one step", () => {
        expect(editDistance("gmial", "gmail")).toBe(1);
        expect(editDistance("gmail", "gmail")).toBe(0);
        expect(editDistance("abc", "xyz")).toBe(3);
    });
});

describe("extracting an address from a reply", () => {
    it.each([
        ["anna@gmail.com", "anna@gmail.com"], ["my email is anna@gmail.com", "anna@gmail.com"], ["Sure! anna@gmail.com", "anna@gmail.com"], ["use anna.berg@acme.io please", "anna.berg@acme.io"], ["anna@gmail.com, thanks", "anna@gmail.com"],
        ["It's anna@gmail.com.", "anna@gmail.com"], ["Meine Mail: anna@web.de", "anna@web.de"], ["mon adresse est anna@free.fr", "anna@free.fr"], ["mi correo es anna@gmail.com", "anna@gmail.com"], ["ANNA@GMAIL.COM", "anna@gmail.com"],
        ["anna (at) gmail (dot) com", "anna@gmail.com"], ["anna[at]gmail.com", "anna@gmail.com"], ["anna at gmail dot com", "anna@gmail.com"], ["anna@gmail.com\nthanks", "anna@gmail.com"], ["<anna@gmail.com>", "anna@gmail.com"],
    ])("%s", (text, email) => {
        const r = parseEmailReply(text);
        expect(r.kind).toBe("one");
        if (r.kind === "one") expect(r.email).toBe(email);
    });
    it("a typo is parsed as given and carries a hint, it is never replaced", () => {
        const r = parseEmailReply("anna@gmial.com");
        expect(r).toEqual({ kind: "one", email: "anna@gmial.com", hint: "anna@gmail.com" });
    });
    it("no address in the text", () => {
        for (const t of ["yes let's talk", "I don't have one", "what time zone?", "see you at 3 pm", "call me at 5"]) expect(parseEmailReply(t)).toEqual({ kind: "none" });
    });
    it("an @ that is not a valid address is invalid", () => {
        expect(parseEmailReply("anna@gmail")).toMatchObject({ kind: "invalid", reason: "format" });
        expect(parseEmailReply("anna@@gmail.com")).toMatchObject({ kind: "invalid" });
        expect(parseEmailReply("noreply@acme.com")).toMatchObject({ kind: "invalid", reason: "role" });
    });
    it("two addresses, or one with an instruction to include someone else, go to a person", () => {
        expect(parseEmailReply("anna@gmail.com and bob@acme.io")).toEqual({ kind: "others", emails: ["anna@gmail.com", "bob@acme.io"] });
        expect(parseEmailReply("cc my assistant sara@acme.io")).toMatchObject({ kind: "others" });
        expect(parseEmailReply("please also invite my colleague tom@acme.io")).toMatchObject({ kind: "others" });
        expect(parseEmailReply("mein Chef bitte auch einladen chef@acme.de")).toMatchObject({ kind: "others" });
        expect(parseEmailReply("ajoutez ma collègue en copie: lea@acme.fr")).toMatchObject({ kind: "others" });
        expect(parseEmailReply("agrega a mi jefe jefe@acme.es")).toMatchObject({ kind: "others" });
    });
    it("the same address twice is one address", () => {
        expect(parseEmailReply("anna@gmail.com, again: ANNA@gmail.com")).toMatchObject({ kind: "one", email: "anna@gmail.com" });
    });
    it("extractEmails lists every address in order", () => {
        expect(extractEmails("a@x.com then b@y.org").map((e) => e.email)).toEqual(["a@x.com", "b@y.org"]);
    });
});

describe("the answer to 'is that right?'", () => {
    const c = "anna@gmail.com";
    it.each([
        "yes", "Yes!", "yep", "yeah that's right", "correct", "that is correct", "exactly", "sure", "ok", "perfect", "confirmed", "yes please", "Yes, that's right",
        "ja", "Ja genau", "stimmt", "richtig", "ja, das stimmt", "passt", "oui", "oui c'est ça", "exact", "parfait", "tout à fait", "sí", "sí, correcto", "correcto", "vale", "klopt", "ja klopt", "juist", "sim", "isso mesmo", "correto", "esatto", "giusto", "sì, esatto",
    ])("%s is a yes", (t) => expect(parseConfirmation(t, c)).toMatchObject({ kind: "yes", email: null }));
    it.each([
        "no", "No.", "nope", "that's wrong", "not quite", "wrong", "nein", "falsch", "nicht ganz", "non", "faux", "no es", "incorrecto", "nee", "dat klopt niet", "não", "errado", "sbagliato",
    ])("%s is a no", (t) => expect(parseConfirmation(t, c)).toMatchObject({ kind: "no", email: null }));
    it.each([
        "Yupp", "yupp", "Yupp!", "yesss", "Yess", "okk", "Okkk", "yeahh", "suree", "yepp", "yea", "k", "kk", "done", "haan", "haan ji", "ji",
        "\u{1F44D}", "\u{1F44D}\u{1F3FD}", "\u2705", "\u{1F44C}", "Yupp that's right",
    ])("%s is a yes (repeated letters, short forms, emoji)", (t) => expect(parseConfirmation(t, c)).toMatchObject({ kind: "yes", email: null }));
    it.each(["nooo", "Nope!!", "noo thats wrong", "nahh"])("%s is a no (repeated letters)", (t) => expect(parseConfirmation(t, c)).toMatchObject({ kind: "no" }));
    it("squeezing repeated letters never turns a yes word into a no word or back", () => {
        const { yes, no, squeeze } = __confirmationLists;
        const sq = new Set(no.map(squeeze));
        expect(yes.filter((y) => sq.has(squeeze(y)))).toEqual([]);
    });
    it("typing the same address back counts as a yes", () => {
        expect(parseConfirmation("anna@gmail.com", c)).toMatchObject({ kind: "yes" });
        expect(parseConfirmation("yes, anna@gmail.com", c)).toMatchObject({ kind: "yes" });
    });
    it("a different address is a correction, even inside a yes", () => {
        expect(parseConfirmation("no, anna.berg@acme.io", c)).toEqual({ kind: "no", email: "anna.berg@acme.io", extra: false });
        expect(parseConfirmation("yes but use anna.berg@acme.io", c)).toMatchObject({ kind: "no", email: "anna.berg@acme.io" });
    });
    it("unrelated text is unclear and a question next to a yes is flagged as extra", () => {
        expect(parseConfirmation("what does it cost?", c)).toMatchObject({ kind: "unclear" });
        expect(parseConfirmation("hmm let me think", c)).toMatchObject({ kind: "unclear" });
        expect(parseConfirmation("yes, and what does the call cover?", c)).toMatchObject({ kind: "yes", extra: true });
    });
});

describe("refusals and links", () => {
    it.each([
        "I'd rather not share my email", "I prefer not to give my email", "no email please", "just send me a link", "lieber nicht", "keine E-Mail bitte", "ich möchte meine Mail nicht geben", "je préfère ne pas donner mon email", "prefiero no dar mi correo",
        "liever niet", "geen e-mail", "prefiro não passar", "preferisco non dare la mia email", "no invite needed",
    ])("%s refuses an address", (t) => expect(refusesEmail(t)).toBe(true));
    it.each(["anna@gmail.com", "yes", "what is this about", "my email is a@b.co"])("%s does not", (t) => expect(refusesEmail(t)).toBe(false));
    it.each(["send me your calendar link", "do you have a booking link?", "can you send a Calendly", "schick mir einen Link", "envoie-moi le lien", "pásame el enlace"])("%s asks for a link", (t) => expect(asksForLink(t)).toBe(true));
    it("a plain scheduling message does not ask for a link", () => expect(asksForLink("Tuesday at 3 works")).toBe(false));
});
