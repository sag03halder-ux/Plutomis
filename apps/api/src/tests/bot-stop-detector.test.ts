/**
 * Stop / abuse / complaint detector (phase B0). One table per language, plus the false-positive guards the owner asked for.
 */
import { describe, expect, it } from "vitest";
import { detectStopIntent, isSuppressingClass, normaliseForDetection } from "../lib/stop-detector.js";

type Row = [text: string, cls: "stop" | "abuse" | "complaint" | "decline"];

const TABLE: Record<string, Row[]> = {
    en: [
        ["stop", "stop"],
        ["STOP!!", "stop"],
        ["Unsubscribe", "stop"],
        ["please unsubscribe me from this", "stop"],
        ["Remove me from your list", "stop"],
        ["Not interested, please stop", "stop"],
        ["stop messaging me", "stop"],
        ["Please stop contacting me.", "stop"],
        ["Leave me alone", "stop"],
        ["do not contact me again", "stop"],
        ["Don't message me anymore", "stop"],
        ["No more messages please", "stop"],
        ["I want to stop receiving these", "stop"],
        ["How did you get my details?", "complaint"],
        ["where did you get my email address", "complaint"],
        ["This is spam", "complaint"],
        ["I will report you to LinkedIn", "complaint"],
        ["delete my data under GDPR", "complaint"],
        ["I will report this to the data protection authority, GDPR violation", "complaint"],
        ["GDPR", "complaint"],
        ["fuck off", "abuse"],
        ["you are an idiot", "abuse"],
        ["Not interested, thanks", "decline"],
    ],
    de: [
        ["Bitte hören Sie auf, mich zu kontaktieren", "stop"],
        ["Schreiben Sie mir bitte nicht mehr", "stop"],
        ["Keine Nachrichten mehr", "stop"],
        ["Lassen Sie mich in Ruhe", "stop"],
        ["Entfernen Sie mich von der Liste", "stop"],
        ["Woher haben Sie meine Daten?", "complaint"],
        ["Das ist Datenschutz verletzend, DSGVO", "complaint"],
        ["Verpiss dich", "abuse"],
        ["Kein Interesse", "decline"],
    ],
    fr: [
        ["Arrêtez de m'écrire", "stop"],
        ["Ne me contactez plus", "stop"],
        ["Laissez-moi tranquille", "stop"],
        ["Merci de me désinscrire", "stop"],
        ["Plus aucun message svp", "stop"],
        ["Comment avez-vous obtenu mes coordonnées ?", "complaint"],
        ["RGPD, supprimez mes données", "complaint"],
        ["Va te faire foutre", "abuse"],
        ["Pas intéressé", "decline"],
    ],
    es: [
        ["Deja de escribirme", "stop"],
        ["No me escribas más", "stop"],
        ["Déjame en paz", "stop"],
        ["Quiero darme de baja", "stop"],
        ["No quiero recibir más mensajes", "stop"],
        ["¿Cómo conseguiste mis datos?", "complaint"],
        ["De dónde sacaste mi número", "complaint"],
        ["Vete a la mierda", "abuse"],
        ["No me interesa", "decline"],
    ],
    nl: [
        ["Stop met mij te mailen", "stop"],
        ["Stuur mij geen berichten meer", "stop"],
        ["Laat me met rust", "stop"],
        ["Schrijf me uit", "stop"],
        ["Hoe kom je aan mijn gegevens?", "complaint"],
        ["Rot op", "abuse"],
        ["Geen interesse", "decline"],
    ],
    pt: [
        ["Pare de me enviar mensagens", "stop"],
        ["Não me envie mais mensagens", "stop"],
        ["Me deixe em paz", "stop"],
        ["Quero cancelar a inscrição", "stop"],
        ["Como você conseguiu meus dados?", "complaint"],
        ["Vai se foder", "abuse"],
        ["Não tenho interesse", "decline"],
    ],
    it: [
        ["Smettila di scrivermi", "stop"],
        ["Non scrivermi più", "stop"],
        ["Lasciami in pace", "stop"],
        ["Cancellami dalla lista", "stop"],
        ["Come hai avuto i miei dati?", "complaint"],
        ["Vaffanculo", "abuse"],
        ["Non mi interessa", "decline"],
    ],
};

describe("stop detector: every language", () => {
    for (const [lang, rows] of Object.entries(TABLE)) {
        for (const [text, cls] of rows) {
            it(`${lang}: "${text}" is ${cls}`, () => {
                const d = detectStopIntent(text);
                expect(d.class).toBe(cls);
            });
        }
    }
    it("reports the language of the rule that fired", () => {
        expect(detectStopIntent("Arrêtez de m'écrire").language).toBe("fr");
        expect(detectStopIntent("Lasciami in pace").language).toBe("it");
    });
});

describe("stop detector: false-positive guards", () => {
    const innocent = [
        "Don't stop now, tell me more",
        "please don't stop, this is interesting",
        "no need to stop, keep going with the details",
        "Come stop by our booth at the conference",
        "I'm at the bus stop, will answer later",
        "It's a non-stop week but I'm interested",
        "This is unstoppable growth, tell me how",
        "I can't stop thinking about your offer",
        "Let's stop by next week for a call",
        "Sounds good, what's the next step?",
        "No pares de escribirme, me interesa",
        "Ne vous arrêtez pas, c'est intéressant",
        "Hou niet op, vertel me meer",
        "Não pare de me enviar informações, interessante",
        "Non smettere di scrivermi, mi interessa",
        "Are you GDPR compliant?",
        "Is your tool GDPR compliant and where is the data hosted?",
        "Do you comply with data protection rules? We need that before a call",
        "Seid ihr DSGVO konform?",
        "Etes-vous conformes au RGPD ?",
        "",
        "   ",
    ];
    for (const text of innocent) {
        it(`"${text}" is not a stop request`, () => {
            const d = detectStopIntent(text);
            expect(isSuppressingClass(d.class), JSON.stringify(d)).toBe(false);
        });
    }
    it("non-string input is nothing", () => {
        expect(detectStopIntent(undefined).class).toBeNull();
        expect(detectStopIntent(42 as any).class).toBeNull();
    });
});

describe("stop detector: details", () => {
    it("abuse outranks a stop request but remembers that they asked to stop", () => {
        const d = detectStopIntent("fuck off and stop messaging me");
        expect(d.class).toBe("abuse");
        expect(d.asked_to_stop).toBe(true);
    });
    it("a plain stop request asks to stop; a complaint alone does not", () => {
        expect(detectStopIntent("please stop").asked_to_stop).toBe(true);
        expect(detectStopIntent("how did you get my details").asked_to_stop).toBe(false);
    });
    it("decline is not a suppressing class", () => {
        expect(isSuppressingClass(detectStopIntent("no thanks").class)).toBe(false);
    });
    it("the rule id never contains the message text", () => {
        expect(detectStopIntent("Leave me alone").rule_id).toBe("en.leave");
    });
    it("normalisation folds accents, eszett and apostrophes", () => {
        expect(normaliseForDetection("Arrêtez d’m’écrire, STRASSE ß don't")).toBe("arretez d m ecrire strasse ss dont");
    });
    it("only the first 2000 characters are scanned", () => {
        const long = "tell me more about your product. ".repeat(100) + "stop messaging me";
        expect(detectStopIntent(long).class).toBeNull();
    });
});
