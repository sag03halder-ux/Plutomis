/**
 * The lead's name in "Pluto follow-ups" follow-ups. Pure functions, no I/O.
 *
 *   trustedFirstName   the first name to greet by, or "" when the data does not hold a real one (an emoji, a company, initials, a title, a
 *                      handle). We never guess a name: with "" the message is written without one.
 *   parseGreeting      reads the greeting at the start of a message (English, German, French, Spanish, Portuguese, Italian, Dutch, Hindi in
 *                      Latin letters) and the name it addresses.
 *   sameName           true when a greeted name is the lead's: ignores accents, case and hyphens, accepts one part of a double name and the
 *                      usual short forms (Mike for Michael).
 *   ensureGreeting     the program-side guarantee: a message that does not greet the lead by name gets the greeting added, never twice.
 */

/** Lowercase letters and digits only, without accents: "José", "JOSE" and "jose" fold to the same word. */
export function foldWord(s: unknown): string {
    return String(s ?? "").normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}
/** The folded words of a text, split at everything that is not a letter or a digit (so a hyphen or an apostrophe splits a word). */
export function foldWords(s: unknown): string[] {
    return String(s ?? "").normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

const TITLES = new Set([
    "dr", "doctor", "prof", "professor", "mr", "mrs", "ms", "miss", "mx", "sir", "madam", "madame", "monsieur", "mme", "herr", "frau", "senor", "sr", "sra", "shri", "shree", "smt", "sri",
    "ca", "cs", "er", "eng", "engr", "ing", "mag", "dipl", "mba", "phd", "md", "cpa", "rev", "capt", "col", "maj", "coach",
]);
const NOT_A_NAME = new Set([
    "unknown", "linkedin", "member", "user", "na", "none", "null", "undefined", "test", "lead", "there", "friend", "customer", "prospect", "admin", "info", "hello", "hi", "team",
    "private", "anonymous", "name", "firstname", "hiring", "careers", "jobs", "official", "recruiter", "ceo", "founder", "owner", "director", "manager", "president",
]);
const BUSINESS_WORD = new Set([
    "inc", "llc", "ltd", "limited", "gmbh", "ag", "pvt", "corp", "corporation", "co", "company", "plc", "bv", "srl", "group", "agency", "solutions", "consulting", "consultants", "studio",
    "studios", "labs", "technologies", "technology", "systems", "services", "digital", "media", "marketing", "capital", "ventures", "partners", "team", "software", "global", "holdings",
]);

const TOKEN = /^[\p{L}][\p{L}\p{M}'’-]{0,29}$/u;

function titleCase(token: string): string {
    const letters = token.replace(/[^\p{L}]/gu, "");
    const allUpper = letters === letters.toUpperCase();
    const allLower = letters === letters.toLowerCase();
    if (!allUpper && !allLower) return token;
    return token.toLowerCase().replace(/(^|[-'’])(\p{L})/gu, (_m, sep: string, ch: string) => `${sep}${ch.toUpperCase()}`);
}

/**
 * The first name to greet the lead by, or "" when there is none we can trust.
 * Not trusted: an emoji, digits, a handle or address, initials ("J." or "JL"), a title on its own ("Dr."), a company ("Acme Marketing"), a word such as
 * "Unknown" or "LinkedIn Member". A leading title is skipped ("Dr. Jordan Lee" gives Jordan). A double first name is kept only when the first-name
 * field holds it and the full name starts with it ("Anna Maria" in "Anna Maria Rossi"); ALL CAPS and all lowercase names are written in normal case.
 */
export function trustedFirstName(l: { first_name?: string; name?: string; company?: string }): string {
    // a field that starts with an emoji ("🚀 Growth Hacker") or holds nothing but emoji is a slogan, not a name: nothing to trust in it
    const startsWithEmoji = (v: unknown) => /^\s*[\p{Extended_Pictographic}]/u.test(String(v ?? ""));
    if (startsWithEmoji(l.first_name) || startsWithEmoji(l.name)) return "";
    const fieldRaw = clean(l.first_name);
    const nameRaw = clean(l.name);
    const company = foldWords(l.company).join("");
    const nameTokens = tokensOf(nameRaw);
    const wholeName = foldWords(nameRaw).join("");
    // a name that is the company ("Acme Marketing Agency"), or holds a business word, is not a person
    if (wholeName && company && wholeName === company) return "";
    if (nameTokens.some((t) => BUSINESS_WORD.has(foldWord(t)))) return "";
    const fromField = tokensOf(fieldRaw);
    if (fromField.some((t) => BUSINESS_WORD.has(foldWord(t)))) return "";
    const candidates: string[][] = [];
    if (fromField.length) {
        if (fromField.length >= 2 && nameTokens.length > fromField.length && fromField.every((t, i) => foldWord(t) === foldWord(nameTokens[i]))) candidates.push(fromField.slice(0, 2).length === fromField.length ? fromField : [fromField[0]!]);
        else candidates.push([fromField[0]!]);
    }
    if (nameTokens.length) candidates.push([nameTokens[0]!]);
    for (const parts of candidates) {
        if (parts.length > 2) continue;
        if (parts.every(isRealToken)) return parts.map(titleCase).join(" ");
    }
    return "";
}

/** Emoji and decorations out, and the leading titles ("Dr.", "Prof") dropped; what is left is split into words. */
function clean(v: unknown): string {
    return String(v ?? "")
        .normalize("NFKC")
        .replace(/[\p{Extended_Pictographic}️‍]/gu, " ")
        .replace(/\s+/g, " ")
        .trim();
}
function tokensOf(s: string): string[] {
    const raw = s.split(/\s+/).filter(Boolean);
    while (raw.length > 1 && TITLES.has(foldWord(raw[0]))) raw.shift();
    return raw;
}
function isRealToken(t: string): boolean {
    const bare = t.replace(/\.$/, "");
    if (/[@/\\|&+()[\]{}#_=*\d]/.test(bare) || /^www|^https?/i.test(bare)) return false;
    if (!TOKEN.test(bare)) return false;
    const f = foldWord(bare);
    if (f.length < 2 || TITLES.has(f) || NOT_A_NAME.has(f)) return false;
    // initials: "J." (a dot after a single letter) or two capitals "JL"
    if (/\.$/.test(t) && f.length <= 1) return false;
    if (/^\p{Lu}{2}$/u.test(bare)) return false;
    return true;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// short forms
// ---------------------------------------------------------------------------------------------------------------------------------------------

const SHORT_FORMS = [
    ["michael", "mike", "mick", "mikey"], ["robert", "rob", "bob", "bobby", "robbie"], ["william", "will", "bill", "billy", "liam"], ["richard", "rick", "rich", "dick", "ricky"],
    ["james", "jim", "jimmy", "jamie"], ["john", "jon", "johnny", "jack"], ["joseph", "joe", "joey"], ["thomas", "tom", "tommy"], ["charles", "charlie", "chuck"],
    ["christopher", "chris"], ["daniel", "dan", "danny"], ["matthew", "matt"], ["anthony", "tony"], ["andrew", "andy", "drew"], ["david", "dave", "davey"], ["steven", "stephen", "steve"],
    ["edward", "ed", "eddie", "ted", "teddy"], ["elizabeth", "liz", "beth", "betty", "lizzie", "eliza"], ["katherine", "catherine", "kate", "katie", "kathy", "cathy", "kat"],
    ["jennifer", "jen", "jenny"], ["margaret", "maggie", "meg", "peggy"], ["patricia", "pat", "patty", "trish"], ["alexander", "alex", "xander"], ["alexandra", "alex", "sandra"],
    ["nicholas", "nick", "nico"], ["benjamin", "ben", "benny"], ["samuel", "sam", "sammy"], ["jonathan", "jon", "jonny"], ["timothy", "tim", "timmy"], ["victoria", "vicky", "tori"],
    ["rebecca", "becky", "becca"], ["susan", "sue", "susie"], ["deborah", "deb", "debbie"], ["jessica", "jess", "jessie"], ["stephanie", "steph"], ["gregory", "greg"],
    ["kenneth", "ken", "kenny"], ["ronald", "ron", "ronnie"], ["donald", "don", "donny"], ["lawrence", "laurence", "larry"], ["raymond", "ray"], ["frederick", "fred", "freddie"],
    ["henry", "harry", "hank"], ["theodore", "theo", "ted"], ["jacob", "jake"], ["abigail", "abby"], ["madeline", "maddie"], ["christine", "chris", "christy"], ["amanda", "mandy"],
    ["francesca", "fran", "frankie"], ["francis", "frank", "frankie"], ["joshua", "josh"], ["zachary", "zach", "zack"], ["nathaniel", "nate", "nathan"], ["peter", "pete"],
    ["philip", "phil"], ["gabriel", "gabe"], ["isabella", "isabel", "bella", "izzy"], ["natalie", "nat"], ["olivia", "liv", "livvy"],
];
const SHORT = new Map<string, Set<string>>();
for (const group of SHORT_FORMS) for (const a of group) for (const b of group) if (a !== b) (SHORT.get(a) ?? SHORT.set(a, new Set()).get(a)!).add(b);

/** The words plus the usual short forms of each ("michael" adds "mike"). */
export function withShortForms(words: Iterable<string>): Set<string> {
    const out = new Set(words);
    for (const w of [...out]) for (const alt of SHORT.get(w) ?? []) out.add(alt);
    return out;
}

/** The folded words that count as "the lead's name" (every part of the name, the parts of a hyphenated name, and the usual short forms). */
export function leadNameWords(l: { name?: string; first_name?: string }): Set<string> {
    return withShortForms(foldWords(`${l.name ?? ""} ${l.first_name ?? ""}`));
}

/** True when every word of the greeted name is a word of the lead's name (accents, case, hyphens and short forms do not matter). */
export function sameName(greeted: string, l: { name?: string; first_name?: string }): boolean {
    const words = foldWords(greeted);
    if (!words.length) return false;
    const mine = leadNameWords(l);
    return words.every((w) => mine.has(w));
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// greetings
// ---------------------------------------------------------------------------------------------------------------------------------------------

const GREETING_WORDS = String.raw`(?:hi|hello|hey|dear|good\s+(?:morning|afternoon|evening)|greetings|hallo|guten\s+(?:tag|morgen|abend)|liebe[rs]?|sehr\s+geehrte[rs]?|servus|moin|bonjour|bonsoir|salut|cher|ch[eè]re|hola|buenos\s+d[ií]as|buenas\s+(?:tardes|noches)|estimad[oa]|ol[aá]|oi|bom\s+dia|boa\s+tarde|ciao|buongiorno|buonasera|gentile|salve|hoi|goedemorgen|beste|namaste|namaskar|pranam|vanakkam|hej)`;
const GREETING_AT_START = new RegExp(`^(\\s*)(${GREETING_WORDS})(?![\\p{L}\\p{M}])`, "iu");
const FILLER = /^(?:\s*,)?\s*(there|everyone|team|all|folks|friend)(?![\p{L}])/iu;
const TITLE_RE = /^\s*(?:(?:mr|mrs|ms|miss|dr|prof|herr|frau|sr|sra|sir|madam|madame|monsieur|mme|senor|señor|shri|smt)\b\.?)\s*/i;
const NAME_TOKEN = /^\s*(\p{Lu}[\p{L}\p{M}'’-]*)/u;
/** Capitalised words that start a sentence and so are not part of a name: "Hi Jordan I saw ..." must not read "I" as a name. */
const NOT_NAME_START = new Set([
    "i", "we", "my", "our", "just", "quick", "thanks", "thank", "hope", "saw", "noticed", "happy", "sorry", "the", "a", "an", "it", "your", "you", "and", "but", "so", "if", "this", "that", "as",
    "ich", "wir", "mein", "ihr", "sie", "ein", "eine", "danke", "je", "nous", "mon", "votre", "vous", "yo", "nosotros", "mi", "su", "usted", "eu", "nos", "io", "noi", "mio", "aapka", "kya",
]);

export type Greeting = {
    /** the greeting word(s) as written, e.g. "Hi", "Guten Tag" */
    word: string;
    /** the name that is addressed (titles removed), "" for "Hi," and "Hi there," */
    name: string;
    /** "there", "everyone" ... when the greeting is addressed to nobody in particular */
    filler: string;
    /** the text before the greeting (white space) and the index where the greeting (with its name) ends */
    start: number;
    end: number;
};

/**
 * The greeting at the start of a text, or null. "Hi, I saw ..." and "Hi there, I ..." greet nobody by name. `end` is where the greeting ends: after
 * the greeting word, or after "there" or the name, never after a comma.
 */
export function parseGreeting(text: string): Greeting | null {
    const m = GREETING_AT_START.exec(text);
    if (!m) return null;
    const word = m[2]!;
    const start = m[1]!.length;
    const afterWord = m[0].length;
    const nobody = (filler = ""): Greeting => ({ word, name: "", filler, start, end: afterWord });
    const rest = text.slice(afterWord);
    const filler = FILLER.exec(rest);
    if (filler) return { word, name: "", filler: filler[1]!, start, end: afterWord + filler[0].length };
    const comma = /^\s*,\s*/.exec(rest);
    if (!comma && !/^\s/.test(rest)) return nobody();
    let offset = afterWord + (comma ? comma[0].length : 0);
    let after = rest.slice(comma ? comma[0].length : 0);
    const title = TITLE_RE.exec(after);
    if (title) {
        offset += title[0].length;
        after = after.slice(title[0].length);
    }
    const names: { token: string; end: number }[] = [];
    let cursor = 0;
    while (names.length < 3) {
        const t = NAME_TOKEN.exec(after.slice(cursor));
        if (!t) break;
        if (NOT_NAME_START.has(foldWord(t[1]))) break;
        cursor += t[0].length;
        names.push({ token: t[1]!, end: cursor });
    }
    if (!names.length) return nobody();
    // after a comma ("Hi, Jordan, ...") a name must be followed by punctuation or the end; without a comma ("Hi Jordan I saw ...") the first word is the name
    const punctuated = (end: number) => /^\s*(?:[,!.:;?\u2013\u2014-]|$)/.test(after.slice(end)) || /^\s+(?:ji|sir|madam|saab|sahab)\b/i.test(after.slice(end));
    const last = names[names.length - 1]!;
    if (comma && !punctuated(last.end)) {
        // "Hi, Alex Northwind is ..." is not a greeting by name unless the first word alone is followed by punctuation
        return punctuated(names[0]!.end) ? { word, name: names[0]!.token, filler: "", start, end: offset + names[0]!.end } : nobody();
    }
    if (names.length > 1 && !punctuated(last.end)) return { word, name: names[0]!.token, filler: "", start, end: offset + names[0]!.end };
    return { word, name: names.map((n) => n.token).join(" "), filler: "", start, end: offset + last.end };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// the guarantee
// ---------------------------------------------------------------------------------------------------------------------------------------------

const LANG_WORDS: Record<string, string[]> = {
    en: ["the", "and", "you", "your", "we", "would", "for", "with", "this", "that", "are", "have", "can", "will", "about", "my", "our", "is", "to", "of"],
    de: ["und", "der", "die", "das", "ich", "sie", "nicht", "mit", "für", "ein", "eine", "haben", "wir", "ihr", "ihre", "bei", "von", "zu", "auf", "ist", "wäre", "gerne", "kurz", "über"],
    fr: ["et", "le", "la", "les", "je", "vous", "nous", "pour", "avec", "une", "un", "des", "est", "chez", "que", "pas", "votre", "vos", "sur", "dans", "ce", "cette"],
    es: ["el", "la", "los", "las", "yo", "usted", "para", "con", "una", "un", "es", "en", "que", "por", "tu", "su", "vi", "te", "le", "gustaría", "interesaría"],
    pt: ["os", "as", "eu", "você", "para", "com", "uma", "um", "é", "em", "que", "não", "seu", "sua", "vi", "gostaria"],
    it: ["il", "la", "lo", "gli", "io", "lei", "per", "con", "una", "un", "è", "che", "non", "suo", "sua", "ho", "visto", "vorrei"],
    nl: ["en", "de", "het", "een", "ik", "je", "jij", "voor", "met", "dat", "niet", "wij", "uw", "jouw", "bij", "van"],
    // Hindi written in Latin letters
    hi: ["aap", "aapka", "aapki", "aapke", "ka", "ki", "ke", "hai", "hain", "kya", "main", "mein", "liye", "ek", "nahi", "aur", "se", "ko", "bhi", "karna", "batana", "dekha", "madad", "kaise"],
};
const GREETING_FOR: Record<string, string> = { en: "Hi", de: "Hallo", fr: "Bonjour", es: "Hola", pt: "Olá", it: "Ciao", nl: "Hallo", hi: "Hi" };

/** The language of a text when it is clearly one of the above (or Hindi in Latin letters), "latin" for any other text in Latin letters, "other" otherwise. */
export function guessLanguage(text: string): string {
    const letters = String(text ?? "").replace(/[^\p{L}]/gu, "");
    if (!letters) return "other";
    const latin = (letters.match(/\p{Script=Latin}/gu) ?? []).length;
    if (latin / letters.length < 0.9) return "other";
    const words = String(text).toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
    const score = (list: string[]) => words.filter((w) => list.includes(w)).length;
    const ranked = Object.keys(LANG_WORDS).map((k) => ({ k, n: score(LANG_WORDS[k]!) })).sort((a, b) => b.n - a.n);
    const best = ranked[0]!;
    const second = ranked[1]!;
    if (best.n >= 2 && best.n > second.n) return best.k;
    // a short text in plain ASCII letters with no word of any other language on the list: English (a Polish, Turkish or Czech text has letters outside ASCII)
    if (/^[\x00-\x7f]*$/.test(String(text)) && ranked.filter((r) => r.k !== "en").every((r) => r.n === 0)) return "en";
    return "latin";
}

export type GreetingResult = { text: string; action: "kept" | "added" | "completed" | "skipped_too_long" | "skipped_language" | "none" };

/**
 * The program-side guarantee that a lead with a trusted first name is greeted by it. A text that already greets them, or already uses the first name in
 * its first line, is left alone (never a double greeting). "Hi there," and "Hi," are completed ("Hi Jordan,"); a text with no greeting gets one on its
 * own line ("Hi Jordan," in English, "Hallo Jordan," in German, ...). It never adds a placeholder and never makes the text longer than `maxChars`
 * (then it is left as it is). A text in a language it does not know, or in a script other than Latin, gets nothing: it could already have a greeting
 * of its own that is not on the list, and a second one is worse than none.
 */
export function ensureGreeting(text: string, opts: { first: string; maxChars: number; separator?: string }): GreetingResult {
    const first = opts.first.trim();
    if (!first) return { text, action: "none" };
    const body = text.trim();
    const g = parseGreeting(body);
    const firstWords = foldWords(first);
    const sameWords = (s: string) => {
        const w = foldWords(s);
        return w.length > 0 && w.every((x) => firstWords.includes(x));
    };
    if (g && g.name && sameWords(g.name)) return { text, action: "kept" };
    // "Jordan, I saw ..." or the name anywhere in the first line: the lead is already addressed by name
    // (case matters: a lead called Will is not addressed by "I will send")
    const firstLine = body.split(/\n/)[0]!.slice(0, 160);
    if (new RegExp(`(?<![\\p{L}])${first.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}])`, "u").test(firstLine)) return { text, action: "kept" };
    let out: string;
    let action: GreetingResult["action"];
    if (g) {
        // "Hi there," / "Hi," / "Hi, I saw ..." / a greeting by another name: the name goes in, the rest of the text stays as it is
        const after = body.slice(g.end);
        out = `${body.slice(0, g.start)}${g.word} ${first}${/^\s*[,!.:;]/.test(after) ? "" : ","}${after}`;
        action = "completed";
    } else {
        const lang = guessLanguage(body);
        if (lang === "other" || lang === "latin") return { text, action: "skipped_language" };
        const word = GREETING_FOR[lang] ?? "Hi";
        out = `${word} ${first},${opts.separator ?? "\n"}${body}`;
        action = "added";
    }
    if (out.length > opts.maxChars) return { text, action: "skipped_too_long" };
    return { text: out, action };
}
