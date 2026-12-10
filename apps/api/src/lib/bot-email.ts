/**
 * Email handling for the scheduling bot (stage B3/K6): parse an address out of the lead's reply, hint at typos, read a yes or no to "is that
 * right?", spot a refusal and an attempt to add other recipients. Deterministic, no model: an address comes from untrusted chat text, so
 * nothing here ever invents or "repairs" one. A typo hint is only a SUGGESTION the bot asks the lead to confirm.
 *
 * The rule the owner set: no calendar invite until the lead gave an address AND confirmed it back. This file only parses; the state
 * machine (bot-scheduling.ts) decides what the parse means.
 */
import { fold } from "./bot-dates.js";

export const EMAIL_SHAPE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** Domains of the big mail providers, used only to suggest a correction of a near miss. */
export const KNOWN_DOMAINS = [
    "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "hotmail.de", "hotmail.fr", "hotmail.it", "hotmail.es", "live.com", "msn.com", "yahoo.com", "yahoo.de", "yahoo.fr", "yahoo.it", "yahoo.es", "yahoo.co.uk",
    "icloud.com", "me.com", "aol.com", "proton.me", "protonmail.com", "gmx.de", "gmx.net", "gmx.com", "gmx.at", "gmx.ch", "web.de", "t-online.de", "freenet.de", "mail.com", "outlook.de", "outlook.fr",
    "orange.fr", "free.fr", "wanadoo.fr", "laposte.net", "sfr.fr", "libero.it", "virgilio.it", "tiscali.it", "alice.it", "telefonica.net", "terra.com.br", "uol.com.br", "bol.com.br", "ziggo.nl", "kpnmail.nl", "planet.nl", "hetnet.nl",
    "btinternet.com", "sky.com", "yandex.com", "zoho.com", "fastmail.com", "hey.com",
];
const KNOWN = new Set(KNOWN_DOMAINS);
const COMMON_TLDS = new Set(["com", "net", "org", "de", "fr", "es", "it", "nl", "pt", "uk", "io", "co", "at", "ch", "be", "eu", "br", "ar", "mx", "us", "ca", "au", "in", "se", "no", "dk", "fi", "pl", "cz", "ie", "info", "biz", "me", "ai", "app", "dev", "tech", "cloud"]);
const TLD_TYPOS: Record<string, string> = { con: "com", cm: "com", cmo: "com", ocm: "com", vom: "com", xom: "com", comm: "com", coom: "com", "c0m": "com", om: "com", cpm: "com", ney: "net", nte: "net", ogr: "org", rog: "org", edu_: "edu" };
const ROLE_LOCALS = new Set(["noreply", "no-reply", "donotreply", "do-not-reply", "mailer-daemon", "postmaster", "abuse", "root"]);

/** Edit distance with adjacent swaps (Damerau, restricted). Small inputs only. */
export function editDistance(a: string, b: string): number {
    const m = a.length;
    const n = b.length;
    if (Math.abs(m - n) > 3) return 99;
    const dp: number[][] = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
    for (let j = 0; j <= n; j++) dp[0]![j] = j;
    for (let i = 1; i <= m; i++) {
        for (let j = 1; j <= n; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            dp[i]![j] = Math.min(dp[i - 1]![j]! + 1, dp[i]![j - 1]! + 1, dp[i - 1]![j - 1]! + cost);
            if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) dp[i]![j] = Math.min(dp[i]![j]!, dp[i - 2]![j - 2]! + 1);
        }
    }
    return dp[m]![n]!;
}

export type EmailCheck = { ok: true; email: string } | { ok: false; reason: "format" | "too_long" | "role" };

/** Strict validation of one address. Lower cases it; never modifies the characters. */
export function validateEmail(raw: string): EmailCheck {
    const email = String(raw ?? "").trim().toLowerCase().replace(/^mailto:/, "").replace(/[.,;:!?)\]>"']+$/, "").replace(/^[<("'[]+/, "");
    if (email.length > 254) return { ok: false, reason: "too_long" };
    const at = email.lastIndexOf("@");
    if (at < 1) return { ok: false, reason: "format" };
    const local = email.slice(0, at);
    const domain = email.slice(at + 1);
    if (local.length > 64 || local.startsWith(".") || local.endsWith(".") || local.includes("..") || domain.includes("..")) return { ok: false, reason: "format" };
    if (!EMAIL_SHAPE.test(email)) return { ok: false, reason: "format" };
    const tld = domain.split(".").pop() ?? "";
    if (!/^[a-z]{2,24}$/.test(tld)) return { ok: false, reason: "format" };
    if (ROLE_LOCALS.has(local)) return { ok: false, reason: "role" };
    return { ok: true, email };
}

/** A corrected address when the domain looks like a typo of a well-known one (gmial.com, gmail.con); null when nothing is suspicious. */
export function typoHint(email: string): string | null {
    const at = email.lastIndexOf("@");
    if (at < 1) return null;
    const local = email.slice(0, at);
    const domain = email.slice(at + 1).toLowerCase();
    if (KNOWN.has(domain)) return null;
    const labels = domain.split(".");
    const tld = labels[labels.length - 1]!;
    // 1. a typo in the ending of any domain: "company.con"
    if (TLD_TYPOS[tld]) {
        const fixed = `${labels.slice(0, -1).join(".")}.${TLD_TYPOS[tld]}`;
        return `${local}@${fixed}`;
    }
    // 2. gmail.co, gmail.cm: a known provider name with the wrong ending
    const name = labels.slice(0, -1).join(".");
    for (const known of KNOWN_DOMAINS) {
        const knownName = known.split(".").slice(0, -1).join(".");
        if (name === knownName && known !== domain && (!COMMON_TLDS.has(tld) || tld === "co" || tld === "cm")) return `${local}@${known}`;
    }
    // 3. a near miss of a known domain: gmial.com, hotmial.com, outlok.com
    let best: { d: string; dist: number } | null = null;
    for (const known of KNOWN_DOMAINS) {
        const dist = editDistance(domain, known);
        const limit = known.length >= 10 ? 2 : 1;
        if (dist > 0 && dist <= limit && (!best || dist < best.dist)) best = { d: known, dist };
    }
    return best ? `${local}@${best.d}` : null;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// extraction
// ---------------------------------------------------------------------------------------------------------------------------------

const ADDRESS_RE = /[a-z0-9][a-z0-9._%+'-]*@[a-z0-9][a-z0-9.-]*\.[a-z]{2,}/gi;
const LOOSE_RE = /[^\s<>"'(),;]+@[^\s<>"'(),;]+/g;

/** "anna (at) gmail (dot) com", "anna[at]gmail.com", "anna at gmail dot com" to "anna@gmail.com". Plain " at " only counts with a spoken " dot ". */
export function deobfuscate(text: string): string {
    let t = String(text ?? "");
    t = t.replace(/\s*[(\[{]\s*(?:at|AT|At|@)\s*[)\]}]\s*/g, "@").replace(/\s*[(\[{]\s*(?:dot|DOT|Dot|punkt|point|punto|punt|ponto)\s*[)\]}]\s*/g, ".");
    t = t.replace(/\b([a-z0-9._%+-]+)\s+(?:at|AT)\s+([a-z0-9-]+(?:\s+(?:dot|punkt|point|punto|punt|ponto)\s+[a-z0-9-]+)+)\b/gi, (_m, local: string, domain: string) =>
        `${local}@${domain.replace(/\s+(?:dot|punkt|point|punto|punt|ponto)\s+/gi, ".")}`);
    return t;
}

export type ExtractedEmail = { raw: string; email: string | null; reason: "format" | "too_long" | "role" | null };

/** Every address-looking token of a message, in order, validated. A token with an @ that fails validation is reported as invalid. */
export function extractEmails(text: string): ExtractedEmail[] {
    const t = deobfuscate(text);
    const out: ExtractedEmail[] = [];
    const seen = new Set<string>();
    const consider = (raw: string) => {
        const v = validateEmail(raw);
        const key = (v.ok ? v.email : raw.toLowerCase()).trim();
        if (seen.has(key)) return;
        seen.add(key);
        out.push(v.ok ? { raw, email: v.email, reason: null } : { raw, email: null, reason: v.reason });
    };
    const strict = [...t.matchAll(ADDRESS_RE)].map((m) => m[0]);
    for (const raw of strict) consider(raw);
    // tokens with an @ that the strict pattern did not take ("anna@gmail", "anna@@x.com") are reported as invalid, once
    for (const m of t.matchAll(LOOSE_RE)) {
        const tok = m[0].replace(/[.,;:!?]+$/, "");
        if (!tok.includes("@")) continue;
        if (strict.some((s) => tok.toLowerCase().includes(s.toLowerCase()))) continue;
        consider(tok);
    }
    return out;
}

const OTHERS_RE = new RegExp(
    "(?<![a-z])(?:" +
        [
            "cc", "bcc", "also invite", "invite also", "add my", "add our", "include my", "include our", "forward (?:it|the invite|this) to", "send (?:it|the invite|this) to my", "my (?:assistant|secretary|colleague|coworker|boss|manager|team|wife|husband|partner|pa|ea)",
            "mein(?:e|en)? (?:assistent|assistentin|kollege|kollegin|chef|chefin|sekretaer|sekretaerin|team|frau|mann)", "setz ?(?:e)? ?(?:bitte )?(?:auch )?(?:in kopie|cc)", "auch einladen", "zusaetzlich",
            "mon (?:assistant|assistante|collegue|patron|equipe)", "ma (?:collegue|secretaire|femme)", "mettre en copie", "invitez aussi",
            "mi (?:asistente|secretaria|secretario|colega|jefe|jefa|equipo|esposa|esposo)", "con copia", "invita tambien", "anade a",
            "mijn (?:assistent|assistente|collega|baas|team|vrouw|man)", "in cc", "nodig ook", "voeg toe",
            "meu (?:assistente|colega|chefe|time)", "minha (?:assistente|secretaria|colega|chefe|esposa)", "convide tambem", "com copia",
            "mio (?:assistente|collega|capo|team|marito)", "mia (?:assistente|segretaria|collega|moglie)", "invita anche", "in copia",
        ].join("|") +
        ")(?![a-z])",
);

export type EmailParse =
    | { kind: "none" }
    | { kind: "one"; email: string; hint: string | null }
    | { kind: "invalid"; raw: string; reason: "format" | "too_long" | "role" }
    /** more than one address, or an address with an instruction to include somebody else: a person must look */
    | { kind: "others"; emails: string[] };

/** What a reply that should contain the lead's address says. Never throws; never repairs an address. */
export function parseEmailReply(text: string): EmailParse {
    const found = extractEmails(text);
    if (found.length === 0) return { kind: "none" };
    const valid = found.filter((f) => f.email).map((f) => f.email!);
    const f = fold(text);
    if (valid.length >= 2) return { kind: "others", emails: valid };
    if (valid.length === 1) {
        if (OTHERS_RE.test(f)) return { kind: "others", emails: valid };
        return { kind: "one", email: valid[0]!, hint: typoHint(valid[0]!) };
    }
    const bad = found.find((x) => !x.email)!;
    return { kind: "invalid", raw: bad.raw.slice(0, 80), reason: bad.reason ?? "format" };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// yes, no, refusal, link
// ---------------------------------------------------------------------------------------------------------------------------------

const YES = [
    "yes", "yep", "yeah", "yup", "ya", "yea", "yah", "yes please", "yes sir", "k", "kk", "done", "haan", "haan ji", "ji haan", "ji", "correct", "right", "thats right", "that is right", "that's right", "thats correct", "that is correct", "exactly", "confirmed", "confirm", "sure", "ok", "okay", "perfect", "absolutely", "indeed", "sounds good", "all good", "good", "go ahead", "please do", "yes thats right",
    "ja", "jawohl", "genau", "richtig", "stimmt", "korrekt", "passt", "klar", "gerne", "jep", "ja bitte", "das stimmt", "das passt", "ist richtig", "ja genau", "ja das stimmt",
    "oui", "exact", "c'est ca", "cest ca", "c'est correct", "cest correct", "d'accord", "parfait", "tout a fait", "bien sur", "oui c'est ca", "oui cest ca",
    "si", "sí", "correcto", "exacto", "claro", "vale", "perfecto", "de acuerdo", "asi es", "sí, correcto", "si correcto", "muy bien", "por supuesto",
    "klopt", "ja klopt", "juist", "prima", "goed", "inderdaad", "zeker", "dat klopt", "ja dat klopt",
    "sim", "correto", "certo", "exato", "perfeito", "isso mesmo", "isso", "claro que sim", "sim correto",
    "esatto", "giusto", "corretto", "perfetto", "va bene", "certo che si", "esattamente", "si certo", "si esatto",
].map(fold);
const NO = [
    "no", "nope", "nah", "wrong", "incorrect", "not right", "not correct", "thats wrong", "that's wrong", "that is wrong", "not quite", "negative", "no thats not right", "no that's not right", "not that one",
    "nein", "falsch", "nicht richtig", "nicht ganz", "das stimmt nicht", "stimmt nicht", "nee",
    "non", "faux", "incorrect", "pas ca", "ce n'est pas ca", "ce nest pas ca", "pas exact",
    "no es", "no es correcto", "incorrecto", "equivocado", "no exactamente", "no es asi",
    "nee", "niet juist", "onjuist", "klopt niet", "dat klopt niet", "niet helemaal",
    "nao", "errado", "incorreto", "nao e", "nao esta certo",
    "sbagliato", "non e corretto", "non e giusto", "non esattamente",
].map(fold);

/**
 * Letters typed twice or more count once, on both sides: "Yupp", "yesss", "okk", "yeahh" and "nooo" are the yes and no of the lists.
 * Until 2026-11-21 only the exact list words counted: a lead answered "Yupp" twice and got the same "Is that right?" twice, no invite.
 */
const squeeze = (s: string) => s.replace(/([a-z])\1+/g, "$1");
const yesSet = new Set(YES);
const noSet = new Set(NO);
const yesSqueezed = new Set(YES.map(squeeze));
const noSqueezed = new Set(NO.map(squeeze));
const isYes = (phrase: string) => yesSet.has(phrase) || (!noSet.has(phrase) && yesSqueezed.has(squeeze(phrase)));
const isNo = (phrase: string) => noSet.has(phrase) || (!yesSet.has(phrase) && noSqueezed.has(squeeze(phrase)));
/** A reply that is only an approving emoji (thumbs up, check mark, OK hand). */
const APPROVING_EMOJI = /^(?:\u{1F44D}|\u2705|\u2714\uFE0F?|\u{1F44C}|\u2611\uFE0F?)(?:\u{1F3FB}|\u{1F3FC}|\u{1F3FD}|\u{1F3FE}|\u{1F3FF})?(?:\s*(?:\u{1F44D}|\u2705|\u{1F44C}))*$/u;

export type Confirmation = { kind: "yes" | "no" | "unclear"; /** another address in the same message (a correction) */ email: string | null; /** the message says more than a yes or no */ extra: boolean };

/** The answer to "I will send the invite to X, is that right?". A yes with a different address in it is a correction, never a yes. */
/** for the tests: the two lists never meet once letters are squeezed */
export const __confirmationLists = { yes: YES, no: NO, squeeze };

export function parseConfirmation(text: string, candidate: string | null): Confirmation {
    const emails = extractEmails(text).filter((e) => e.email).map((e) => e.email!);
    const other = emails.find((e) => e !== candidate) ?? null;
    if (other) return { kind: "no", email: other, extra: false };
    const withoutEmails = fold(deobfuscate(text).replace(ADDRESS_RE, " "));
    const words = withoutEmails.replace(/[?.!,;:]+/g, " ").replace(/\s+/g, " ").trim();
    if (!words && emails.length === 1 && emails[0] === candidate) return { kind: "yes", email: null, extra: false };
    const tokens = words.split(" ").filter(Boolean);
    const extra = tokens.length > 8 || /\?/.test(text);
    // the whole text is a yes or a no phrase, or it starts with one
    if (isYes(words)) return { kind: "yes", email: null, extra: false };
    if (isNo(words)) return { kind: "no", email: null, extra: false };
    if (APPROVING_EMOJI.test(text.trim())) return { kind: "yes", email: null, extra: false };
    for (const n of [4, 3, 2, 1]) {
        const head = tokens.slice(0, n).join(" ");
        if (isNo(head)) return { kind: "no", email: null, extra };
        if (isYes(head)) return { kind: "yes", email: null, extra };
    }
    // "yes, thats right" where punctuation split the tokens differently
    const lead = fold(text).split(/[,.!;]/)[0]!.trim();
    if (isNo(lead)) return { kind: "no", email: null, extra };
    if (isYes(lead)) return { kind: "yes", email: null, extra };
    if (emails.length === 1 && emails[0] === candidate && tokens.length <= 6) return { kind: "yes", email: null, extra };
    return { kind: "unclear", email: null, extra };
}

const NO_EMAIL_RE = new RegExp(
    "(?<![a-z])(?:" +
        [
            "(?:rather|prefer) not (?:share|give|say|send)", "prefer not to", "don'?t want to (?:share|give)", "do not want to (?:share|give)", "not comfortable (?:sharing|giving)", "no email", "without (?:an )?email", "not (?:going )?to (?:share|give) my (?:email|mail)", "no need for (?:an )?(?:invite|email)", "just (?:send|share) (?:me )?(?:a|the|your) link", "no invite",
            "lieber nicht", "keine e-?mail", "keine mail", "moechte meine (?:e-?mail|mail) nicht", "will meine (?:e-?mail|mail) nicht", "ohne (?:e-?mail|einladung)", "schicken sie mir (?:einfach )?(?:einen|den) link", "nur (?:einen|den) link",
            "je prefere ne pas", "pas d'?e-?mail", "pas de mail", "sans e-?mail", "sans invitation", "envoyez moi (?:juste )?(?:un|le) lien",
            "prefiero no", "no quiero (?:dar|compartir)", "sin (?:correo|email|invitacion)", "enviame (?:solo )?(?:un|el) enlace", "solo (?:un|el) enlace",
            "liever niet", "geen e-?mail", "geen mail", "zonder (?:e-?mail|uitnodiging)", "stuur (?:me )?(?:gewoon )?(?:een|de) link",
            "prefiro nao", "nao quero (?:dar|compartilhar|passar)", "sem (?:e-?mail|convite)", "so (?:me )?(?:mande|envie) (?:o|um) link",
            "preferisco non", "non voglio (?:dare|condividere)", "senza (?:e-?mail|invito)", "mandami (?:solo )?(?:il|un) link", "solo (?:il|un) link",
        ].join("|") +
        ")(?![a-z])",
);
/** The lead does not want to give an address (or asks for a link instead). */
export const refusesEmail = (text: string) => NO_EMAIL_RE.test(fold(text).replace(/'/g, "'"));

const LINK_RE = /(?<![a-z])(?:link|calendly|cal\.com|booking page|booking link|buchungslink|terminlink|lien|enlace|enlance|koppeling|ligacao|collegamento)(?![a-z])/;
/** The lead asks for a link ("send me your calendar link"). */
export const asksForLink = (text: string) => LINK_RE.test(fold(text));
