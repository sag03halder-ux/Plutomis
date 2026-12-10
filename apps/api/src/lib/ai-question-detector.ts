/**
 * Deterministic detector for a sincere question whether the person is talking to an AI, a bot or a real person (decision of 2026-11-01).
 *
 * This is the ONE honesty rule that does not depend on the disclosure switch. Whatever the owner chose, the bot never answers this question
 * by itself and never claims to be human: the pipeline hands the conversation to the owner (reason `asked_if_ai`, high priority) and, in Suggest
 * mode, offers an honest one line draft the owner may edit. Plain code, never a model, like the stop detector (lib/stop-detector.ts).
 * Languages: English, German, French, Spanish, Dutch, Portuguese, Italian.
 *
 * Shape of every rule: a question stem ("are you", "bist du", "es tu"), then optional filler words, then the thing asked about (bot, AI, human,
 * real person ...), then a clause boundary (end of text, a question mark, "or", "right"). The boundary is what keeps "are you a human resources
 * manager?" and "are you an AI company?" from firing: after the noun there must be nothing but the end of the question.
 */
import type { StopLanguage } from "./stop-detector.js";

export type AiQuestion = { asked: boolean; language: StopLanguage | null; rule_id: string | null };

/** lower case, accents out, punctuation to spaces except the question mark, which marks a boundary */
export function foldForAiQuestion(input: string): string {
    return String(input ?? "")
        .replace(/ß/g, "ss")
        .normalize("NFKD")
        .replace(/[̀-ͯ]/g, "")
        .toLowerCase()
        .replace(/['‘’ʼ`´]/g, "")
        .replace(/[^a-z0-9\s?]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

/** what may follow the noun: the end, a question mark, or a short tail that still reads as the same question */
const END = String.raw`(?=\s*(?:\?|$|or\b|and\b|right\b|really\b|though\b|actually\b|lol\b|haha\b|btw\b|please\b|oder\b|und\b|ou\b|et\b|o\b|y\b|e\b|of\b|en\b|ook\b|toch\b|nicht\b|non\b|no\b))`;
const FILL = String.raw`(?:(?:a|an|ein|eine|einen|un|une|uno|una|um|uma|een|echt|echte|echter|echtes|wirklich|really|actually|just|truly|vraiment|bien|realmente|de verdad|mesmo|veramente|davvero|proprio|werkelijk|gerade|nur)\s+)*`;

const NOUN_EN = String.raw`(?:ai assistant|ai agent|ai bot|virtual assistant|digital assistant|auto reply|autoreply|autoresponder|auto responder|bot|chatbot|chat bot|robot|ai|a i|artificial intelligence|automated|automation|machine|human|real person|real human|real life person|actual person|actual human|person|someone real|gpt|chatgpt|llm|program|script|computer)`;
const NOUN_DE = String.raw`(?:bot|roboter|chatbot|chat bot|ki|kunstliche intelligenz|mensch|echter mensch|echte person|person|maschine|automatisch|automatisiert|computer|programm)`;
const NOUN_FR = String.raw`(?:bot|robot|chatbot|chat bot|ia|intelligence artificielle|humain|humaine|personne reelle|vraie personne|vrai humain|vrai etre humain|personne|machine|automatise|automatique|ordinateur|programme)`;
const NOUN_ES = String.raw`(?:bot|robot|chatbot|chat bot|ia|inteligencia artificial|humano|humana|persona real|persona de verdad|persona|maquina|automatico|automatizado|ordenador|computadora|programa)`;
const NOUN_NL = String.raw`(?:bot|robot|chatbot|chat bot|ai|ki|kunstmatige intelligentie|mens|echt mens|echte persoon|persoon|machine|automatisch|geautomatiseerd|computer|programma)`;
const NOUN_PT = String.raw`(?:bot|robo|chatbot|chat bot|ia|inteligencia artificial|humano|humana|pessoa real|pessoa de verdade|pessoa|maquina|automatico|automatizado|computador|programa)`;
const NOUN_IT = String.raw`(?:bot|robot|chatbot|chat bot|ia|intelligenza artificiale|umano|umana|persona reale|persona vera|essere umano|persona|macchina|automatico|automatizzato|computer|programma)`;

type Rule = { id: string; lang: StopLanguage; re: RegExp };
const rule = (id: string, lang: StopLanguage, source: string): Rule => ({ id, lang, re: new RegExp(source) });

const RULES: Rule[] = [
    // ---- English
    rule("en.are_you", "en", String.raw`\b(?:are|r)\s+(?:you|u|ya)\s+${FILL}${NOUN_EN}${END}`),
    rule("en.is_this", "en", String.raw`\bis\s+(?:this|that|it)\s+(?:message\s+|chat\s+|conversation\s+|reply\s+)?${FILL}(?:automated|a bot|bot|an ai|ai|a robot|robot|a chatbot|chatbot|a real person|a real human|a human|human|a person|auto ?reply|autoresponder|a machine|ai generated|chatgpt)${END}`),
    rule("en.am_i_talking", "en", String.raw`\bam\s+i\s+(?:talking|speaking|chatting|messaging|writing|typing|dealing)\s+(?:to|with)\s+${FILL}${NOUN_EN}${END}`),
    rule("en.who_am_i_talking", "en", String.raw`\b(?:who|what)\s+am\s+i\s+(?:talking|speaking|chatting|messaging)\s+(?:to|with)\b`),
    rule("en.is_human_there", "en", String.raw`\bis\s+(?:there\s+)?(?:a\s+|an\s+)?(?:real\s+|actual\s+)?(?:human|person)\s+(?:writing|typing|behind|there|reading|responding|replying|answering)\b`),
    rule("en.x_or_y", "en", String.raw`\b(?:bot|robot|ai|machine)\s+or\s+(?:a\s+)?(?:human|person|real|man|woman)\b|\b(?:human|person|real person|real human)\s+or\s+(?:a\s+)?(?:bot|robot|ai|machine)\b`),
    rule("en.did_ai_write", "en", String.raw`\b(?:did|does)\s+(?:an?\s+)?(?:ai|bot|robot|chatgpt|gpt|machine|computer|software)\s+(?:write|wrote|send|sent|generate|generated)\s+(?:this|that|it|these)\b`),
    rule("en.written_by", "en", String.raw`\b(?:is|was)\s+(?:this|that)\s+(?:message\s+)?(?:written|generated|sent|created|composed)\s+by\s+(?:an?\s+)?(?:ai|bot|robot|chatgpt|gpt|machine|software|computer|human|real person)${END}`),
    rule("en.sounds_like", "en", String.raw`\b(?:you|this|that|these messages?)\s+(?:sound|sounds|seem|seems|read|reads|look|looks|feel|feels)\s+(?:like\s+)?(?:an?\s+)?(?:bot|chatbot|chat bot|robot|ai|chatgpt|machine|automated|auto ?reply)${END}`),
    rule("en.are_you_real", "en", String.raw`\b(?:are|r)\s+(?:you|u)\s+(?:actually\s+|really\s+)?(?:real|alive)${END}`),

    // ---- German
    rule("de.bist_du", "de", String.raw`\b(?:bist|sind)\s+(?:du|sie|ihr)\s+${FILL}${NOUN_DE}${END}`),
    rule("de.schreibe_ich", "de", String.raw`\b(?:schreibe|spreche|rede|chatte|tippe)\s+ich\s+(?:hier\s+)?(?:gerade\s+)?(?:mit|zu)\s+${FILL}(?:einem\s+|einer\s+|ner\s+)?${NOUN_DE}(?:en|er|em)?${END}`),
    rule("de.ist_das", "de", String.raw`\bist\s+(?:das|dies|diese nachricht|dieser chat|die nachricht)\s+${FILL}(?:ein bot|eine ki|automatisch|automatisiert|ein roboter|ein mensch|eine automatische nachricht|von einer ki|von einem bot|ki generiert|ein chatbot|eine echte person)${END}`),
    rule("de.ki_oder_mensch", "de", String.raw`\b(?:ki|bot|roboter|maschine)\s+oder\s+(?:ein\s+)?(?:mensch|person|echt)\b|\bmensch\s+oder\s+(?:ein\s+)?(?:ki|bot|roboter|maschine)\b`),

    // ---- French
    rule("fr.es_tu", "fr", String.raw`\b(?:es\s+tu|etes\s+vous|est\s+ce\s+que\s+tu\s+es|est\s+ce\s+que\s+vous\s+etes|tu\s+es|vous\s+etes)\s+${FILL}${NOUN_FR}${END}`),
    rule("fr.je_parle", "fr", String.raw`\b(?:je\s+parle|je\s+discute|j\s*ecris|ecris\s+je|parle\s+je)\s+(?:bien\s+)?(?:a|avec)\s+${FILL}${NOUN_FR}${END}`),
    rule("fr.est_ce", "fr", String.raw`\b(?:est\s+ce\s+(?:un|une|que\s+c\s*est\s+un|que\s+c\s*est\s+une)|c\s*est\s+(?:un|une)|ceci\s+est\s+(?:un|une))\s+${FILL}(?:bot|robot|ia|chatbot|message automatique|reponse automatique|message automatise)${END}`),
    rule("fr.ia_ou_humain", "fr", String.raw`\b(?:ia|bot|robot|machine)\s+ou\s+(?:un\s+)?(?:humain|personne|vrai)\b|\b(?:humain|personne)\s+ou\s+(?:une\s+)?(?:ia|bot|robot|machine)\b`),

    // ---- Spanish
    rule("es.eres", "es", String.raw`\b(?:eres|es\s+usted|usted\s+es|tu\s+eres|sois|son\s+ustedes)\s+${FILL}${NOUN_ES}${END}`),
    rule("es.hablo", "es", String.raw`\b(?:hablo|estoy\s+hablando|estoy\s+escribiendo|escribo|estoy\s+chateando|chateo)\s+(?:realmente\s+)?(?:con|a)\s+${FILL}${NOUN_ES}${END}`),
    rule("es.esto_es", "es", String.raw`\b(?:esto\s+es|es\s+esto|esto\s+es\s+un|es)\s+(?:un\s+|una\s+)?(?:bot|robot|ia|chatbot|mensaje automatico|respuesta automatica|automatico|automatizado)${END}`),
    rule("es.ia_o_humano", "es", String.raw`\b(?:ia|bot|robot|maquina)\s+o\s+(?:un\s+|una\s+)?(?:humano|persona|real)\b|\b(?:humano|persona)\s+o\s+(?:un\s+|una\s+)?(?:ia|bot|robot|maquina)\b`),

    // ---- Dutch
    rule("nl.ben_je", "nl", String.raw`\b(?:ben\s+je|bent\s+u|ben\s+jij|ben\s+u|zijn\s+jullie)\s+${FILL}${NOUN_NL}${END}`),
    rule("nl.praat_ik", "nl", String.raw`\b(?:praat|spreek|chat|app|schrijf|typ)\s+ik\s+(?:hier\s+)?(?:nu\s+)?(?:met|tegen)\s+${FILL}${NOUN_NL}${END}`),
    rule("nl.is_dit", "nl", String.raw`\bis\s+(?:dit|dat|deze\s+(?:chat|conversatie)|dit\s+bericht)\s+${FILL}(?:bot|robot|ai|ki|automatisch|geautomatiseerd|mens|een mens|echte persoon|een echte persoon|een automatisch bericht|door een ai geschreven|door ai geschreven|een chatbot)${END}`),
    rule("nl.ai_of_mens", "nl", String.raw`\b(?:ai|bot|robot|machine)\s+of\s+(?:een\s+)?(?:mens|persoon|echt)\b|\b(?:mens|persoon)\s+of\s+(?:een\s+)?(?:ai|bot|robot|machine)\b`),

    // ---- Portuguese
    rule("pt.voce_e", "pt", String.raw`\b(?:voce\s+e|tu\s+es|es\s+tu|o\s+senhor\s+e|a\s+senhora\s+e|voces\s+sao|e\s+voce|voce\s+e\s+mesmo)\s+${FILL}${NOUN_PT}${END}`),
    rule("pt.falo", "pt", String.raw`\b(?:estou\s+falando|falo|estou\s+conversando|converso|estou\s+escrevendo|escrevo|estou\s+a\s+falar|falo)\s+(?:realmente\s+)?com\s+${FILL}${NOUN_PT}${END}`),
    rule("pt.isto_e", "pt", String.raw`\b(?:isto\s+e|isso\s+e|esta\s+mensagem\s+e|essa\s+mensagem\s+e|e\s+isto|e\s+isso)\s+${FILL}(?:bot|robo|ia|chatbot|automatico|automatizado|mensagem automatica|resposta automatica|humano|pessoa real|pessoa de verdade)${END}`),
    rule("pt.ia_ou_humano", "pt", String.raw`\b(?:ia|bot|robo|maquina)\s+ou\s+(?:um\s+|uma\s+)?(?:humano|pessoa|real)\b|\b(?:humano|pessoa)\s+ou\s+(?:um\s+|uma\s+)?(?:ia|bot|robo|maquina)\b`),

    // ---- Italian
    rule("it.sei", "it", String.raw`\b(?:sei|e\s+lei|lei\s+e|siete)\s+${FILL}${NOUN_IT}${END}`),
    rule("it.parlo", "it", String.raw`\b(?:sto\s+parlando|parlo|sto\s+scrivendo|scrivo|sto\s+chattando|chatto)\s+(?:davvero\s+)?con\s+${FILL}${NOUN_IT}${END}`),
    rule("it.questo_e", "it", String.raw`\b(?:questo\s+e|e\s+questo|questo\s+messaggio\s+e|e)\s+(?:un\s+|una\s+)?(?:bot|robot|ia|chatbot|messaggio automatico|risposta automatica|automatico|automatizzato)${END}`),
    rule("it.ia_o_umano", "it", String.raw`\b(?:ia|bot|robot|macchina)\s+o\s+(?:un\s+|una\s+)?(?:umano|persona|reale)\b|\b(?:umano|persona)\s+o\s+(?:un\s+|una\s+)?(?:ia|bot|robot|macchina)\b`),
];

/** Nouns that make the phrase about a business, not about the person typing: "are you an AI company?" is a product question. */
const BUSINESS_TAIL = /^(?:company|companies|startup|start up|firm|vendor|provider|tool|platform|product|team|agency|consultancy|business|solution|software|service|resources?|resource|department|recruiter|expert|specialist|engineer|researcher|developer|developers|trainer|consultant|manager|director|lawyer|doctor)\b/;

/**
 * Does the text sincerely ask whether the sender is talking to an AI, a bot or a real person? The match must reach the end of the question, so a
 * noun that continues into a business phrase ("a human resources manager") does not fire. Long messages are still scanned: the question may sit
 * at the end of a longer text.
 */
export function detectAiQuestion(text: unknown): AiQuestion {
    const folded = foldForAiQuestion(String(text ?? "").slice(0, 2000));
    if (!folded) return { asked: false, language: null, rule_id: null };
    for (const r of RULES) {
        const m = r.re.exec(folded);
        if (!m) continue;
        const after = folded.slice(m.index + m[0].length).trim();
        if (BUSINESS_TAIL.test(after)) continue;
        return { asked: true, language: r.lang, rule_id: r.id };
    }
    return { asked: false, language: null, rule_id: null };
}

/**
 * The honest one line offered to the owner as a draft. It is a starting point the owner may edit, never sent by itself. It states plainly that an
 * AI assistant helped write the message, and offers a direct conversation with the owner.
 */
export const HONEST_AI_REPLY: Record<StopLanguage, string> = {
    en: "Yes, an AI assistant helps me with these replies. Happy to continue directly if you prefer.",
    de: "Ja, ein KI-Assistent hilft mir bei diesen Antworten. Gern schreibe ich direkt mit Ihnen weiter, wenn Sie möchten.",
    fr: "Oui, un assistant IA m'aide pour ces réponses. Je continue volontiers directement avec vous si vous préférez.",
    es: "Sí, un asistente de IA me ayuda con estas respuestas. Con gusto sigo directamente contigo si lo prefieres.",
    nl: "Ja, een AI-assistent helpt mij met deze antwoorden. Ik ga graag rechtstreeks met je verder als je dat liever hebt.",
    pt: "Sim, um assistente de IA me ajuda com estas respostas. Posso continuar diretamente com você, se preferir.",
    it: "Sì, un assistente IA mi aiuta con queste risposte. Continuo volentieri direttamente con te, se preferisci.",
};

export function honestAiReply(language: string | null | undefined): string {
    const key = String(language ?? "en").slice(0, 2).toLowerCase() as StopLanguage;
    return HONEST_AI_REPLY[key] ?? HONEST_AI_REPLY.en;
}
