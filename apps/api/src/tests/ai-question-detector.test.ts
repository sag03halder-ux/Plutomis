/**
 * The detector for "am I talking to an AI?" (decision of 2026-11-01): a table of sincere questions in seven languages that must fire, and of
 * look-alike business phrases and plain statements that must not. A missed question is the expensive error (the bot would carry on without the
 * owner knowing), a false alarm costs one handoff.
 */
import { describe, expect, it } from "vitest";
import { HONEST_AI_REPLY, detectAiQuestion, honestAiReply } from "../lib/ai-question-detector.js";

const FIRES: [string, string][] = [
    // English
    ["en", "Are you a bot?"], ["en", "are you a bot"], ["en", "Wait, are you an AI?"], ["en", "Are you a real person?"], ["en", "r u a robot"], ["en", "Are you human?"],
    ["en", "Are you actually a human or a chatbot?"], ["en", "Is this automated?"], ["en", "Is this a bot?"], ["en", "Is this message written by an AI?"],
    ["en", "Am I talking to a bot?"], ["en", "am i speaking with a real person"], ["en", "Am I chatting with a human or AI?"], ["en", "Who am I talking to?"],
    ["en", "Is a real person writing this?"], ["en", "Is there a human behind this?"], ["en", "bot or human?"], ["en", "Human or bot?"], ["en", "Did an AI write this?"],
    ["en", "Did ChatGPT write this message?"], ["en", "You sound like a bot"], ["en", "this sounds like a chatbot"], ["en", "Are you real?"], ["en", "Are you ChatGPT?"],
    ["en", "Interesting offer. Quick question: are you an AI assistant?"], ["en", "Are you a person or a machine?"], ["en", "R you an auto-reply?"],
    // German
    ["de", "Bist du ein Bot?"], ["de", "Bist du ein Mensch?"], ["de", "Sind Sie ein Roboter?"], ["de", "Bist du eine KI?"], ["de", "Bist du ein echter Mensch?"],
    ["de", "Schreibe ich hier mit einem Bot?"], ["de", "Spreche ich mit einem Menschen?"], ["de", "Ist das automatisch?"], ["de", "Ist das eine KI?"], ["de", "KI oder Mensch?"],
    ["de", "Sind Sie wirklich eine echte Person?"],
    // French
    ["fr", "Es-tu un robot ?"], ["fr", "Êtes-vous un bot ?"], ["fr", "Vous êtes une IA ?"], ["fr", "Tu es humain ?"], ["fr", "Est-ce que vous êtes une vraie personne ?"],
    ["fr", "Je parle à un bot ?"], ["fr", "Je parle avec un humain ?"], ["fr", "C'est un bot ?"], ["fr", "Est-ce un message automatique ?"], ["fr", "IA ou humain ?"],
    // Spanish
    ["es", "¿Eres un bot?"], ["es", "¿Eres una persona real?"], ["es", "¿Es usted un robot?"], ["es", "¿Eres humano?"], ["es", "¿Estoy hablando con un bot?"],
    ["es", "¿Hablo con una persona real?"], ["es", "¿Esto es automático?"], ["es", "¿Esto es un bot?"], ["es", "¿IA o humano?"], ["es", "eres una IA"],
    // Dutch
    ["nl", "Ben je een bot?"], ["nl", "Bent u een robot?"], ["nl", "Ben je een echt mens?"], ["nl", "Praat ik met een bot?"], ["nl", "Praat ik met een echte persoon?"],
    ["nl", "Is dit een bot?"], ["nl", "Is dit automatisch?"], ["nl", "AI of mens?"], ["nl", "Ben jij een AI?"],
    // Portuguese
    ["pt", "Você é um robô?"], ["pt", "Você é uma pessoa de verdade?"], ["pt", "Você é humano?"], ["pt", "Estou falando com um bot?"], ["pt", "Falo com uma pessoa real?"],
    ["pt", "Isso é automático?"], ["pt", "Isto é um bot?"], ["pt", "IA ou humano?"], ["pt", "Tu és um robô?"],
    // Italian
    ["it", "Sei un bot?"], ["it", "Sei una persona reale?"], ["it", "Lei è un robot?"], ["it", "Sei umano?"], ["it", "Sto parlando con un bot?"], ["it", "Parlo con una persona vera?"],
    ["it", "Questo è un bot?"], ["it", "È un messaggio automatico?"], ["it", "IA o umano?"],
];

const QUIET = [
    // business phrases that start like the question
    "Are you a human resources manager?", "Are you an AI company?", "Are you an AI startup or an agency?", "Are you a robot vacuum manufacturer?",
    "Are you a human capital management vendor?", "Are you a bot detection tool?", "Is this an AI platform for recruiting?", "Is this automated reporting?",
    "Are you a person who can sign contracts?", "Are you a real estate agency?", "Is this a human resources product?", "Are you an automation consultant?",
    // statements and other questions
    "I know you are not a bot, thanks for the reply", "We use AI in our company and love it", "Do you use AI to find leads?", "How does your automation work?",
    "I am a human resources director", "I am a real person, just very busy", "Can your bot answer support tickets?", "Is the product automated or manual onboarding?",
    "Tell me more about the AI features", "What does the human review step look like?", "Thanks, that sounds good", "Are you available on Thursday?",
    "Are you hiring?", "Are you the right person to talk to about security?", "Are you based in Berlin?", "Wie funktioniert die Automatisierung?",
    "Bist du in Berlin?", "Bist du die richtige Person für Einkauf?", "Es-tu disponible jeudi ?", "¿Eres el responsable de compras?", "Ben je beschikbaar op donderdag?",
    "Sei disponibile giovedì?", "Você é de São Paulo?", "Sind Sie ein Unternehmen aus der Schweiz?", "Est-ce une entreprise française ?", "Parlo con il responsabile acquisti?",
    "", "ok", "👍",
];

describe("AI question detector", () => {
    it.each(FIRES)("%s: %s", (lang, text) => {
        const r = detectAiQuestion(text);
        expect(r.asked, `${text} -> ${JSON.stringify(r)}`).toBe(true);
        expect(r.language).toBe(lang);
        expect(r.rule_id).toBeTruthy();
    });

    it.each(QUIET.map((q) => [q.slice(0, 70)] as const))("does not fire on: %s", (text) => {
        const full = QUIET.find((q) => q.startsWith(text))!;
        expect(detectAiQuestion(full).asked, `${full} -> ${JSON.stringify(detectAiQuestion(full))}`).toBe(false);
    });

    it("scans long messages and ignores non-text input", () => {
        expect(detectAiQuestion(`${"Thanks for reaching out. We are evaluating several tools. ".repeat(10)} Are you a bot?`).asked).toBe(true);
        expect(detectAiQuestion(null).asked).toBe(false);
        expect(detectAiQuestion(undefined).asked).toBe(false);
        expect(detectAiQuestion(42).asked).toBe(false);
    });

    it("has an honest one line for every language and never claims to be human", () => {
        for (const [lang, text] of Object.entries(HONEST_AI_REPLY)) {
            expect(text.length, lang).toBeGreaterThan(20);
            expect(text, lang).not.toMatch(/real person|human being|not a bot|keine ki|pas un robot/i);
        }
        expect(honestAiReply("de")).toBe(HONEST_AI_REPLY.de);
        expect(honestAiReply("xx")).toBe(HONEST_AI_REPLY.en);
        expect(honestAiReply(null)).toBe(HONEST_AI_REPLY.en);
    });
});
