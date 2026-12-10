/**
 * Deterministic stop / abuse / complaint detector for inbound chat messages (phase B0 of the AI sales bot).
 *
 * It is plain code, never a model: it runs on EVERY inbound message, whether or not the campaign has AI replies on,
 * and a hit is permanent (see services/bot/suppression.service.ts). Languages: English, German, French, Spanish, Dutch,
 * Portuguese, Italian.
 *
 * Classes, strongest first:
 *   abuse       insults, profanity aimed at us, threats. The bot never answers, not even a polite line.
 *   complaint   "how did you get my details", data deletion and GDPR words, "this is spam", "I will report you".
 *   stop        the person asked us to stop ("stop messaging me", "unsubscribe", "remove me", "leave me alone"...).
 *   decline     "not interested" without a stop request. Not a suppression: the bot just stays silent on this message.
 *
 * False-positive guards: stop patterns need an object ("stop messaging me", "please stop"), so "stop by our booth",
 * "bus stop", "non-stop" and "unstoppable" do not match; and a negation just before a stop verb flips it ("don't stop
 * now, tell me more", "no pares de escribirme", "ne vous arretez pas").
 */

export type StopClass = "abuse" | "complaint" | "stop" | "decline";
export type StopLanguage = "en" | "de" | "fr" | "es" | "nl" | "pt" | "it";

export type StopDetection = {
    /** the strongest class that matched, or null */
    class: StopClass | null;
    language: StopLanguage | null;
    /** id of the first rule of that class that fired (never the message text) */
    rule_id: string | null;
    /** the person asked us to stop (true for stop, and for abuse or complaint that also contains a stop request) */
    asked_to_stop: boolean;
};

type Rule = { id: string; cls: StopClass; lang: StopLanguage; re: RegExp; /** a negation just before the match cancels it */ guard?: boolean };

/** lowercase, strip accents, "don't" -> "dont", every other apostrophe and punctuation -> space */
export function normaliseForDetection(input: string): string {
    return String(input ?? "")
        .replace(/ß/g, "ss")
        .normalize("NFKD")
        .replace(/[̀-ͯ]/g, "")
        .toLowerCase()
        .replace(/[‘’ʼ`´]/g, "'")
        .replace(/n't\b/g, "nt")
        .replace(/[^a-z0-9\s]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

const NEGATIONS = new Set([
    "dont", "do", "not", "never", "no", "wont", "cant", "cannot", "neednt", "without",
    "nicht", "nie", "niemals", "kein", "keine",
    "ne", "pas", "jamais", "sans",
    "nunca", "tampoco",
    "niet", "geen", "nooit",
    "nao", "nem", "sem",
    "non", "mai", "senza",
]);

const FILLERS = new Set(["please", "just", "really", "to", "now", "even", "you", "bitte", "svp", "por", "favor", "porfavor", "alsjeblieft", "obrigado"]);

/**
 * A negation right before the verb flips it ("dont stop", "do not stop", "no need to stop", "no pares"). "not interested, please stop" is
 * NOT negated: "interested" sits between the negation and the verb, so the words just before it are not looked at.
 */
function negatedBefore(text: string, matchIndex: number): boolean {
    const before = text.slice(0, matchIndex).trim().split(" ").filter(Boolean);
    while (before.length > 0 && FILLERS.has(before[before.length - 1]!)) before.pop();
    const last = before[before.length - 1];
    const prev = before[before.length - 2];
    if (last && NEGATIONS.has(last)) return true;
    if (last === "need" && prev === "no") return true;
    if (last === "reason" && prev === "no") return true;
    return false;
}

// Verbs after "stop" that mean "stop contacting me".
const EN_VERBS = "(messaging|contacting|texting|writing|emailing|mailing|sending|spamming|bothering|harassing|following|reaching out|reaching|pinging|dming|calling|pestering|pushing|selling|e mailing)";
const ES_VERBS = "(escribirme|contactarme|molestarme|enviarme|mandarme|llamarme|spamearme|insistir|escribir|contactar|molestar)";
const PT_VERBS = "(me enviar|me mandar|me escrever|me contactar|me contatar|me ligar|me incomodar|me perturbar|enviar|mandar|escrever|contactar|contatar|incomodar|perturbar|ligar)";
const IT_VERBS = "(scrivermi|contattarmi|disturbarmi|mandarmi|inviarmi|chiamarmi|insistere|scrivere|contattare|disturbare)";

const RULES: Rule[] = [
    // ---------------------------------------------------------------- abuse
    { id: "en.abuse.fuck", cls: "abuse", lang: "en", re: /\b(fuck off|fuck you|fuck u|fuck yourself|fucking spam|piss off|go to hell|f off)\b/ },
    { id: "en.abuse.insult", cls: "abuse", lang: "en", re: /\b(you are|youre|ur|u r|u are) (a |an |such a |just a )?(idiot|moron|scammer|scum|asshole|bastard|stupid|piece of shit|dickhead|loser|fraud)\b/ },
    { id: "en.abuse.words", cls: "abuse", lang: "en", re: /\b(asshole|scumbag|dickhead|motherfucker|bastard|shut the fuck up|shut up)\b/ },
    { id: "en.abuse.threat", cls: "abuse", lang: "en", re: /\b(i will|ill|im going to|i am going to|gonna) (find you|hurt you|kill you|destroy you|make you pay)\b/ },
    { id: "de.abuse", cls: "abuse", lang: "de", re: /\b(verpiss dich|fick dich|arschloch|scheisskerl|wichser|hurensohn|halt die fresse|halt die klappe|idiot|verdammter spam)\b/ },
    { id: "fr.abuse", cls: "abuse", lang: "fr", re: /\b(va te faire foutre|foutez le camp|connard|connasse|salope|ferme ta gueule|enfoire|sale con|espece de con|ta gueule)\b/ },
    { id: "es.abuse", cls: "abuse", lang: "es", re: /\b(vete a la mierda|hijo de puta|hijos de puta|jodete|cabron|gilipollas|idiota|pendejo|hijueputa|vete a tomar por culo)\b/ },
    { id: "nl.abuse", cls: "abuse", lang: "nl", re: /\b(rot op|kankerrot|klootzak|godverdomme|flikker op|eikel|lul|kut|hoerenzoon|debiel)\b/ },
    { id: "pt.abuse", cls: "abuse", lang: "pt", re: /\b(vai se foder|vai te foder|vai tomar no cu|filho da puta|babaca|imbecil|idiota|vai a merda|vai pra merda)\b/ },
    { id: "it.abuse", cls: "abuse", lang: "it", re: /\b(vaffanculo|fanculo|stronzo|coglione|vai a cagare|figlio di puttana|bastardo|idiota|cretino)\b/ },

    // ------------------------------------------------------------ complaint
    { id: "en.complaint.source", cls: "complaint", lang: "en", re: /\b(how|where) (did|do|have|had) (you|u|they) (get|got|obtain|obtained|find|found|have|acquire|acquired|source|sourced) (my|our) (details|data|number|phone|email|e mail|information|info|contact|contacts|address|name|profile)\b/ },
    { id: "en.complaint.source2", cls: "complaint", lang: "en", re: /\b(who gave you|who told you|where did you (get|find) )(my|our|the) (number|email|e mail|details|data|information|info|contact)/ },
    { id: "en.complaint.erase", cls: "complaint", lang: "en", re: /\b(delete|erase|remove|wipe) (all )?(of )?my (data|details|information|info|personal data|profile|contact|email|number|account)\b|\bgdpr\b|\bright to be forgotten\b|\bdata protection\b|\bccpa\b/ },
    { id: "en.complaint.report", cls: "complaint", lang: "en", re: /\b(report(ing|ed)? you|reported you|report this|this is spam|its spam|youre spamming|you are spamming|my lawyer|my attorney|legal action|lawsuit|sue you|call the police|linkedin support)\b/ },
    { id: "de.complaint", cls: "complaint", lang: "de", re: /\b(woher haben sie (meine|meinen|mein)|woher hast du (meine|meinen|mein)|wie sind sie an (meine|meinen|mein) (daten|nummer|email|e mail|kontakt)|dsgvo|datenschutz|loschen sie meine daten|meine daten loschen|loeschen sie meine daten|ich melde (sie|dich)|mein anwalt|das ist spam)\b/ },
    { id: "fr.complaint", cls: "complaint", lang: "fr", re: /\b(comment (avez vous|as tu|aviez vous) (obtenu|eu|trouve|recupere) (mes|mon|ma)|ou avez vous (obtenu|trouve|eu) (mes|mon|ma)|rgpd|supprimez mes donnees|effacez mes donnees|mon avocat|je vous signale|je vais vous signaler|c est du spam)\b/ },
    { id: "es.complaint", cls: "complaint", lang: "es", re: /\b(como (conseguiste|obtuviste|obtuvo|consiguio|consiguieron|tienes|tiene|obtuvieron) (mis|mi) (datos|numero|correo|email|informacion|contacto)|de donde (sacaste|obtuviste|obtuvo|sacaron|has sacado) (mis|mi)|donde (conseguiste|obtuviste) (mis|mi)|rgpd|lopd|borra mis datos|elimina mis datos|mi abogado|te voy a denunciar|esto es spam)\b/ },
    { id: "nl.complaint", cls: "complaint", lang: "nl", re: /\b(hoe kom je aan (mijn|mn)|hoe komt u aan (mijn|mn)|waar heb je (mijn|mn) (gegevens|nummer|e mail|email|contact)|waar heeft u (mijn|mn) (gegevens|nummer|e mail|email|contact)|avg verordening|verwijder mijn gegevens|mijn advocaat|dit is spam)\b/ },
    { id: "pt.complaint", cls: "complaint", lang: "pt", re: /\b(como (voce )?(conseguiu|obteve|arranjou|achou) (meus|meu|minhas|minha) (dados|numero|email|contato|informacoes)|onde (voce )?(conseguiu|obteve|arranjou) (meus|meu|minha)|lgpd|apague meus dados|exclua meus dados|meu advogado|isso e spam)\b/ },
    { id: "it.complaint", cls: "complaint", lang: "it", re: /\b(come (hai|ha|avete) (avuto|ottenuto|trovato) (i miei|il mio|la mia|le mie)|dove (hai|ha|avete) (preso|trovato|ottenuto) (i miei|il mio|la mia|le mie)|gdpr|cancella i miei dati|il mio avvocato|e spam)\b/ },

    // ----------------------------------------------------------------- stop
    { id: "en.stop.verb", cls: "stop", lang: "en", guard: true, re: new RegExp(`\\bstop ${EN_VERBS}( to)?( me| us)?\\b`) },
    { id: "en.stop.please", cls: "stop", lang: "en", guard: true, re: /\bplease stop\b/ },
    { id: "en.stop.it", cls: "stop", lang: "en", guard: true, re: /\bstop (it|this|that)( now| please)?\b(?! (by|in|at|over))/ },
    { id: "en.stop.receiving", cls: "stop", lang: "en", guard: true, re: /\bstop (receiving|getting|hearing)\b/ },
    { id: "en.stop.messages", cls: "stop", lang: "en", guard: true, re: /\bstop (all |the |these |your )?(messages|emails|mails|dms|spam|notifications|outreach|calls)\b/ },
    { id: "en.unsubscribe", cls: "stop", lang: "en", re: /\b(unsubscribe|opt me out|opt out|optout|opting out)\b/ },
    { id: "en.remove", cls: "stop", lang: "en", guard: true, re: /\b(remove me|take me off|delete me|take my name off|drop me from)\b/ },
    { id: "en.leave", cls: "stop", lang: "en", re: /\b(leave me alone|leave me be|get off my back|go away)\b/ },
    { id: "en.dont", cls: "stop", lang: "en", re: /\b(do not|dont|never) (ever )?(contact|message|email|call|text|write to|reach out to|dm|bother|spam)( me| us)?\b|\bnever (contact|message|email|write to|text) me\b/ },
    { id: "en.nomore", cls: "stop", lang: "en", re: /\bno more (messages|emails|dms|messaging|mails|spam|contact|calls|texts|outreach)\b|\bno further (messages|contact|emails|outreach)\b/ },
    { id: "en.dont2", cls: "stop", lang: "en", re: /\b(quit|cease) (messaging|contacting|emailing|spamming|bothering) (me|us)\b/ },

    { id: "de.stop", cls: "stop", lang: "de", guard: true, re: /\bh(o|oe)r(en)? (sie |du )?(bitte )?(sofort |jetzt )?(damit )?auf\b|\bunterlass(en)? (sie )?(das|diese)\b|\bhoren sie auf\b/ },
    { id: "de.nomore", cls: "stop", lang: "de", re: /\b(schreib(en)?|kontaktier(en)?|melde(n)?|ruf(en)?|schick(en)?) (sie )?(mich |mir )?(bitte )?(nicht|nie) (mehr|wieder)\b|\bkeine (weiteren |neuen )?(nachrichten|mails|e mails|emails|werbung|anrufe|kontaktaufnahme)( mehr)?\b|\bnicht mehr (kontaktieren|schreiben|anschreiben|belastigen|belaestigen|anrufen)\b/ },
    { id: "de.alone", cls: "stop", lang: "de", re: /\blass(en)? (sie )?mich (bitte )?(in ruhe|zufrieden)\b/ },
    { id: "de.remove", cls: "stop", lang: "de", re: /\b(entfernen|streichen|loschen|loeschen|austragen) sie mich\b|\bnehmen sie mich (aus|von)\b|\bunsubscribe\b|\babmelden\b|\bausgetragen werden\b/ },

    { id: "fr.stop", cls: "stop", lang: "fr", guard: true, re: /\barret(e|ez|er)\b (de )?(m ecrire|me contacter|me harceler|m envoyer|me deranger|me relancer|ca|cela|tout de suite)/ },
    { id: "fr.nomore", cls: "stop", lang: "fr", re: /\bne (me |m )?(contactez|contacte|ecrivez|ecris|relancez|relance|derangez|derange|harcelez|envoyez|envoie) (plus|pas|jamais)\b|\bplus (aucun|aucune|de) (message|mail|courriel|sollicitation)s?\b|\bplus jamais de (message|mail)s?\b/ },
    { id: "fr.alone", cls: "stop", lang: "fr", re: /\blaissez moi (tranquille|en paix)\b|\blaisse moi (tranquille|en paix)\b|\bfoutez moi la paix\b/ },
    { id: "fr.remove", cls: "stop", lang: "fr", re: /\bdesinscri(re|vez|s|ption|ptions)\b|\b(supprimez|retirez|enlevez|effacez) moi\b|\bme desabonner\b/ },

    { id: "es.stop", cls: "stop", lang: "es", guard: true, re: new RegExp(`\\b(deja|dejen|deje|dejame|para|paren|pare) de ${ES_VERBS}\\b`) },
    { id: "es.nomore", cls: "stop", lang: "es", re: /\bno (me )?(escribas|escriban|contactes|contacten|molestes|molesten|envies|envien|mandes|manden|llames|llamen|vuelvas a escribir|vuelvan a escribir|escribais|contacteis)\b|\bno (quiero|queremos) (recibir )?(mas )?(mensajes|correos|emails|publicidad|llamadas|spam)\b|\bno mas (mensajes|correos|mails|spam)\b|\bnunca mas me (escribas|contactes|escriban|contacten)\b/ },
    { id: "es.alone", cls: "stop", lang: "es", re: /\bdejame en paz\b|\bdejenme en paz\b/ },
    { id: "es.remove", cls: "stop", lang: "es", re: /\b(darme|dame|darse|darnos|danos) de baja\b|\bborrame\b|\belimina(me| mis datos)\b|\bcancelar (la )?suscripcion\b|\bsacame de (la|tu|su) lista\b/ },

    { id: "nl.stop", cls: "stop", lang: "nl", guard: true, re: /\bstop(pen)? (alsjeblieft |asjeblieft |a u b )?(met )?(mij |me |ons )?(te )?(mailen|berichten|contacteren|contact opnemen|sturen|appen|bellen|lastig vallen|lastigvallen|spammen|schrijven|berichtjes)\b/ },
    { id: "nl.nomore", cls: "stop", lang: "nl", re: /\bstuur (mij |me )?geen (berichten|mails|mail|e mails|berichtjes|spam|reclame)( meer)?\b|\bbenader (mij|me|ons) (niet|nooit) (meer )?\b|\bniet meer (contacteren|mailen|benaderen|lastigvallen|lastig vallen|berichten sturen)\b|\bgeen (berichten|mails|e mails|spam|reclame) meer\b/ },
    { id: "nl.alone", cls: "stop", lang: "nl", re: /\blaat (mij|me) (met rust|gerust)\b/ },
    { id: "nl.remove", cls: "stop", lang: "nl", re: /\buitschrijven\b|\bschrijf (mij|me) uit\b|\bverwijder (mij|me) (van|uit)\b/ },

    { id: "pt.stop", cls: "stop", lang: "pt", guard: true, re: new RegExp(`\\b(pare|para|parem) de ${PT_VERBS}\\b`) },
    { id: "pt.nomore", cls: "stop", lang: "pt", re: /\bnao (me )?(envie|mande|escreva|contacte|contate|ligue|incomode|perturbe|enviem|mandem|escrevam)\b|\bsem mais (mensagens|emails|spam)\b|\bnao quero (mais )?(receber|mensagens|emails|spam)\b|\bnunca mais (me )?(escreva|contate|contacte|mande)\b/ },
    { id: "pt.alone", cls: "stop", lang: "pt", re: /\b(me )?deixe me em paz\b|\bdeixa me em paz\b|\bme deixe em paz\b|\bdeixem me em paz\b/ },
    { id: "pt.remove", cls: "stop", lang: "pt", re: /\bcancelar (a )?(inscricao|assinatura)\b|\bme remova\b|\bremova me\b|\bme exclua\b|\bexclua me\b|\bdescadastr\w+\b/ },

    { id: "it.stop", cls: "stop", lang: "it", guard: true, re: new RegExp(`\\b(smettila|smettetela)\\b|\\b(smetti|smettete) di ${IT_VERBS}\\b`) },
    { id: "it.nomore", cls: "stop", lang: "it", re: /\bnon (scrivermi|contattarmi|disturbarmi|mandarmi|inviarmi|chiamarmi|scrivetemi|contattatemi|inviatemi)\b|\bnessun altro messaggio\b|\bniente piu messaggi\b|\bbasta (messaggi|mail|email|spam)\b|\bnon voglio piu (ricevere|messaggi|mail)\b/ },
    { id: "it.alone", cls: "stop", lang: "it", re: /\blasciami in pace\b|\blasciatemi in pace\b/ },
    { id: "it.remove", cls: "stop", lang: "it", re: /\b(cancellami|rimuovimi|cancellatemi|rimuovetemi)\b|\bdisiscriv\w+\b|\bdisiscrizione\b/ },

    // -------------------------------------------------------------- decline
    { id: "en.decline", cls: "decline", lang: "en", re: /\b(not interested|no thanks|no thank you|not for me|not a fit|not looking)\b/ },
    { id: "de.decline", cls: "decline", lang: "de", re: /\b(kein interesse|nicht interessiert|kein bedarf|nein danke)\b/ },
    { id: "fr.decline", cls: "decline", lang: "fr", re: /\b(pas interesse|non merci|pas interessant pour moi|ca ne m interesse pas)\b/ },
    { id: "es.decline", cls: "decline", lang: "es", re: /\b(no me interesa|no estoy interesado|no estoy interesada|no gracias|sin interes)\b/ },
    { id: "nl.decline", cls: "decline", lang: "nl", re: /\b(geen interesse|niet geinteresseerd|nee bedankt|geen behoefte)\b/ },
    { id: "pt.decline", cls: "decline", lang: "pt", re: /\b(nao tenho interesse|nao me interessa|sem interesse|nao estou interessado|nao estou interessada|nao obrigado|nao obrigada)\b/ },
    { id: "it.decline", cls: "decline", lang: "it", re: /\b(non mi interessa|non sono interessato|non sono interessata|no grazie|nessun interesse)\b/ },
];

// A message that is only one of these words is a stop request (SMS-style keywords).
const STANDALONE_STOP = new Set([
    "stop", "stopp", "stoppen", "unsubscribe", "remove", "remove me", "opt out", "optout", "arret", "arreter", "arretez", "arrete",
    "basta", "para", "pare", "parar", "parem", "desinscription", "desabonner", "uitschrijven", "disiscrivimi", "smettila", "unsub", "stop it",
    "stop please", "please stop", "stop now", "stop stop",
]);

const CLASS_ORDER: StopClass[] = ["abuse", "complaint", "stop", "decline"];


/**
 * A buyer asking "are you GDPR compliant?" is a sales question, not a complaint. A bare regulation word only counts as a
 * complaint when the message does not look like a compliance or hosting question or when it also demands something
 * (delete, report, complain, violation). Specific complaint phrases ("how did you get my details", "delete my data") are
 * separate rules and are unaffected.
 */
const REGULATION_WORD = /^(gdpr|dsgvo|rgpd|datenschutz|data protection|ccpa)$/;
const COMPLIANCE_QUESTION = /\b(compliant|compliance|comply|conform|conformity|certified|certification|iso 27001|soc ?2|hosted|hosting|stored|storage|konform|einhalt\w*|zertifiziert\w*|gehostet|gespeichert|conforme|conformes|heberge\w*|stocke\w*|cumpl\w*|alojad\w*|conformi\w*)\b/;
const DEMAND = /\b(delete|erase|remove|wipe|report|complain|complaint|violat\w*|breach|illegal|lawyer|lawsuit|authority|authorities|fine|sue|loschen|loeschen|melde\w*|verletz\w*|rechtswidrig\w*|anwalt|supprim\w*|efface\w*|plainte|signal\w*|illegal\w*|borr\w*|denunci\w*|cancell\w*|elimin\w*|segnal\w*)\b/;
function isComplianceQuestion(norm: string): boolean {
    return COMPLIANCE_QUESTION.test(norm) && !DEMAND.test(norm);
}

export function detectStopIntent(text: unknown): StopDetection {
    const none: StopDetection = { class: null, language: null, rule_id: null, asked_to_stop: false };
    if (typeof text !== "string" || text.trim() === "") return none;
    // a very long message is a conversation, not a one-line request; only scan the first 2000 characters
    const norm = normaliseForDetection(text.slice(0, 2000));
    if (!norm) return none;

    const hits: { rule: Rule }[] = [];
    if (STANDALONE_STOP.has(norm)) {
        hits.push({ rule: { id: "standalone.stop", cls: "stop", lang: "en", re: /./ } });
    }
    for (const rule of RULES) {
        const m = rule.re.exec(norm);
        if (!m) continue;
        if (rule.guard && negatedBefore(norm, m.index)) continue;
        if (rule.cls === "complaint" && REGULATION_WORD.test(m[0]) && isComplianceQuestion(norm)) continue;
        // "no thanks" or "not interested" inside a longer ongoing question is still a decline; nothing to guard
        hits.push({ rule });
    }
    if (hits.length === 0) return none;

    const askedToStop = hits.some((h) => h.rule.cls === "stop");
    for (const cls of CLASS_ORDER) {
        const hit = hits.find((h) => h.rule.cls === cls);
        if (hit) return { class: cls, language: hit.rule.lang, rule_id: hit.rule.id, asked_to_stop: askedToStop };
    }
    return none;
}

/** Classes that create a permanent suppression. */
export function isSuppressingClass(cls: StopClass | null): cls is "abuse" | "complaint" | "stop" {
    return cls === "abuse" || cls === "complaint" || cls === "stop";
}

export function suppressionReasonFor(cls: "abuse" | "complaint" | "stop"): "abuse" | "complaint" | "stop_request" {
    return cls === "stop" ? "stop_request" : cls;
}
