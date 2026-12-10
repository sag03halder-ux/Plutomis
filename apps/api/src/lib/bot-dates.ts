/**
 * Natural-language date resolution for the scheduling bot (stage B3/K6). Deterministic: no model, no network, no clock except the `now` the
 * caller passes in. "tomorrow afternoon", "next Tuesday at 3", "Donnerstag vormittag", "in two weeks", "between 2 and 4", "3pm CET".
 *
 * The result is a CONSTRAINT, never an instant: local dates (inclusive range), an optional weekday filter, and an optional window of
 * minutes of the day, all in one IANA zone. The slot engine turns a constraint into real slots (`constraintToWindows` gives the UTC
 * intervals, built with the DST-safe helpers of services/booking/tz.ts), so a daylight saving change can never shift what a lead asked for.
 *
 * Rules the tests pin:
 *  - ambiguous input is reported as `ambiguous` (the bot asks), never guessed: "next Tuesday" while this week's Tuesday is still ahead,
 *    a bare weekday that is today, a slash date such as 3/4 in English, "at 7", a date in the past;
 *  - zones are IANA ids only: "3pm CET" resolves through a fixed abbreviation table to a named zone (Europe/Berlin), so daylight saving
 *    is applied by the zone, and "UTC+2" (not a zone) is reported as `ambiguous` with reason `zone_offset`;
 *  - languages: en, de, fr, es, nl, pt, it. The language is a hint only; every pack is tried and the one that understands most of the
 *    text wins, so mixed or unmarked messages still work.
 */
import { addDaysToDate, compareDates, isValidIanaTimeZone, isoWeekdayOfDate, localDateOf, localParts, wallRangeToUtc } from "../services/booking/tz.js";

export const DATE_LANGUAGES = ["en", "de", "fr", "es", "nl", "pt", "it"] as const;
export type DateLanguage = (typeof DATE_LANGUAGES)[number];

export type DateConstraint = {
    /** the zone every field below is read in */
    tz: string;
    /** the lead stated the zone in the message (otherwise it is the zone passed in) */
    explicitZone: boolean;
    /** local dates, inclusive; null when the lead gave only a time or a part of the day */
    startDate: string | null;
    endDate: string | null;
    /** ISO weekdays (1 Monday .. 7 Sunday) that count inside the range, null for every day */
    weekdays: number[] | null;
    /** window inside the day in minutes after local midnight (timeTo exclusive); null: no limit */
    timeFrom: number | null;
    timeTo: number | null;
    /** timeFrom is one specific start time the lead named ("at 15:30") */
    exact: boolean;
    /** the language pack that understood the text */
    language: DateLanguage | null;
    /** the pieces of the text that were understood, for the tool call log */
    matched: string[];
};

export type AmbiguityReason =
    | "next_weekday_this_week" | "weekday_is_today" | "this_weekday_passed" | "numeric_date_order" | "hour_ambiguous" | "past_date" | "zone_offset" | "weekend_this_week";

export type ResolveResult =
    | { status: "ok"; constraint: DateConstraint }
    | { status: "ambiguous"; reason: AmbiguityReason; /** the readings the lead may have meant, as local dates */ options: string[]; hour?: number; language: DateLanguage | null }
    | { status: "none" };

export type ResolveContext = { now: number; tz: string; language?: string | null };

// ---------------------------------------------------------------------------------------------------------------------------------
// text folding
// ---------------------------------------------------------------------------------------------------------------------------------

/** lower case, accents out, german sharp s expanded, quotes unified; letters, digits and the separators times and dates use stay. */
export function fold(input: string): string {
    return String(input ?? "")
        .replace(/ß/g, "ss")
        .replace(/ä/gi, "ae").replace(/ö/gi, "oe").replace(/ü/gi, "ue")
        .normalize("NFKD")
        .replace(/[̀-ͯ]/g, "")
        .toLowerCase()
        .replace(/[‘’ʼ`´]/g, "'")
        .replace(/[–—−]/g, "-")
        .replace(/[^a-z0-9:.,/+\-'\s?]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}
// "ae/oe/ue" expansion: the packs below are written in the expanded form (maerz, nachste -> naechste, zwoelf, fuenf).

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const alt = (list: string[]) => [...list].sort((a, b) => b.length - a.length).map(esc).join("|");

// ---------------------------------------------------------------------------------------------------------------------------------
// vocabulary
// ---------------------------------------------------------------------------------------------------------------------------------

type Pack = {
    weekdays: string[][]; // index 0 = Monday
    months: string[][]; // index 0 = January
    today: string[];
    tonight: string[];
    tomorrow: string[];
    dayAfter: string[];
    yesterday: string[];
    morning: string[];
    forenoon: string[];
    noonPart: string[];
    afternoon: string[];
    evening: string[];
};

const PACKS: Record<DateLanguage, Pack> = {
    en: {
        weekdays: [["monday"], ["tuesday", "tues", "tue"], ["wednesday", "weds", "wed"], ["thursday", "thurs", "thur", "thu"], ["friday", "fri"], ["saturday"], ["sunday"]],
        months: [["january", "jan"], ["february", "feb"], ["march", "mar"], ["april", "apr"], ["may"], ["june", "jun"], ["july", "jul"], ["august", "aug"], ["september", "sept", "sep"], ["october", "oct"], ["november", "nov"], ["december", "dec"]],
        today: ["today", "2day"], tonight: ["tonight", "this evening"], tomorrow: ["tomorrow", "tomorow", "tmrw", "tmr"], dayAfter: ["day after tomorrow", "the day after tomorrow"], yesterday: ["yesterday"],
        morning: ["early morning", "in the morning", "morning", "mornings", "am slot"], forenoon: [], noonPart: ["around lunch", "lunchtime", "lunch time", "at lunch", "over lunch"],
        afternoon: ["late afternoon", "early afternoon", "in the afternoon", "afternoon", "afternoons", "after lunch"], evening: ["in the evening", "evening", "evenings"],
    },
    de: {
        weekdays: [["montag"], ["dienstag"], ["mittwoch"], ["donnerstag"], ["freitag"], ["samstag", "sonnabend"], ["sonntag"]],
        months: [["januar", "jaenner", "jan"], ["februar", "feb"], ["maerz", "marz"], ["april"], ["mai"], ["juni"], ["juli"], ["august"], ["september", "sept"], ["oktober", "okt"], ["november", "nov"], ["dezember", "dez"]],
        today: ["heute"], tonight: ["heute abend", "heute nacht", "heut abend"], tomorrow: ["morgen", "morgn"], dayAfter: ["uebermorgen", "ubermorgen"], yesterday: ["gestern"],
        morning: ["heute morgen", "morgens", "frueh", "fruehmorgens", "in der frueh"], forenoon: ["vormittags", "vormittag"], noonPart: ["mittags", "mittag", "mittagszeit"],
        afternoon: ["nachmittags", "nachmittag"], evening: ["abends", "abend"],
    },
    fr: {
        weekdays: [["lundi"], ["mardi"], ["mercredi"], ["jeudi"], ["vendredi"], ["samedi"], ["dimanche"]],
        months: [["janvier"], ["fevrier"], ["mars"], ["avril"], ["mai"], ["juin"], ["juillet"], ["aout"], ["septembre"], ["octobre"], ["novembre"], ["decembre"]],
        today: ["aujourd'hui", "aujourdhui", "aujourd hui"], tonight: ["ce soir", "cette nuit"], tomorrow: ["demain"], dayAfter: ["apres-demain", "apres demain"], yesterday: ["hier"],
        morning: ["le matin", "matin", "matinee", "dans la matinee"], forenoon: [], noonPart: ["a midi", "midi"], afternoon: ["apres-midi", "apres midi", "l'apres-midi"], evening: ["le soir", "soir", "soiree", "en soiree"],
    },
    es: {
        weekdays: [["lunes"], ["martes"], ["miercoles"], ["jueves"], ["viernes"], ["sabado"], ["domingo"]],
        months: [["enero"], ["febrero"], ["marzo"], ["abril"], ["mayo"], ["junio"], ["julio"], ["agosto"], ["septiembre", "setiembre"], ["octubre"], ["noviembre"], ["diciembre"]],
        today: ["hoy"], tonight: ["esta noche"], tomorrow: ["manana", "mañana"], dayAfter: ["pasado manana"], yesterday: ["ayer"],
        morning: ["por la manana", "en la manana", "de la manana", "a la manana", "temprano"], forenoon: [], noonPart: ["mediodia", "medio dia"],
        afternoon: ["por la tarde", "en la tarde", "de la tarde", "la tarde", "tarde"], evening: ["por la noche", "en la noche", "de la noche", "noche"],
    },
    nl: {
        weekdays: [["maandag"], ["dinsdag"], ["woensdag"], ["donderdag"], ["vrijdag"], ["zaterdag"], ["zondag"]],
        months: [["januari"], ["februari"], ["maart"], ["april"], ["mei"], ["juni"], ["juli"], ["augustus"], ["september"], ["oktober"], ["november"], ["december"]],
        today: ["vandaag"], tonight: ["vanavond", "vannacht"], tomorrow: ["morgen"], dayAfter: ["overmorgen"], yesterday: ["gisteren"],
        morning: ["morgenochtend", "'s ochtends", "s ochtends", "ochtend", "'s morgens", "s morgens", "voormiddag", "'s voormiddags"], forenoon: [], noonPart: ["'s middags", "s middags", "tussen de middag"],
        afternoon: ["namiddag", "'s namiddags", "s namiddags", "middag"], evening: ["'s avonds", "s avonds", "avond"],
    },
    pt: {
        weekdays: [["segunda-feira", "segunda feira", "segunda"], ["terca-feira", "terca feira", "terca"], ["quarta-feira", "quarta feira", "quarta"], ["quinta-feira", "quinta feira", "quinta"], ["sexta-feira", "sexta feira", "sexta"], ["sabado"], ["domingo"]],
        months: [["janeiro"], ["fevereiro"], ["marco"], ["abril"], ["maio"], ["junho"], ["julho"], ["agosto"], ["setembro"], ["outubro"], ["novembro"], ["dezembro"]],
        today: ["hoje"], tonight: ["hoje a noite", "esta noite"], tomorrow: ["amanha"], dayAfter: ["depois de amanha"], yesterday: ["ontem"],
        morning: ["de manha", "pela manha", "a manha", "manha"], forenoon: [], noonPart: ["meio-dia", "meio dia"], afternoon: ["a tarde", "da tarde", "pela tarde", "tarde"], evening: ["a noite", "da noite", "pela noite", "noite"],
    },
    it: {
        weekdays: [["lunedi"], ["martedi"], ["mercoledi"], ["giovedi"], ["venerdi"], ["sabato"], ["domenica"]],
        months: [["gennaio"], ["febbraio"], ["marzo"], ["aprile"], ["maggio"], ["giugno"], ["luglio"], ["agosto"], ["settembre"], ["ottobre"], ["novembre"], ["dicembre"]],
        today: ["oggi"], tonight: ["stasera", "stanotte"], tomorrow: ["domani"], dayAfter: ["dopodomani"], yesterday: ["ieri"],
        morning: ["di mattina", "la mattina", "mattina", "mattinata"], forenoon: [], noonPart: ["mezzogiorno"], afternoon: ["del pomeriggio", "di pomeriggio", "il pomeriggio", "pomeriggio"], evening: ["di sera", "la sera", "sera", "serata"],
    },
};

/** words of any language: "next", "this", "coming" */
const NEXT_WORDS = ["next", "naechste", "naechsten", "naechster", "naechstes", "nachste", "nachsten", "prochain", "prochaine", "proximo", "proxima", "que viene", "que vem", "prossimo", "prossima", "volgende"];
const COMING_WORDS = ["coming", "upcoming", "kommende", "kommenden", "kommender", "kommendes", "komende", "aanstaande"];
const THIS_WORDS = ["this", "diese", "diesen", "dieser", "dieses", "cette", "ce", "este", "esta", "deze", "questo", "questa", "essa", "esse"];

const NUM_WORDS: Record<string, number> = {
    a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
    ein: 1, eine: 1, einem: 1, einer: 1, eins: 1, zwei: 2, drei: 3, vier: 4, fuenf: 5, funf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9, zehn: 10, elf: 11, zwoelf: 12, zwolf: 12,
    un: 1, une: 1, deux: 2, trois: 3, quatre: 4, cinq: 5, sept: 7, huit: 8, neuf: 9, dix: 10, onze: 11, douze: 12,
    uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12,
    een: 1, twee: 2, drie: 3, vijf: 5, zes: 6, zeven: 7, negen: 9, tien: 10, twaalf: 12,
    um: 1, uma: 1, dois: 2, duas: 2, quatro: 4, cinco_: 5, sete: 7, oito: 8, dez: 10, doze: 12,
    due: 2, tre: 3, quattro: 4, cinque: 5, sei: 6, sette: 7, otto: 8, nove: 9, dieci: 10, undici: 11, dodici: 12,
};
const NUM_ALT = alt(Object.keys(NUM_WORDS).filter((k) => !k.endsWith("_")));
const numOf = (s: string): number | null => {
    const t = s.trim();
    if (/^\d+$/.test(t)) return Number(t);
    return Object.prototype.hasOwnProperty.call(NUM_WORDS, t) ? NUM_WORDS[t]! : null;
};
/** a count: digits or a number word */
const COUNT = `(\\d{1,3}|(?:${NUM_ALT})(?![a-z]))`;

const UNIT_DAY = ["days", "day", "tagen", "tage", "tag", "jours", "jour", "dias", "dia", "dagen", "dag", "giorni", "giorno"];
const UNIT_WEEK = ["weeks", "week", "wochen", "woche", "semaines", "semaine", "semanas", "semana", "weken", "settimane", "settimana"];
const UNIT_MONTH = ["months", "month", "monaten", "monate", "monat", "mois", "meses", "mes", "maanden", "maand", "mesi", "mese"];
const UNIT_HOUR = ["hours", "hour", "stunden", "stunde", "heures", "heure", "horas", "hora", "uur", "uren", "ore", "ora"];
const IN_WORDS = ["in", "dans", "en", "over", "tra", "fra", "daqui a", "dentro de", "dentro", "em", "within"];

/** zone abbreviations people write, mapped to a NAMED zone so daylight saving is applied by the zone, never by a fixed offset. */
const ZONE_ABBR: Record<string, string> = {
    cet: "Europe/Berlin", cest: "Europe/Berlin", mez: "Europe/Berlin", mesz: "Europe/Berlin",
    eet: "Europe/Helsinki", eest: "Europe/Helsinki", gmt: "Europe/London", bst: "Europe/London", wet: "Europe/Lisbon", west: "Europe/Lisbon",
    utc: "UTC", est: "America/New_York", edt: "America/New_York", cst: "America/Chicago", cdt: "America/Chicago", mst: "America/Denver", mdt: "America/Denver",
    pst: "America/Los_Angeles", pdt: "America/Los_Angeles", akst: "America/Anchorage", hst: "Pacific/Honolulu", ist: "Asia/Kolkata", jst: "Asia/Tokyo", kst: "Asia/Seoul",
    sgt: "Asia/Singapore", hkt: "Asia/Hong_Kong", aest: "Australia/Sydney", aedt: "Australia/Sydney", acst: "Australia/Adelaide", awst: "Australia/Perth", nzst: "Pacific/Auckland", nzdt: "Pacific/Auckland",
    brt: "America/Sao_Paulo", art: "America/Argentina/Buenos_Aires", sast: "Africa/Johannesburg", msk: "Europe/Moscow", gst: "Asia/Dubai",
};
export const ZONE_CITY: Record<string, string> = {
    berlin: "Europe/Berlin", munich: "Europe/Berlin", muenchen: "Europe/Berlin", frankfurt: "Europe/Berlin", hamburg: "Europe/Berlin", vienna: "Europe/Vienna", wien: "Europe/Vienna", zurich: "Europe/Zurich", zuerich: "Europe/Zurich",
    paris: "Europe/Paris", amsterdam: "Europe/Amsterdam", brussels: "Europe/Brussels", madrid: "Europe/Madrid", barcelona: "Europe/Madrid", lisbon: "Europe/Lisbon", lisboa: "Europe/Lisbon", rome: "Europe/Rome", roma: "Europe/Rome", milan: "Europe/Rome", milano: "Europe/Rome",
    london: "Europe/London", dublin: "Europe/Dublin", stockholm: "Europe/Stockholm", copenhagen: "Europe/Copenhagen", oslo: "Europe/Oslo", helsinki: "Europe/Helsinki", warsaw: "Europe/Warsaw", prague: "Europe/Prague", athens: "Europe/Athens", istanbul: "Europe/Istanbul",
    "new york": "America/New_York", nyc: "America/New_York", boston: "America/New_York", chicago: "America/Chicago", denver: "America/Denver", "los angeles": "America/Los_Angeles", "san francisco": "America/Los_Angeles", seattle: "America/Los_Angeles",
    toronto: "America/Toronto", vancouver: "America/Vancouver", "mexico city": "America/Mexico_City", "sao paulo": "America/Sao_Paulo", "buenos aires": "America/Argentina/Buenos_Aires",
    dubai: "Asia/Dubai", mumbai: "Asia/Kolkata", delhi: "Asia/Kolkata", bangalore: "Asia/Kolkata", singapore: "Asia/Singapore", tokyo: "Asia/Tokyo", seoul: "Asia/Seoul", "hong kong": "Asia/Hong_Kong", sydney: "Australia/Sydney", melbourne: "Australia/Melbourne", auckland: "Pacific/Auckland", johannesburg: "Africa/Johannesburg", cairo: "Africa/Cairo",
    // 2026-11-20: LinkedIn writes many locations as "Greater Kolkata Area" with no country, and only three Indian cities were known, so a lead
    // in Kolkata got the host's zone and "tomorrow 10PM" was read as 10 PM New York. Cities whose name is also a common word or another
    // place (Birmingham, Valencia, Santiago, Portland, San Jose, Porto as in Porto Alegre) are left out on purpose.
    kolkata: "Asia/Kolkata", calcutta: "Asia/Kolkata", chennai: "Asia/Kolkata", madras: "Asia/Kolkata", hyderabad: "Asia/Kolkata", pune: "Asia/Kolkata", bengaluru: "Asia/Kolkata",
    ahmedabad: "Asia/Kolkata", jaipur: "Asia/Kolkata", gurgaon: "Asia/Kolkata", gurugram: "Asia/Kolkata", noida: "Asia/Kolkata", kochi: "Asia/Kolkata", cochin: "Asia/Kolkata",
    chandigarh: "Asia/Kolkata", mohali: "Asia/Kolkata", lucknow: "Asia/Kolkata", indore: "Asia/Kolkata", bhubaneswar: "Asia/Kolkata", coimbatore: "Asia/Kolkata", nagpur: "Asia/Kolkata",
    surat: "Asia/Kolkata", vadodara: "Asia/Kolkata", visakhapatnam: "Asia/Kolkata", vizag: "Asia/Kolkata", thiruvananthapuram: "Asia/Kolkata", trivandrum: "Asia/Kolkata", mysuru: "Asia/Kolkata",
    mysore: "Asia/Kolkata", bhopal: "Asia/Kolkata", patna: "Asia/Kolkata", guwahati: "Asia/Kolkata", ranchi: "Asia/Kolkata", kanpur: "Asia/Kolkata", nashik: "Asia/Kolkata", thane: "Asia/Kolkata",
    ludhiana: "Asia/Kolkata", amritsar: "Asia/Kolkata", dehradun: "Asia/Kolkata", mangalore: "Asia/Kolkata", mangaluru: "Asia/Kolkata", madurai: "Asia/Kolkata", vijayawada: "Asia/Kolkata",
    raipur: "Asia/Kolkata", goa: "Asia/Kolkata", karachi: "Asia/Karachi", lahore: "Asia/Karachi", islamabad: "Asia/Karachi", dhaka: "Asia/Dhaka", colombo: "Asia/Colombo", kathmandu: "Asia/Kathmandu",
    "abu dhabi": "Asia/Dubai", sharjah: "Asia/Dubai", riyadh: "Asia/Riyadh", jeddah: "Asia/Riyadh", doha: "Asia/Qatar", "tel aviv": "Asia/Jerusalem", amman: "Asia/Amman", muscat: "Asia/Muscat",
    manama: "Asia/Bahrain", jakarta: "Asia/Jakarta", "kuala lumpur": "Asia/Kuala_Lumpur", bangkok: "Asia/Bangkok", manila: "Asia/Manila", "ho chi minh": "Asia/Ho_Chi_Minh", hanoi: "Asia/Ho_Chi_Minh",
    shanghai: "Asia/Shanghai", beijing: "Asia/Shanghai", shenzhen: "Asia/Shanghai", taipei: "Asia/Taipei", osaka: "Asia/Tokyo", brisbane: "Australia/Brisbane", perth: "Australia/Perth",
    adelaide: "Australia/Adelaide", canberra: "Australia/Sydney", lagos: "Africa/Lagos", nairobi: "Africa/Nairobi", "cape town": "Africa/Johannesburg", accra: "Africa/Accra", casablanca: "Africa/Casablanca",
    manchester: "Europe/London", edinburgh: "Europe/London", glasgow: "Europe/London", bristol: "Europe/London", leeds: "Europe/London", cologne: "Europe/Berlin", koeln: "Europe/Berlin",
    stuttgart: "Europe/Berlin", duesseldorf: "Europe/Berlin", lyon: "Europe/Paris", marseille: "Europe/Paris", rotterdam: "Europe/Amsterdam", utrecht: "Europe/Amsterdam", "the hague": "Europe/Amsterdam",
    antwerp: "Europe/Brussels", geneva: "Europe/Zurich", geneve: "Europe/Zurich", budapest: "Europe/Budapest", bucharest: "Europe/Bucharest", kyiv: "Europe/Kiev", kiev: "Europe/Kiev", riga: "Europe/Riga",
    tallinn: "Europe/Tallinn", vilnius: "Europe/Vilnius", zagreb: "Europe/Zagreb", belgrade: "Europe/Belgrade", krakow: "Europe/Warsaw",
    miami: "America/New_York", atlanta: "America/New_York", philadelphia: "America/New_York", detroit: "America/New_York", pittsburgh: "America/New_York", orlando: "America/New_York", tampa: "America/New_York",
    dallas: "America/Chicago", houston: "America/Chicago", austin: "America/Chicago", minneapolis: "America/Chicago", nashville: "America/Chicago", phoenix: "America/Phoenix", "san diego": "America/Los_Angeles",
    "las vegas": "America/Los_Angeles", "salt lake city": "America/Denver", montreal: "America/Toronto", ottawa: "America/Toronto", calgary: "America/Edmonton", bogota: "America/Bogota", lima: "America/Lima",
    "rio de janeiro": "America/Sao_Paulo",
};

// ---------------------------------------------------------------------------------------------------------------------------------
// a small consuming scanner
// ---------------------------------------------------------------------------------------------------------------------------------

class Scan {
    constructor(public s: string, public matched: string[] = []) {}
    /** first match; the matched span is blanked out so later stages cannot read it again */
    take(re: RegExp, label?: string): RegExpExecArray | null {
        const m = re.exec(this.s);
        if (!m) return null;
        this.s = this.s.slice(0, m.index) + " ".repeat(m[0].length) + this.s.slice(m.index + m[0].length);
        this.matched.push(label ?? m[0].trim());
        return m;
    }
    takeAll(re: RegExp, label?: string): RegExpExecArray[] {
        const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
        const out: RegExpExecArray[] = [];
        let m: RegExpExecArray | null;
        const spans: [number, number][] = [];
        while ((m = g.exec(this.s))) {
            out.push(m);
            spans.push([m.index, m[0].length]);
            if (m[0].length === 0) g.lastIndex++;
        }
        for (const [i, n] of spans) this.s = this.s.slice(0, i) + " ".repeat(n) + this.s.slice(i + n);
        for (const m2 of out) this.matched.push(label ?? m2[0].trim());
        return out;
    }
    test(re: RegExp): boolean {
        return re.test(this.s);
    }
}

const B = (inner: string) => `(?<![a-z0-9])(?:${inner})(?![a-z0-9])`;

// ---------------------------------------------------------------------------------------------------------------------------------
// clock times
// ---------------------------------------------------------------------------------------------------------------------------------

type Clock = { minutes: number; /** an am/pm or 24 hour marker settled the hour */ settled: boolean; /** 1..12 hour that is ambiguous */ ambiguousHour: number | null };

const MERIDIEM_RE = "(a\\.?m\\.?|p\\.?m\\.?)";

function applyMeridiem(h: number, mer: string | null | undefined): number | null {
    if (!mer) return null;
    const m = mer.replace(/\./g, "");
    if (h < 1 || h > 12) return null;
    if (m === "am") return h === 12 ? 0 : h;
    return h === 12 ? 12 : h + 12;
}

/** an hour without a marker: business hours make 1 to 5 afternoon and 8 to 11 morning; 6 and 7 are ambiguous */
function guessHour(h: number): { hour: number; ambiguous: boolean } {
    if (h === 0) return { hour: 0, ambiguous: false };
    if (h >= 13) return { hour: h, ambiguous: false };
    if (h === 12) return { hour: 12, ambiguous: false };
    if (h >= 8) return { hour: h, ambiguous: false };
    if (h >= 1 && h <= 5) return { hour: h + 12, ambiguous: false };
    return { hour: h + 12, ambiguous: true };
}

/** 'hh', 'hh:mm', 'hh.mm', 'hhhmm' with optional meridiem, to a Clock. `partHint` is the part of the day named in the text. */
function clockOf(hour: number, minute: number, mer: string | null | undefined, partHint: "am" | "pm" | null, hour24: boolean): Clock | null {
    if (minute < 0 || minute > 59 || hour < 0 || hour > 24) return null;
    if (hour24 || hour === 0 || hour >= 13) return { minutes: hour * 60 + minute, settled: true, ambiguousHour: null };
    const byMer = applyMeridiem(hour, mer);
    if (byMer !== null) return { minutes: byMer * 60 + minute, settled: true, ambiguousHour: null };
    if (partHint) {
        const h = partHint === "am" ? (hour === 12 ? 0 : hour) : hour === 12 ? 12 : hour + 12;
        // "12 in the afternoon" is noon; "12 at night" is handled as midnight by the caller
        return { minutes: (partHint === "am" && hour === 12 ? 0 : h) * 60 + minute, settled: true, ambiguousHour: null };
    }
    const g = guessHour(hour);
    return { minutes: g.hour * 60 + minute, settled: !g.ambiguous, ambiguousHour: g.ambiguous ? hour : null };
}

const CLOCK_NUM_ALT = alt(Object.keys(NUM_WORDS).filter((k) => !k.endsWith("_") && !["a", "an", "um", "uma"].includes(k)));
const CLOCK_NUM = `(\\d{1,2}|(?:${CLOCK_NUM_ALT})(?![a-z]))`;
const toHour = (s: string): number | null => {
    const n = numOf(s);
    return n !== null && n >= 0 && n <= 24 ? n : null;
};

// ---------------------------------------------------------------------------------------------------------------------------------
// the resolver
// ---------------------------------------------------------------------------------------------------------------------------------

type Draft = {
    zone: string | null;
    zoneOffset: boolean;
    dates: string[];
    weekdayDates: string[];
    weekdaySet: number[] | null;
    rangeStart: string | null;
    rangeEnd: string | null;
    timeFrom: number | null;
    timeTo: number | null;
    exact: boolean;
    ambiguity: { reason: AmbiguityReason; options: string[]; hour?: number } | null;
    sawPast: boolean;
    recognised: number;
};

function newDraft(): Draft {
    return { zone: null, zoneOffset: false, dates: [], weekdayDates: [], weekdaySet: null, rangeStart: null, rangeEnd: null, timeFrom: null, timeTo: null, exact: false, ambiguity: null, sawPast: false, recognised: 0 };
}

const mondayOf = (date: string) => addDaysToDate(date, 1 - isoWeekdayOfDate(date));
const lastOfMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const pad = (n: number, w = 2) => String(n).padStart(w, "0");

function dateOf(year: number, month: number, day: number): string | null {
    if (month < 1 || month > 12 || day < 1 || day > lastOfMonth(year, month)) return null;
    return `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
}

/** the next date (today or later) with this month and day; with an explicit year exactly that. */
function nextMonthDay(month: number, day: number, today: string, year?: number | null): string | null {
    const [ty] = today.split("-").map(Number) as [number];
    if (year) return dateOf(year, month, day);
    const thisYear = dateOf(ty, month, day);
    if (thisYear && compareDates(thisYear, today) >= 0) return thisYear;
    return dateOf(ty + 1, month, day) ?? thisYear;
}

function tryPack(lang: DateLanguage, folded: string, ctx: ResolveContext, today: string): { draft: Draft; scan: Scan } {
    const pack = PACKS[lang];
    const sc = new Scan(` ${folded.replace(/(?<![a-z])ca\./g, "ca")} `);
    const d = newDraft();
    const todayIso = isoWeekdayOfDate(today);

    // ---- A. explicit zone
    const ianaRe = /(?<![a-z0-9])((?:europe|america|asia|africa|australia|pacific|atlantic|indian)\/[a-z0-9_+-]+(?:\/[a-z0-9_+-]+)?)/i;
    const rawIana = ianaRe.exec(sc.s);
    if (rawIana) {
        const proper = rawIana[1]!.split("/").map((p) => p.split("_").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join("_")).join("/");
        if (isValidIanaTimeZone(proper)) {
            d.zone = proper;
            sc.take(ianaRe);
            d.recognised++;
        }
    }
    if (!d.zone) {
        const offs = sc.take(/(?<![a-z0-9])(?:utc|gmt)\s?([+-])\s?(\d{1,2})(?::?(\d{2}))?(?![a-z0-9])/);
        if (offs) d.zoneOffset = true;
    }
    if (!d.zone && !d.zoneOffset) {
        const abbr = sc.take(new RegExp(B(alt(Object.keys(ZONE_ABBR)))), "zone");
        if (abbr) {
            d.zone = ZONE_ABBR[abbr[0].trim()]!;
            d.recognised++;
        } else {
            const city = sc.take(new RegExp(`${B(alt(Object.keys(ZONE_CITY)))}\\s+(?:time|zeit|heure|hora|tijd|ora|fuso)`), "zone");
            if (city) {
                const name = alt(Object.keys(ZONE_CITY));
                const k = new RegExp(name).exec(city[0])?.[0];
                if (k) {
                    d.zone = ZONE_CITY[k]!;
                    d.recognised++;
                }
            }
        }
    }

    // ---- B. numeric dates
    for (const m of sc.takeAll(/(?<![0-9:.])(\d{4})-(\d{2})-(\d{2})(?![0-9])/, "date")) {
        const iso = dateOf(Number(m[1]), Number(m[2]), Number(m[3]));
        if (iso) {
            d.dates.push(iso);
            d.recognised++;
        }
    }
    for (const m of sc.takeAll(/(?<![0-9:.\/])(\d{1,2})\.(\d{1,2})\.(\d{2,4})?(?![0-9:])/, "date")) {
        const day = Number(m[1]);
        const mon = Number(m[2]);
        const yr = m[3] ? (m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])) : null;
        const iso = mon >= 1 && mon <= 12 ? nextMonthDay(mon, day, today, yr) : null;
        if (iso) {
            d.dates.push(iso);
            d.recognised++;
        }
    }
    for (const m of sc.takeAll(/(?<![0-9:.\/])(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?![0-9:\/])/, "date")) {
        const a = Number(m[1]);
        const b = Number(m[2]);
        const yr = m[3] ? (m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])) : null;
        const dayFirst = lang !== "en";
        let day = dayFirst ? a : b;
        let mon = dayFirst ? b : a;
        if (a > 12 && b <= 12) {
            day = a;
            mon = b;
        } else if (b > 12 && a <= 12) {
            day = b;
            mon = a;
        } else if (a <= 12 && b <= 12 && a !== b && !dayFirst) {
            // 3/4 in English: 3 April or March 4th
            const o1 = nextMonthDay(a, b, today, yr);
            const o2 = nextMonthDay(b, a, today, yr);
            if (o1 && o2 && !d.ambiguity) d.ambiguity = { reason: "numeric_date_order", options: [o1, o2] };
            d.recognised++;
            continue;
        }
        const iso = nextMonthDay(mon, day, today, yr);
        if (iso) {
            d.dates.push(iso);
            d.recognised++;
        }
    }

    // ---- C. month name dates: "5 november", "november 5th", "5th of november", "am 5. november", "le 5 novembre", "el 5 de noviembre", ranges
    const monthIdx: Record<string, number> = {};
    pack.months.forEach((names, i) => names.forEach((n) => (monthIdx[n] = i + 1)));
    // other languages' month names are understood too, a lead may mix
    for (const l of DATE_LANGUAGES) PACKS[l].months.forEach((names, i) => names.forEach((n) => (monthIdx[n] ??= i + 1)));
    const MONTH = alt(Object.keys(monthIdx));
    const ORD = "(?:st|nd|rd|th|er|ere|eme|o|a|\\.|º|°)?";
    const OF = "(?:\\s+(?:of|de|del|di|d'|van))?";
    const monthKey = (s: string) => monthIdx[s.trim()] ?? 0;
    // range "5-7 november" / "5. bis 7. november" / "from the 5th to the 7th of november"
    const rangeDm = sc.take(new RegExp(`(?<![0-9])(\\d{1,2})${ORD}\\s*(?:-|to|bis|au|al|a|tot|ate|until|through|thru)\\s*(?:the |den |le |el |il |de |het )?(\\d{1,2})${ORD}${OF}\\s+(${MONTH})(?![a-z])`), "date range");
    if (rangeDm) {
        const mon = monthKey(rangeDm[3]!);
        const a = nextMonthDay(mon, Number(rangeDm[1]), today);
        const b = nextMonthDay(mon, Number(rangeDm[2]), today);
        if (a && b) {
            d.rangeStart = compareDates(a, b) <= 0 ? a : b;
            d.rangeEnd = compareDates(a, b) <= 0 ? b : a;
            d.recognised++;
        }
    }
    const reDayMonth = new RegExp(`(?<![0-9])(\\d{1,2})${ORD}${OF}\\s*(${MONTH})(?![a-z])(?:\\s+(\\d{4}))?`);
    const reMonthDay = new RegExp(`(?<![a-z0-9])(${MONTH})\\s+(\\d{1,2})${ORD}(?![0-9:])(?:\\s*,?\\s+(\\d{4}))?`);
    for (const m of sc.takeAll(reDayMonth, "date")) {
        const iso = nextMonthDay(monthKey(m[2]!), Number(m[1]), today, m[3] ? Number(m[3]) : null);
        if (iso) {
            d.dates.push(iso);
            d.recognised++;
        }
    }
    for (const m of sc.takeAll(reMonthDay, "date")) {
        const iso = nextMonthDay(monthKey(m[1]!), Number(m[2]), today, m[3] ? Number(m[3]) : null);
        if (iso) {
            d.dates.push(iso);
            d.recognised++;
        }
    }

    // ---- D. parts of the day that contain a day word are read first ("heute abend", "morgen frueh", "por la manana", "ce soir")
    let part: [number, number] | null = null;
    const setPart = (from: number, to: number) => {
        if (part === null) part = [from, to];
    };
    const takePart = (words: string[], from: number, to: number) => {
        if (words.length === 0) return false;
        if (sc.take(new RegExp(B(alt(words))), "part of day")) {
            setPart(from, to);
            d.recognised++;
            return true;
        }
        return false;
    };
    // tonight forms contain a day word: read as "today" + evening
    let dayWordToday = false;
    if (sc.take(new RegExp(B(alt([...pack.tonight, ...PACKS.en.tonight, ...PACKS.de.tonight, ...PACKS.fr.tonight, ...PACKS.es.tonight, ...PACKS.nl.tonight, ...PACKS.pt.tonight, ...PACKS.it.tonight]))), "tonight")) {
        d.dates.push(today);
        setPart(1020, 1200);
        dayWordToday = true;
        d.recognised++;
    }
    // "heute morgen" = this morning (german): before the tomorrow words
    if (sc.take(/(?<![a-z])heute\s+morgen(?![a-z])/, "this morning")) {
        d.dates.push(today);
        setPart(480, 720);
        dayWordToday = true;
        d.recognised++;
    }
    // "this morning / afternoon / evening" and the one-word nl/it forms: today plus a part of the day
    const thisPart = sc.take(/(?<![a-z])(?:this|cet|cette|esta|este|questo|questa|deze|dit)\s+(morning|matin|manana|mattina|ochtend|afternoon|apres-midi|apres midi|tarde|pomeriggio|middag|evening|soir|noche|sera|avond)(?![a-z])|(?<![a-z])(vanochtend|vanmiddag|stamattina|stamane)(?![a-z])/, "today part");
    if (thisPart) {
        const w = thisPart[1] ?? thisPart[2]!;
        d.dates.push(today);
        dayWordToday = true;
        if (/morning|matin|manana|mattina|ochtend|vanochtend|stamattina|stamane/.test(w)) setPart(480, 720);
        else if (/afternoon|apres|tarde|pomeriggio|middag|vanmiddag/.test(w)) setPart(780, 1020);
        else setPart(1020, 1200);
        d.recognised++;
    }
    // spanish "mañana por la mañana", "mañana en la tarde": the morning words with "manana" are parts of day, handled by their packs below
    // parts of the day (longest phrases first inside each list)
    const partLists: [string[], number, number][] = [
        [[...pack.morning, ...PACKS.en.morning, ...PACKS.de.morning, ...PACKS.fr.morning, ...PACKS.es.morning, ...PACKS.nl.morning, ...PACKS.pt.morning, ...PACKS.it.morning].filter((w) => !/^(morning|mornings|manha|matin|mattina|ochtend)$/.test(w) || true), 480, 720],
        [[...pack.forenoon, ...PACKS.de.forenoon], 480, 720],
        [[...pack.afternoon, ...PACKS.en.afternoon, ...PACKS.de.afternoon, ...PACKS.fr.afternoon, ...PACKS.es.afternoon, ...PACKS.nl.afternoon, ...PACKS.pt.afternoon, ...PACKS.it.afternoon], 780, 1020],
        [[...pack.evening, ...PACKS.en.evening, ...PACKS.de.evening, ...PACKS.fr.evening, ...PACKS.es.evening, ...PACKS.nl.evening, ...PACKS.pt.evening, ...PACKS.it.evening], 1020, 1200],
    ];
    // tomorrow-words first so "morgenochtend" (nl) and "demain matin" keep both parts; "manana" alone is tomorrow, "por la manana" a part
    const consumeDay = () => {
        const tomorrowWords = [...pack.tomorrow, ...PACKS.en.tomorrow, ...PACKS.de.tomorrow, ...PACKS.fr.tomorrow, ...PACKS.es.tomorrow, ...PACKS.nl.tomorrow, ...PACKS.pt.tomorrow, ...PACKS.it.tomorrow];
        const afterWords = [...pack.dayAfter, ...PACKS.en.dayAfter, ...PACKS.de.dayAfter, ...PACKS.fr.dayAfter, ...PACKS.es.dayAfter, ...PACKS.nl.dayAfter, ...PACKS.pt.dayAfter, ...PACKS.it.dayAfter];
        const yesterdayWords = [...pack.yesterday, ...PACKS.en.yesterday, ...PACKS.de.yesterday, ...PACKS.fr.yesterday, ...PACKS.es.yesterday, ...PACKS.nl.yesterday, ...PACKS.pt.yesterday, ...PACKS.it.yesterday];
        const todayWords = [...pack.today, ...PACKS.en.today, ...PACKS.de.today, ...PACKS.fr.today, ...PACKS.es.today, ...PACKS.nl.today, ...PACKS.pt.today, ...PACKS.it.today];
        return { tomorrowWords, afterWords, yesterdayWords, todayWords };
    };
    const dw = consumeDay();
    // nl "morgenochtend/morgenmiddag/morgenavond" and de "morgenfrueh": tomorrow + part
    const glued = sc.take(/(?<![a-z])morgen(ochtend|middag|avond|vroeg|frueh|vormittag|nachmittag|abend)(?![a-z])/, "tomorrow part");
    if (glued) {
        d.dates.push(addDaysToDate(today, 1));
        const g = glued[1]!;
        if (g === "middag" || g === "nachmittag") setPart(780, 1020);
        else if (g === "avond" || g === "abend") setPart(1020, 1200);
        else setPart(480, 720);
        d.recognised++;
    }
    // day-after-tomorrow and yesterday before tomorrow (they contain it)
    if (sc.take(new RegExp(B(alt(dw.afterWords))), "day after tomorrow")) {
        d.dates.push(addDaysToDate(today, 2));
        d.recognised++;
    }
    if (sc.take(new RegExp(B(alt(dw.yesterdayWords))), "yesterday")) {
        d.dates.push(addDaysToDate(today, -1));
        d.sawPast = true;
        d.recognised++;
    }
    // parts of the day before "tomorrow" so spanish "por la manana" is not read as tomorrow
    for (const [words, from, to] of partLists) takePart(words, from, to);
    const noonWords = [...pack.noonPart, ...PACKS.en.noonPart, ...PACKS.de.noonPart, ...PACKS.fr.noonPart, ...PACKS.es.noonPart, ...PACKS.nl.noonPart, ...PACKS.pt.noonPart, ...PACKS.it.noonPart];
    const hadExactNoon = /(?<![a-z])(?:noon|midday|mid-day)(?![a-z])/.test(sc.s);
    if (!hadExactNoon) takePart(noonWords.filter((w) => !["midi", "a midi", "mediodia", "medio dia", "meio-dia", "meio dia", "mezzogiorno"].includes(w)), 720, 840);
    if (sc.take(new RegExp(B(alt(dw.tomorrowWords))), "tomorrow")) {
        d.dates.push(addDaysToDate(today, 1));
        d.recognised++;
    }
    if (!dayWordToday && sc.take(new RegExp(B(alt(dw.todayWords))), "today")) {
        d.dates.push(today);
        d.recognised++;
    }

    // ---- E. "in N units"
    const inRe = new RegExp(`(?<!\\d\\s)${B(alt(IN_WORDS))}\\s+${COUNT}\\s+(${alt([...UNIT_DAY, ...UNIT_WEEK, ...UNIT_MONTH, ...UNIT_HOUR])})(?![a-z])`);
    const inM = sc.take(inRe, "in n units");
    let relativeStart: string | null = null;
    if (inM) {
        const n = numOf(inM[1]!) ?? 0;
        const unit = inM[2]!;
        if (UNIT_DAY.includes(unit)) relativeStart = addDaysToDate(today, n);
        else if (UNIT_WEEK.includes(unit)) relativeStart = addDaysToDate(today, 7 * n);
        else if (UNIT_MONTH.includes(unit)) {
            const [y, mo, da] = today.split("-").map(Number) as [number, number, number];
            const idx = mo - 1 + n;
            const yy = y + Math.floor(idx / 12);
            const mm = (idx % 12) + 1;
            relativeStart = dateOf(yy, mm, Math.min(da, lastOfMonth(yy, mm)));
        } else if (UNIT_HOUR.includes(unit)) {
            const at = ctx.now + n * 3_600_000;
            relativeStart = localDateOf(at, ctx.tz);
            const lp = localParts(at, ctx.tz);
            d.timeFrom = lp.hour * 60 + lp.minute;
            d.timeTo = Math.min(d.timeFrom + 60, 1440);
            d.exact = false;
        }
        if (relativeStart) {
            d.dates.push(relativeStart);
            d.recognised++;
        }
    }

    // ---- F. week and month phrases
    let weekBase: string | null = null;
    const nextAlt = alt([...NEXT_WORDS, ...COMING_WORDS]);
    const thisAlt = alt(THIS_WORDS);
    const WEEKW = alt(UNIT_WEEK);
    const MONTHW = alt(UNIT_MONTH);
    const weekPhrase = (which: "next" | "this") => {
        const mods = which === "next" ? nextAlt : thisAlt;
        return new RegExp(
            `(?:(early|beginning of|start of|mid|middle of|late|end of|anfang|ende|mitte|debut|fin|milieu|principios de|finales de|mediados de|inizio|fine)\\s+)?(?:(?:the|la|le|el|die|der|das|de|het|een|la)\\s+)?(?:${B(mods)}\\s+(?:${WEEKW})(?![a-z])|(?:${WEEKW})(?![a-z])\\s+${B(mods)}|(?:${WEEKW})(?![a-z])\\s+(?:que viene|que vem|prossima|prochaine|proxima)|${B(mods)}\\s+(?:${WEEKW})(?![a-z]))`,
        );
    };
    const handleWeek = (m: RegExpExecArray, which: "next" | "this") => {
        const base = which === "next" ? addDaysToDate(mondayOf(today), 7) : mondayOf(today);
        const qual = m[1] ?? "";
        if (!qual) weekBase = base;
        let s = base;
        let e = addDaysToDate(base, 6);
        if (/early|beginning|start|anfang|debut|principios|inizio/.test(qual)) {
            e = addDaysToDate(base, 1);
        } else if (/mid|middle|mitte|milieu|mediados/.test(qual)) {
            s = addDaysToDate(base, 2);
            e = addDaysToDate(base, 2);
        } else if (/late|end|ende|fin|finales|fine/.test(qual)) {
            s = addDaysToDate(base, 3);
            e = addDaysToDate(base, 4);
        } else if (which === "this") {
            if (isoWeekdayOfDate(today) >= 6) {
                d.ambiguity ??= { reason: "weekend_this_week", options: [addDaysToDate(mondayOf(today), 7)] };
            }
            s = compareDates(today, base) > 0 ? today : base;
        }
        d.rangeStart = s;
        d.rangeEnd = e;
        d.recognised++;
    };
    const nextWeek = sc.take(weekPhrase("next"), "next week");
    if (nextWeek) handleWeek(nextWeek, "next");
    else {
        const thisWeek = sc.take(weekPhrase("this"), "this week");
        if (thisWeek) handleWeek(thisWeek, "this");
    }
    if (!d.rangeStart) {
        const endWeek = sc.take(new RegExp(B(alt(["end of the week", "end of this week", "ende der woche", "ende dieser woche", "fin de semaine", "fin de la semaine", "finales de semana", "a finales de semana", "einde van de week", "fim da semana", "no fim da semana"]))), "end of week");
        if (endWeek) {
            const base = mondayOf(today);
            const thu = addDaysToDate(base, 3);
            d.rangeStart = compareDates(today, thu) > 0 ? today : thu;
            d.rangeEnd = addDaysToDate(base, 4);
            if (compareDates(d.rangeStart, d.rangeEnd) > 0) d.rangeEnd = d.rangeStart;
            d.recognised++;
        }
    }
    const monthPhrase = sc.take(new RegExp(`(?:(?:the|le|el|il|de|het)\\s+)?(?:${B(nextAlt)}\\s+(?:${MONTHW})(?![a-z])|(?:${MONTHW})(?![a-z])\\s+(?:${B(nextAlt)}|que viene|que vem|prossimo|prochain|proximo))`), "next month");
    if (monthPhrase) {
        const [y, mo] = today.split("-").map(Number) as [number, number];
        const ny = mo === 12 ? y + 1 : y;
        const nm = mo === 12 ? 1 : mo + 1;
        d.rangeStart = dateOf(ny, nm, 1);
        d.rangeEnd = dateOf(ny, nm, lastOfMonth(ny, nm));
        d.recognised++;
    }
    const weekend = sc.take(new RegExp(B(alt(["the weekend", "weekend", "wochenende", "le week-end", "week-end", "fin de semana", "el fin de semana", "weekeinde", "fim de semana", "il fine settimana", "fine settimana"]))), "weekend");
    if (weekend) {
        const dow = isoWeekdayOfDate(today);
        const sat = addDaysToDate(today, dow <= 6 ? 6 - dow : 6);
        if (dow >= 6) d.ambiguity ??= { reason: "weekend_this_week", options: [addDaysToDate(today, 13 - dow + 1)] };
        d.rangeStart = sat;
        d.rangeEnd = addDaysToDate(sat, 1);
        d.recognised++;
    }
    // "end of the week" without week word handled above; "any day", "weekdays"
    if (sc.take(new RegExp(B(alt(["weekdays", "any weekday", "jeden werktag", "werktags", "en semaine", "dias de semana", "entre semana", "doordeweeks", "dias uteis", "nei giorni feriali"]))), "weekdays")) {
        d.weekdaySet = [1, 2, 3, 4, 5];
        d.recognised++;
    }

    // ---- G. weekday words (with modifiers, lists, ranges)
    const wdNames: [string, number][] = [];
    for (const l of [lang, ...DATE_LANGUAGES.filter((x) => x !== lang)]) {
        PACKS[l].weekdays.forEach((names, i) => names.forEach((n) => wdNames.push([n, i + 1])));
    }
    const wdIdx = new Map<string, number>();
    for (const [n, i] of wdNames) if (!wdIdx.has(n)) wdIdx.set(n, i);
    const WD = alt([...wdIdx.keys()]);
    const MODS = alt([...NEXT_WORDS, ...COMING_WORDS, ...THIS_WORDS]);
    const wdWord = `(?:${WD})(?:s)?`;
    const modOf = (s: string | undefined): "next" | "coming" | "this" | null => {
        if (!s) return null;
        const t = s.trim();
        if (NEXT_WORDS.includes(t)) return "next";
        if (COMING_WORDS.includes(t)) return "coming";
        if (THIS_WORDS.includes(t)) return "this";
        return null;
    };
    const wdIsoOf = (s: string) => wdIdx.get(s.replace(/s$/, "")) ?? wdIdx.get(s) ?? 0;
    const resolveWeekday = (iso: number, mod: "next" | "coming" | "this" | null): string | null => {
        if (weekBase) return addDaysToDate(weekBase, iso - 1);
        const ahead = (iso - todayIso + 7) % 7; // 0 when it is today
        if (mod === "next") {
            const nextWeekDate = addDaysToDate(mondayOf(today), 7 + iso - 1);
            if (iso > todayIso) {
                // "next Tuesday" on a Monday: tomorrow or a week from tomorrow
                d.ambiguity ??= { reason: "next_weekday_this_week", options: [addDaysToDate(today, ahead), nextWeekDate] };
                return nextWeekDate;
            }
            return nextWeekDate;
        }
        if (mod === "this") {
            if (iso >= todayIso) return addDaysToDate(today, ahead);
            const nextWeekDate = addDaysToDate(mondayOf(today), 7 + iso - 1);
            d.ambiguity ??= { reason: "this_weekday_passed", options: [nextWeekDate] };
            return nextWeekDate;
        }
        if (ahead === 0) {
            if (mod === "coming") return addDaysToDate(today, 7);
            d.ambiguity ??= { reason: "weekday_is_today", options: [today, addDaysToDate(today, 7)] };
            return today;
        }
        return addDaysToDate(today, ahead);
    };
    // a range "Tuesday to Thursday" / "von Dienstag bis Donnerstag" / "between monday and wednesday"
    const rangeWd = sc.take(new RegExp(`(?:${B("between|from|zwischen|von|entre|de|tra|da|tussen|van")}\\s+)?(?:${B(MODS)}\\s+)?(${wdWord})(?:\\s+(?:to|until|through|thru|bis|a|au|al|ate|tot)\\s+|\\s*-\\s*)(?:${B(MODS)}\\s+)?(${wdWord})(?![a-z])|(?:${B("between|zwischen|entre|tra|tussen")}\\s+)(?:${B(MODS)}\\s+)?(${wdWord})\\s+(?:and|und|et|y|e|en)\\s+(?:${B(MODS)}\\s+)?(${wdWord})(?![a-z])`), "weekday range");
    if (rangeWd) {
        const a = wdIsoOf((rangeWd[1] ?? rangeWd[3])!);
        const b = wdIsoOf((rangeWd[2] ?? rangeWd[4])!);
        const da = resolveWeekday(a, null);
        const dbb = da ? addDaysToDate(da, (b - a + 7) % 7) : null;
        if (da && dbb) {
            d.rangeStart = da;
            d.rangeEnd = dbb;
            const set: number[] = [];
            for (let i = a, guard = 0; guard < 8; guard++, i = (i % 7) + 1) {
                set.push(i);
                if (i === b) break;
            }
            d.weekdaySet = set;
            d.recognised++;
        }
    }
    // lists and single weekdays; modifiers sit in front (en, de, nl) or behind (fr, es, pt, it)
    const wdRe = new RegExp(`(?:(${B(MODS)})\\s+)?(${wdWord})(?:\\s+(${B("prochain|prochaine|proximo|proxima|prossimo|prossima|que viene|que vem|next|volgende|aanstaande|komende")}))?(?![a-z])`);
    const wdMatches = sc.takeAll(wdRe, "weekday");
    const wdDates: string[] = [];
    const wdIsos: number[] = [];
    for (const m of wdMatches) {
        const iso = wdIsoOf(m[2]!);
        if (!iso) continue;
        const mod = modOf(m[1]) ?? modOf(m[3]);
        const date = resolveWeekday(iso, mod);
        if (date) {
            wdDates.push(date);
            wdIsos.push(iso);
            d.recognised++;
        }
    }
    if (wdDates.length > 0) {
        d.weekdayDates = wdDates;
        if (new Set(wdIsos).size > 1 && !d.weekdaySet) d.weekdaySet = [...new Set(wdIsos)].sort((a, b) => a - b);
    }

    if (weekBase && d.weekdayDates.length > 0) {
        d.rangeStart = null;
        d.rangeEnd = null;
    }

    // ---- H. clock times
    const partHint = ((): "am" | "pm" | null => {
        const p = part as [number, number] | null;
        if (!p) return null;
        return p[0] >= 720 ? "pm" : "am";
    })();
    const takeWordClock = (): Clock | null => {
        // "noon"/"midday"/"midi"/"mediodia"/"meio dia"/"mezzogiorno" as an exact time
        if (sc.take(new RegExp(B(alt(["noon", "midday", "mid-day", "midi", "a midi", "mediodia", "medio dia", "meio-dia", "meio dia", "mezzogiorno", "um mittag", "zu mittag"]))), "noon")) {
            d.recognised++;
            return { minutes: 720, settled: true, ambiguousHour: null };
        }
        // halves, quarters: "half past 3", "quarter to 4", "halb vier", "viertel nach drei", "kwart voor 4", "3 e meia", "3 y media", "3 heures et demie"
        let m: RegExpExecArray | null;
        if ((m = sc.take(new RegExp(`${B("half past|half after")}\\s+${CLOCK_NUM}(?:\\s*${MERIDIEM_RE})?`), "time"))) {
            const h = toHour(m[1]!);
            return h === null ? null : clockOf(h, 30, m[2] ?? null, partHint, false);
        }
        if ((m = sc.take(new RegExp(`${B("quarter past|quarter after|viertel nach|kwart over|et quart|y cuarto|e un quarto|e um quarto")}\\s*${CLOCK_NUM}?(?:\\s*${MERIDIEM_RE})?`), "time"))) {
            const h = m[1] ? toHour(m[1]) : null;
            return h === null ? null : clockOf(h, 15, m[2] ?? null, partHint, false);
        }
        if ((m = sc.take(new RegExp(`${B("quarter to|quarter of|viertel vor|kwart voor")}\\s+${CLOCK_NUM}(?:\\s*${MERIDIEM_RE})?`), "time"))) {
            const h = toHour(m[1]!);
            if (h === null) return null;
            const c = clockOf(h === 1 ? 12 : h - 1, 45, m[2] ?? null, partHint, false);
            return c;
        }
        if ((m = sc.take(new RegExp(`${B("dreiviertel")}\\s+${CLOCK_NUM}`), "time"))) {
            const h = toHour(m[1]!);
            return h === null ? null : clockOf(h - 1 < 1 ? 12 : h - 1, 45, null, partHint, false);
        }
        if ((m = sc.take(new RegExp(`${B("halb|half|demi|medio")}\\s+${CLOCK_NUM}(?!\\s*(?:${alt([...UNIT_DAY, ...UNIT_WEEK, ...UNIT_MONTH])}))`), "time"))) {
            // "halb vier" = 3:30, "half four" (british) = 3:30, nl "half vier" = 3:30
            const h = toHour(m[1]!);
            if (h === null) return null;
            return clockOf(h === 1 ? 12 : h - 1, 30, null, partHint, false);
        }
        if ((m = sc.take(new RegExp(`${B("viertel")}\\s+${CLOCK_NUM}`), "time"))) {
            const h = toHour(m[1]!);
            return h === null ? null : clockOf(h === 1 ? 12 : h - 1, 15, null, partHint, false);
        }
        if ((m = sc.take(new RegExp(`${CLOCK_NUM}\\s*(?:heures?|h|horas?|uhr|uur|ore|o'clock|oclock)?\\s*(?:et demie?|y media|e meia|e mezza|e mezzo|und eine halbe)(?![a-z])`), "time"))) {
            const h = toHour(m[1]!);
            return h === null ? null : clockOf(h, 30, null, partHint, false);
        }
        if ((m = sc.take(new RegExp(`${CLOCK_NUM}\\s*(?:heures?|h|horas?|uhr|ore)?\\s*(?:moins le quart|menos cuarto|meno un quarto|menos um quarto)`), "time"))) {
            const h = toHour(m[1]!);
            return h === null ? null : clockOf(h === 1 ? 12 : h - 1, 45, null, partHint, false);
        }
        return null;
    };
    const takeNumericClock = (): Clock | null => {
        let m: RegExpExecArray | null;
        // hh:mm, hh.mm (24h or with am/pm), 15h30
        if ((m = sc.take(/(?<![0-9:.\/])(\d{1,2})[:.h](\d{2})\s*(a\.?m\.?|p\.?m\.?)?(?:\s*(?:uhr|h|heures|uur|horas|ore))?(?![0-9])/, "time"))) {
            const h = Number(m[1]);
            const mi = Number(m[2]);
            const marked24 = /uhr|h\b|heures|uur|horas|ore/.test(m[0]) && !m[3] && h > 12;
            // a leading zero ("09:00", "02:30") is a 24 hour time
            const leadingZero = m[1]!.length === 2 && m[1]!.startsWith("0") && !m[3];
            return clockOf(h, mi, m[3] ?? null, partHint, marked24 || leadingZero || (m[0].includes("h") && h >= 13));
        }
        // 3pm, 3 pm, 3 p.m.
        if ((m = sc.take(new RegExp(`(?<![0-9:.])${CLOCK_NUM}\\s*${MERIDIEM_RE}(?![a-z])`), "time"))) {
            const h = toHour(m[1]!);
            return h === null ? null : clockOf(h, 0, m[2]!, partHint, false);
        }
        // 15 Uhr 30, 3 heures 30, 15 uur, 15h, 3 o'clock, 3 horas, 3 ore
        if ((m = sc.take(new RegExp(`(?<![0-9:.])${CLOCK_NUM}\\s*(?:heures?|h|horas?|uhr|uur|ore|o'clock|oclock)(?:\\s*(\\d{2}))?(?![a-z0-9])`), "time"))) {
            const h = toHour(m[1]!);
            if (h === null) return null;
            return clockOf(h, m[2] ? Number(m[2]) : 0, null, partHint, h >= 13 || /h|uhr|uur|heures/.test(m[0]) && h >= 13);
        }
        // "at 3", "um 15", "a las 3", "alle 15", "às 15", "om 3", "vers 15"
        if ((m = sc.take(new RegExp(`${B("at|around|about|by|um|gegen|ca|ca\\.|circa|a las|a la|alle|all'|le|la|as|as|om|vers|a|à|ab|from|from around")}\\s+${CLOCK_NUM}(?![0-9:.]|\\s*(?:${MONTH}|st|nd|rd|th))(?![a-z])`), "time"))) {
            const h = toHour(m[1]!);
            if (h === null) return null;
            return clockOf(h, 0, null, partHint, false);
        }
        return null;
    };

    const NOON_W = alt(["noon", "midday", "mittag", "midi", "mediodia", "medio dia", "meio-dia", "meio dia", "mezzogiorno"]);
    const beforeNoon = sc.take(new RegExp(`${B("before|until|by|bis|vor|avant|antes de|antes del|voor|prima di|prima del")}\\s+(?:the |dem |al |el )?(?:${NOON_W})`), "before noon");
    if (beforeNoon) {
        d.timeFrom = part ? (part as [number, number])[0] : 480;
        d.timeTo = 720;
        d.recognised++;
    } else {
        const afterNoon = sc.take(new RegExp(`${B("after|nach|apres|despues de|despues del|na|depois do|depois de|dopo")}\\s+(?:the |dem |al |el )?(?:${NOON_W})`), "after noon");
        if (afterNoon) {
            d.timeFrom = 720;
            d.timeTo = 1200;
            d.recognised++;
        }
    }
    // time ranges first: "between 2 and 4 pm", "14-16 Uhr", "from 10 to 12"
    const rangeT = sc.take(new RegExp(`(?:${B("between|from|zwischen|von|entre|de|tra|tussen|van|da")}\\s+)?(?:las |le |les |die |de |das |alle )?(\\d{1,2})(?:[:.h](\\d{2}))?\\s*${MERIDIEM_RE}?(?:\\s*(?:uhr|h|heures|uur|horas|ore))?\\s*(?:-|to|until|till|and|bis|und|et|y|e|en|a|à|ate|tot|alle|al)\\s*(?:las |le |les |die |de |das |alle )?(\\d{1,2})(?:[:.h](\\d{2}))?\\s*${MERIDIEM_RE}?(?:\\s*(?:uhr|h|heures|uur|horas|ore))?(?![0-9:.])`), "time range");
    if (rangeT && !(/^\d{1,2}$/.test(rangeT[1]!) && !rangeT[0].match(/[a-z]/) && Number(rangeT[1]) > 31)) {
        let h1 = Number(rangeT[1]);
        let h2 = Number(rangeT[4]);
        const m1 = rangeT[2] ? Number(rangeT[2]) : 0;
        const m2 = rangeT[5] ? Number(rangeT[5]) : 0;
        let mer1 = rangeT[3] ?? null;
        let mer2 = rangeT[6] ?? null;
        const looksTime = h1 <= 24 && h2 <= 24 && h1 !== h2;
        if (looksTime) {
            if (mer2 && !mer1 && h1 <= 12) mer1 = mer2;
            if (mer1 && !mer2 && h2 <= 12) mer2 = mer1;
            const c1 = clockOf(h1, m1, mer1, partHint, h1 >= 13);
            let c2 = clockOf(h2, m2, mer2, partHint, h2 >= 13);
            if (c1 && c2) {
                // "11-1pm": the copied marker made the start later than the end
                if (c1.minutes >= c2.minutes && mer1 === mer2 && mer1) {
                    const flipped = clockOf(h1, m1, mer1.startsWith("p") ? "am" : mer1, null, false);
                    if (flipped) c1.minutes = flipped.minutes;
                }
                if (c2.minutes <= c1.minutes) c2 = { ...c2, minutes: c2.minutes + 720 };
                d.timeFrom = c1.minutes;
                d.timeTo = Math.min(c2.minutes, 1440);
                d.exact = false;
                d.recognised++;
            }
        }
    }
    if (d.timeFrom === null) {
        const wordClock = takeWordClock();
        if (wordClock) {
            d.timeFrom = wordClock.minutes;
            d.timeTo = Math.min(wordClock.minutes + 1, 1440);
            d.exact = true;
            d.recognised++;
            if (wordClock.ambiguousHour !== null && !d.ambiguity) d.ambiguity = { reason: "hour_ambiguous", options: [], hour: wordClock.ambiguousHour };
        }
    }
    if (d.timeFrom === null) {
        // after / before
        const after = sc.take(new RegExp(`${B("after|from|ab|nach|apres|despues de|despues de las|na|depois d[aeo]s?|depois|dopo|dopo le|dalle|desde las|desde|a partir de|a partir das|a partir de las|vanaf|ab")}\\s+(?:las |le |les |die |de |das |alle |um |à |a )?${CLOCK_NUM}(?:[:.h](\\d{2}))?\\s*${MERIDIEM_RE}?(?:\\s*(?:uhr|h|heures|uur|horas|ore))?(?![0-9:.]|\\s*(?:${MONTH}))`), "after");
        const before = !after ? sc.take(new RegExp(`${B("before|until|till|by|bis|vor|avant|antes de|antes de las|antes das|antes|voor|prima di|prima delle|fino alle|hasta las|ate as|ate|tot")}\\s+(?:las |le |les |die |de |das |alle |um |à |a )?${CLOCK_NUM}(?:[:.h](\\d{2}))?\\s*${MERIDIEM_RE}?(?:\\s*(?:uhr|h|heures|uur|horas|ore))?(?![0-9:.]|\\s*(?:${MONTH}))`), "before") : null;
        const apply = (m: RegExpExecArray, kind: "after" | "before") => {
            const h = toHour(m[1]!);
            if (h === null) return;
            const c = clockOf(h, m[2] ? Number(m[2]) : 0, m[3] ?? null, partHint, h >= 13);
            if (!c) return;
            if (kind === "after") {
                d.timeFrom = c.minutes;
                d.timeTo = Math.max(c.minutes + 60, part ? (part as [number, number])[1] : 1200);
            } else {
                d.timeFrom = part ? (part as [number, number])[0] : 480;
                d.timeTo = c.minutes;
            }
            d.recognised++;
            if (c.ambiguousHour !== null && !d.ambiguity) d.ambiguity = { reason: "hour_ambiguous", options: [], hour: c.ambiguousHour };
        };
        if (after) apply(after, "after");
        else if (before) apply(before, "before");
    }
    if (d.timeFrom === null) {
        const around = sc.take(new RegExp(`${B("around|about|ca|circa|gegen|vers|alrededor de las|alrededor de|rond|omstreeks|por volta d[aeo]s?|verso le|intorno alle|ungefaehr|ungefahr|aproximadamente")}\\s+(?:las |le |les |die |de |das |alle |um )?${CLOCK_NUM}(?:[:.h](\\d{2}))?\\s*${MERIDIEM_RE}?(?:\\s*(?:uhr|h|heures|uur|horas|ore))?(?![0-9:.])`), "around");
        if (around) {
            const h = toHour(around[1]!);
            const c = h === null ? null : clockOf(h, around[2] ? Number(around[2]) : 0, around[3] ?? null, partHint, h >= 13);
            if (c) {
                d.timeFrom = Math.max(0, c.minutes - 30);
                d.timeTo = Math.min(1440, c.minutes + 30);
                d.exact = false;
                d.recognised++;
                if (c.ambiguousHour !== null && !d.ambiguity) d.ambiguity = { reason: "hour_ambiguous", options: [], hour: c.ambiguousHour };
            }
        }
    }
    if (d.timeFrom === null) {
        const clock = takeNumericClock();
        if (clock) {
            d.timeFrom = clock.minutes;
            d.timeTo = Math.min(clock.minutes + 1, 1440);
            d.exact = true;
            d.recognised++;
            if (clock.ambiguousHour !== null && !d.ambiguity) d.ambiguity = { reason: "hour_ambiguous", options: [], hour: clock.ambiguousHour };
        }
    }
    if (d.timeFrom === null && part) {
        d.timeFrom = (part as [number, number])[0];
        d.timeTo = (part as [number, number])[1];
    } else if (d.timeFrom !== null && part && d.exact) {
        // a named time inside a named part ("3 in the afternoon") keeps the exact time
    }
    // "early/late" refinements of a part of the day
    if (d.timeFrom !== null && !d.exact && part) {
        if (/(?<![a-z])(early morning|fruehmorgens|frueh|temprano)(?![a-z])/.test(folded)) {
            d.timeFrom = 420;
            d.timeTo = 540;
        } else if (/(?<![a-z])(late afternoon)(?![a-z])/.test(folded)) {
            d.timeFrom = 900;
            d.timeTo = 1080;
        } else if (/(?<![a-z])(early afternoon)(?![a-z])/.test(folded)) {
            d.timeFrom = 780;
            d.timeTo = 900;
        } else if (/(?<![a-z])(after lunch)(?![a-z])/.test(folded)) {
            d.timeFrom = 780;
            d.timeTo = 900;
        }
    }
    return { draft: d, scan: sc };
}

function langOrder(hint: string | null | undefined): DateLanguage[] {
    const h = String(hint ?? "").toLowerCase().slice(0, 2) as DateLanguage;
    return DATE_LANGUAGES.includes(h) ? [h, ...DATE_LANGUAGES.filter((l) => l !== h)] : [...DATE_LANGUAGES];
}

/** The constraint a free text puts on a meeting time, or `ambiguous` (ask the lead) or `none` (no date or time in the text). */
export function resolveDatePhrase(text: string, ctx: ResolveContext): ResolveResult {
    const folded = fold(text);
    if (!folded) return { status: "none" };
    const tz = isValidIanaTimeZone(ctx.tz) ? ctx.tz : "UTC";
    const c = { ...ctx, tz };
    const today = localDateOf(c.now, tz);
    let best: { draft: Draft; scan: Scan; lang: DateLanguage } | null = null;
    for (const lang of langOrder(ctx.language)) {
        const r = tryPack(lang, folded, c, today);
        if (r.draft.recognised === 0 && !r.draft.zoneOffset) continue;
        if (!best || r.draft.recognised > best.draft.recognised) best = { ...r, lang };
    }
    if (!best) return { status: "none" };
    const d = best.draft;
    if (d.zoneOffset && !d.zone) return { status: "ambiguous", reason: "zone_offset", options: [], language: best.lang };
    if (d.ambiguity) return { status: "ambiguous", reason: d.ambiguity.reason, options: d.ambiguity.options, hour: d.ambiguity.hour, language: best.lang };
    const zone = d.zone && isValidIanaTimeZone(d.zone) ? d.zone : tz;

    // dates
    const all: string[] = [...d.dates, ...d.weekdayDates];
    let start: string | null = null;
    let end: string | null = null;
    if (d.rangeStart && d.rangeEnd) {
        start = d.rangeStart;
        end = d.rangeEnd;
    }
    for (const x of all) {
        if (!start || compareDates(x, start) < 0) start = x;
        if (!end || compareDates(x, end) > 0) end = x;
    }
    if (start && end && compareDates(start, today) < 0 && !d.sawPast) {
        // a range that already started is clipped to today
        if (compareDates(end, today) >= 0) start = today;
    }
    if (start && compareDates(end ?? start, today) < 0) return { status: "ambiguous", reason: "past_date", options: [], language: best.lang };
    let weekdays = d.weekdaySet;
    if (weekdays && !(start && end)) weekdays = null;
    return {
        status: "ok",
        constraint: {
            tz: zone, explicitZone: !!d.zone && zone !== tz ? true : !!d.zone, startDate: start, endDate: end, weekdays: weekdays && weekdays.length > 0 ? weekdays : null,
            timeFrom: d.timeFrom, timeTo: d.timeTo, exact: d.exact, language: best.lang, matched: best.scan.matched,
        },
    };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// from a constraint to real intervals
// ---------------------------------------------------------------------------------------------------------------------------------

/** UTC intervals (start inclusive, end exclusive) the constraint allows, day by day, DST safe. `fallbackDays` is used when no date was given. */
export function constraintToWindows(c: DateConstraint, now: number, opts: { fallbackDays?: number; maxDays?: number } = {}): [number, number][] {
    const today = localDateOf(now, c.tz);
    const maxDays = opts.maxDays ?? 62;
    let start = c.startDate;
    let end = c.endDate;
    if (!start || !end) {
        start = today;
        end = addDaysToDate(today, opts.fallbackDays ?? 14);
    }
    if (compareDates(start, today) < 0) start = today;
    const out: [number, number][] = [];
    let day = start;
    for (let i = 0; i < maxDays && compareDates(day, end) <= 0; i++, day = addDaysToDate(day, 1)) {
        if (c.weekdays && !c.weekdays.includes(isoWeekdayOfDate(day))) continue;
        const from = c.timeFrom ?? 0;
        const to = c.timeTo ?? 1440;
        for (const [a, b] of wallRangeToUtc(day, from, to, c.tz)) {
            const s = Math.max(a, now);
            if (b > s) out.push([s, b]);
        }
    }
    return out;
}

/** True when a start instant satisfies the constraint (inside a window; an exact time matches to the minute). */
export function constraintAllows(c: DateConstraint, startMs: number, now: number): boolean {
    const windows = constraintToWindows(c, now, { maxDays: 400 });
    if (c.exact && c.timeFrom !== null) {
        const day = localDateOf(startMs, c.tz);
        const lp = localParts(startMs, c.tz);
        const minutes = lp.hour * 60 + lp.minute;
        if (c.startDate && c.endDate && (compareDates(day, c.startDate) < 0 || compareDates(day, c.endDate) > 0)) return false;
        if (c.weekdays && !c.weekdays.includes(isoWeekdayOfDate(day))) return false;
        return minutes === c.timeFrom;
    }
    return windows.some(([a, b]) => startMs >= a && startMs < b);
}

// ---------------------------------------------------------------------------------------------------------------------------------
// flexible and refusal phrases the planner needs
// ---------------------------------------------------------------------------------------------------------------------------------

const FLEXIBLE_RE = new RegExp(
    B(alt([
        "any time", "anytime", "whenever", "i am flexible", "im flexible", "flexible", "you pick", "you choose", "your choice", "up to you", "whatever works", "any day", "doesnt matter",
        "jederzeit", "egal wann", "ich bin flexibel", "flexibel", "ihre wahl", "sie entscheiden", "such dir was aus", "wie sie moechten",
        "n'importe quand", "n importe quand", "quand vous voulez", "je suis flexible", "flexible", "a vous de choisir", "comme vous voulez",
        "cuando quieras", "cuando quiera", "cuando le venga bien", "cuando te venga bien", "soy flexible", "a tu eleccion", "a su eleccion", "lo que le venga bien",
        "wanneer het jou uitkomt", "wanneer het u uitkomt", "wanneer je wilt", "wanneer u wilt", "ik ben flexibel", "jij mag kiezen", "u mag kiezen",
        "quando quiser", "quando preferir", "sou flexivel", "voce escolhe", "o senhor escolhe", "qualquer horario", "qualquer hora",
        "quando vuoi", "quando preferisci", "quando preferisce", "sono flessibile", "scegli tu", "scelga lei", "qualsiasi momento",
    ])),
);
export const isFlexible = (text: string) => FLEXIBLE_RE.test(fold(text));

const NONE_WORK_RE = new RegExp(
    B(alt([
        "none of those", "none of these", "none of them", "neither", "none work", "none of the", "those dont work", "those do not work", "doesnt work", "does not work", "dont work", "do not work", "cant make", "can not make", "cannot make", "not available", "other times", "another time", "different time", "something else", "anything else", "dont work for me", "don't work", "doesn't work", "can't make", "cant make it",
        "keiner", "keine davon", "keiner davon", "passt nicht", "passen nicht", "geht nicht", "gehen nicht", "andere zeiten", "anderen termin", "anderer termin", "etwas anderes",
        "aucun", "aucune", "ne convient pas", "ne conviennent pas", "ne marche pas", "un autre moment", "d'autres horaires", "d autres horaires", "autre creneau",
        "ninguno", "ninguna", "no me viene bien", "no me vienen bien", "no puedo", "otro horario", "otra hora", "otro momento", "otro dia",
        "geen van", "past niet", "passen niet", "lukt niet", "andere tijd", "andere tijden", "een andere dag",
        "nenhum", "nenhuma", "nao funciona", "nao da", "nao posso", "outro horario", "outra hora", "outro dia",
        "nessuno", "nessuna", "non va bene", "non vanno bene", "non posso", "altro orario", "un altro giorno", "altra ora",
    ])),
);
export const saysNoneWork = (text: string) => NONE_WORK_RE.test(fold(text));

// ---------------------------------------------------------------------------------------------------------------------------------
// choosing among offered slots
// ---------------------------------------------------------------------------------------------------------------------------------

export type OfferedSlotRef = { starts_at: string };
export type SlotMatch =
    | { kind: "one"; index: number; by: "ordinal" | "weekday" | "time" | "date" | "part" }
    | { kind: "ambiguous"; indexes: number[] }
    | { kind: "none_work" }
    | { kind: "no_match" };

const ORDINALS: [RegExp, number | "last"][] = [
    [new RegExp(B(alt(["the first one", "first one", "the first", "first", "1st", "option 1", "option one", "number 1", "number one", "the 1st", "erste", "ersten", "erster", "erstes", "die erste", "option 1", "premier", "premiere", "le premier", "la premiere", "primero", "primera", "el primero", "la primera", "eerste", "de eerste", "primeiro", "primeira", "o primeiro", "a primeira", "primo", "prima", "il primo", "la prima", "opcion 1", "optie 1", "opzione 1", "opcao 1", "numero 1"]))), 0],
    [new RegExp(B(alt(["the second one", "second one", "the second", "second", "2nd", "option 2", "option two", "number 2", "number two", "zweite", "zweiten", "zweiter", "zweites", "die zweite", "deuxieme", "second", "seconde", "le deuxieme", "la deuxieme", "segundo", "segunda", "el segundo", "la segunda", "tweede", "de tweede", "o segundo", "a segunda", "secondo", "seconda", "il secondo", "la seconda", "opcion 2", "optie 2", "opzione 2", "opcao 2", "numero 2"]))), 1],
    [new RegExp(B(alt(["the third one", "third one", "the third", "third", "3rd", "option 3", "option three", "number 3", "number three", "dritte", "dritten", "dritter", "drittes", "die dritte", "troisieme", "le troisieme", "la troisieme", "tercero", "tercera", "el tercero", "la tercera", "derde", "de derde", "terceiro", "terceira", "o terceiro", "a terceira", "terzo", "terza", "il terzo", "la terza", "opcion 3", "optie 3", "opzione 3", "opcao 3", "numero 3"]))), 2],
    [new RegExp(B(alt(["the last one", "last one", "the last", "last", "the latter", "letzte", "letzten", "die letzte", "dernier", "derniere", "le dernier", "la derniere", "ultimo", "ultima", "el ultimo", "la ultima", "laatste", "de laatste", "o ultimo", "a ultima", "l'ultimo", "l ultimo", "l'ultima"]))), "last"],
];
const EARLIER_RE = new RegExp(B(alt(["the earlier one", "earlier one", "the earliest", "the early one", "frueher", "der fruehere", "le plus tot", "le premier", "el mas temprano", "de vroegste", "o mais cedo", "il piu presto"])));
const LATER_RE = new RegExp(B(alt(["the later one", "later one", "the latest", "spaeter", "der spaetere", "le plus tard", "el mas tarde", "de laatste", "o mais tarde", "il piu tardi"])));

/** Which of the offered slots the lead picked ("the first one", "Tuesday works", "9:30", "the afternoon one"). */
export function matchOfferedSlot(text: string, slots: OfferedSlotRef[], ctx: ResolveContext): SlotMatch {
    if (slots.length === 0) return { kind: "no_match" };
    const folded = fold(text);
    const tz = isValidIanaTimeZone(ctx.tz) ? ctx.tz : "UTC";
    const starts = slots.map((s) => Date.parse(s.starts_at));
    const info = starts.map((ms) => {
        const lp = localParts(ms, tz);
        return { ms, date: localDateOf(ms, tz), weekday: lp.isoWeekday, minutes: lp.hour * 60 + lp.minute, hour: lp.hour, minute: lp.minute };
    });
    // a clear refusal wins, unless a slot is also named ("none of those, but Thursday works")
    const refuses = saysNoneWork(text);
    const wdNames = new Map<string, number>();
    for (const l of DATE_LANGUAGES) PACKS[l].weekdays.forEach((names, i) => names.forEach((n) => wdNames.set(n, i + 1)));

    // 1. ordinals
    for (const [re, which] of ORDINALS) {
        if (re.test(folded)) {
            const idx = which === "last" ? slots.length - 1 : which;
            if (idx < slots.length && !refuses) return { kind: "one", index: idx, by: "ordinal" };
        }
    }
    if (EARLIER_RE.test(folded) && !refuses) return { kind: "one", index: 0, by: "ordinal" };
    if (LATER_RE.test(folded) && slots.length > 1 && !refuses) return { kind: "one", index: slots.length - 1, by: "ordinal" };
    // "the one on the 5th" / a full date / a weekday
    const wdAll = new Map<string, number>();
    for (const l of DATE_LANGUAGES) PACKS[l].weekdays.forEach((names, i) => names.forEach((n) => wdAll.set(n, i + 1)));
    // weekday words are read below on their own; the rest of the text is resolved without them so "Wednesday" (today) is not reported as ambiguous
    const withoutWeekdays = folded.replace(new RegExp(`(?<![a-z])(?:${alt([...wdAll.keys()])})(?:s)?(?![a-z])`, "g"), " ");
    const resolved = resolveDatePhrase(withoutWeekdays, { now: ctx.now, tz, language: ctx.language });
    // 2. a weekday or date names slots; a time narrows them
    const candidates = new Set(info.map((_, i) => i));
    let by: "weekday" | "time" | "date" | "part" | null = null;
    // weekday words (any language), read directly so "Tuesday works" never depends on "next/this" rules
    const wdHit = [...folded.matchAll(new RegExp(`(?<![a-z])(${alt([...wdNames.keys()])})(?:s)?(?![a-z])`, "g"))].map((m) => wdNames.get(m[1]!)!).filter(Boolean);
    if (wdHit.length > 0) {
        const ok = [...candidates].filter((i) => wdHit.includes(info[i]!.weekday));
        // a day that none of the offered slots falls on: the lead is asking for something else
        if (ok.length === 0) return refuses ? { kind: "none_work" } : { kind: "no_match" };
        candidates.clear();
        ok.forEach((i) => candidates.add(i));
        by = "weekday";
    }
    if (resolved.status === "ok") {
        const c = resolved.constraint;
        // an explicit date (not just a weekday)
        if (c.startDate && c.endDate && wdHit.length === 0) {
            const ok = [...candidates].filter((i) => compareDates(info[i]!.date, c.startDate!) >= 0 && compareDates(info[i]!.date, c.endDate!) <= 0);
            if (ok.length === 0) return refuses ? { kind: "none_work" } : { kind: "no_match" };
            if (ok.length < candidates.size) {
                candidates.clear();
                ok.forEach((i) => candidates.add(i));
                by = "date";
            }
        }
        if (c.timeFrom !== null) {
            // the lead's hour may be 12 or 24 hour: "3" matches 15:00, "9:30" matches 09:30
            const wants = (minutes: number) => {
                if (c.exact) return minutes === c.timeFrom || (c.timeFrom! < 720 && minutes === c.timeFrom! + 720) || (c.timeFrom! >= 720 && minutes === c.timeFrom! - 720);
                return minutes >= c.timeFrom! && minutes < (c.timeTo ?? 1440);
            };
            const ok = [...candidates].filter((i) => wants(info[i]!.minutes));
            if (ok.length > 0) {
                candidates.clear();
                ok.forEach((i) => candidates.add(i));
                by = by ?? (c.exact ? "time" : "part");
            } else {
                // a time that matches no offered slot: the lead wants something else
                return refuses ? { kind: "none_work" } : { kind: "no_match" };
            }
        }
    } else if (resolved.status === "none" && (by === null || wdHit.length === 0)) {
        // "the one on the 12th", "am 12.": a day of the month without a month
        const dm = /(?<![0-9:.])(\d{1,2})(?:st|nd|rd|th|\.|er)(?![0-9a-z])/.exec(folded) ?? /(?:^|\s)(?:on|am|le|el|il|op|no|dia)\s+(?:the |den |dem |de |het |o )?(\d{1,2})(?![0-9:.])/.exec(folded);
        if (dm) {
            const n = Number(dm[1]);
            const ok = [...candidates].filter((i) => Number(info[i]!.date.slice(8, 10)) === n);
            if (ok.length > 0) {
                candidates.clear();
                ok.forEach((i) => candidates.add(i));
                by = "date";
            }
        }
    }
    if (resolved.status === "none" && by === null) {
        // a bare hour like "9:30" or "at 3" is handled by the resolver; a bare "3" is not a date phrase. Try "hh:mm" directly.
        const m = /(?<![0-9])(\d{1,2})(?::|\.|h)(\d{2})(?![0-9])/.exec(folded);
        if (m) {
            const h = Number(m[1]);
            const mi = Number(m[2]);
            const ok = [...candidates].filter((i) => info[i]!.minute === mi && (info[i]!.hour === h || info[i]!.hour === h + 12 || info[i]!.hour === h % 12));
            if (ok.length > 0) {
                candidates.clear();
                ok.forEach((i) => candidates.add(i));
                by = "time";
            }
        }
    }
    if (by && candidates.size === 1) return { kind: "one", index: [...candidates][0]!, by };
    if (by && candidates.size > 1) return { kind: "ambiguous", indexes: [...candidates].sort((a, b) => a - b) };
    if (refuses) return { kind: "none_work" };
    return { kind: "no_match" };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// the lead's zone
// ---------------------------------------------------------------------------------------------------------------------------------

const COUNTRY_ZONE: Record<string, string> = {
    germany: "Europe/Berlin", deutschland: "Europe/Berlin", austria: "Europe/Vienna", oesterreich: "Europe/Vienna", switzerland: "Europe/Zurich", schweiz: "Europe/Zurich", suisse: "Europe/Zurich",
    france: "Europe/Paris", "united kingdom": "Europe/London", uk: "Europe/London", england: "Europe/London", scotland: "Europe/London", ireland: "Europe/Dublin", spain: "Europe/Madrid", espana: "Europe/Madrid",
    portugal: "Europe/Lisbon", italy: "Europe/Rome", italia: "Europe/Rome", netherlands: "Europe/Amsterdam", nederland: "Europe/Amsterdam", belgium: "Europe/Brussels", belgie: "Europe/Brussels", belgique: "Europe/Brussels",
    sweden: "Europe/Stockholm", denmark: "Europe/Copenhagen", norway: "Europe/Oslo", finland: "Europe/Helsinki", poland: "Europe/Warsaw", polska: "Europe/Warsaw", czechia: "Europe/Prague", "czech republic": "Europe/Prague", greece: "Europe/Athens", turkey: "Europe/Istanbul",
    brazil: "America/Sao_Paulo", brasil: "America/Sao_Paulo", argentina: "America/Argentina/Buenos_Aires", mexico: "America/Mexico_City", canada: "America/Toronto", india: "Asia/Kolkata", japan: "Asia/Tokyo", singapore: "Asia/Singapore",
    "united arab emirates": "Asia/Dubai", uae: "Asia/Dubai", australia: "Australia/Sydney", "new zealand": "Pacific/Auckland", "south africa": "Africa/Johannesburg", israel: "Asia/Jerusalem",
};
const US_STATE_ZONE: Record<string, string> = {
    california: "America/Los_Angeles", washington: "America/Los_Angeles", oregon: "America/Los_Angeles", nevada: "America/Los_Angeles", texas: "America/Chicago", illinois: "America/Chicago", "new york": "America/New_York",
    massachusetts: "America/New_York", florida: "America/New_York", georgia: "America/New_York", colorado: "America/Denver", arizona: "America/Phoenix", ca: "America/Los_Angeles", ny: "America/New_York", tx: "America/Chicago", fl: "America/New_York", ma: "America/New_York", wa: "America/Los_Angeles", il: "America/Chicago",
};
const COUNTRY_KEYS = Object.keys(COUNTRY_ZONE);

/** A named zone from a profile location such as "Berlin, Germany" or "Greater Chicago Area"; null when nothing is known. IANA ids only. */
export function zoneFromLocation(location: string | null | undefined): string | null {
    const f = fold(String(location ?? ""));
    if (!f) return null;
    const padded = ` ${f.replace(/[,/-]/g, " , ").replace(/\s+/g, " ")} `;
    for (const [city, zone] of Object.entries(ZONE_CITY)) if (padded.includes(` ${city} `)) return zone;
    if (/(?<![a-z])(united states|usa|us)(?![a-z])/.test(f) || /, [a-z]{2}$/.test(f)) {
        for (const [st, zone] of Object.entries(US_STATE_ZONE)) if (new RegExp(`(?<![a-z])${esc(st)}(?![a-z])`).test(f)) return zone;
        if (/(?<![a-z])(united states|usa)(?![a-z])/.test(f)) return null; // several zones: do not guess
    }
    for (const country of COUNTRY_KEYS) if (new RegExp(`(?<![a-z])${esc(country)}(?![a-z])`).test(f)) return COUNTRY_ZONE[country]!;
    return null;
}

/** The zone a lead stated in a message ("I am in Berlin", "3pm CET"): a named zone or null. */
export function zoneFromText(text: string, fallbackTz: string, now = Date.now()): string | null {
    const r = resolveDatePhrase(text, { now, tz: fallbackTz });
    if (r.status === "ok" && r.constraint.explicitZone) return r.constraint.tz;
    const f = fold(text);
    for (const [city, zone] of Object.entries(ZONE_CITY)) {
        if (new RegExp(`(?<![a-z])(?:in|from|aus|de|desde|uit|em|da|a|at)\\s+${esc(city)}(?![a-z])`).test(f)) return zone;
    }
    return null;
}
