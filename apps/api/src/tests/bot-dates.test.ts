/**
 * The natural-language date table (stage B3/K6): 300+ phrases in en, de, fr, es, nl, pt and it resolved with no model, plus the DST,
 * zone and slot-matching checks. "now" is Wednesday 2026-11-04 10:00 in Europe/Berlin (09:00Z), so every expectation below can be read
 * off a calendar:  Thu 5, Fri 6, Sat 7, Sun 8, Mon 9, Tue 10, Wed 11, Thu 12, Fri 13, Mon 16 ... Dec 1 is a Tuesday.
 */
import { describe, expect, it } from "vitest";
import { localDateOf } from "../services/booking/tz.js";
import { constraintAllows, constraintToWindows, isFlexible, matchOfferedSlot, resolveDatePhrase, saysNoneWork, zoneFromLocation, zoneFromText } from "../lib/bot-dates.js";

const NOW = Date.parse("2026-11-04T09:00:00Z");
const TZ = "Europe/Berlin";

type Exp = { s?: string | null; e?: string | null; f?: number | null; t?: number | null; x?: boolean; wd?: number[] | null; z?: string } | { amb: string } | "none";

/** one day, optional minute window; `exact` makes the window one minute long */
const d = (date: string, f?: number, t?: number, x = false): Exp => ({ s: date, e: date, f: f ?? null, t: t ?? null, x });
const at = (date: string, minutes: number): Exp => d(date, minutes, minutes + 1, true);
const range = (s: string, e: string, f?: number, t?: number, wd?: number[]): Exp => ({ s, e, f: f ?? null, t: t ?? null, wd: wd ?? null });
const time = (minutes: number, z?: string): Exp => ({ s: null, e: null, f: minutes, t: minutes + 1, x: true, ...(z ? { z } : {}) });
const window = (f: number, t: number): Exp => ({ s: null, e: null, f, t, x: false });
const amb = (reason: string): Exp => ({ amb: reason });

const MORNING: [number, number] = [480, 720];
const AFTERNOON: [number, number] = [780, 1020];
const EVENING: [number, number] = [1020, 1200];

const TABLE: [string, string, Exp][] = [
    // ------------------------------------------------------------------------------------------------------------ English
    ["en", "tomorrow", d("2026-11-05")],
    ["en", "tomorrow morning", d("2026-11-05", ...MORNING)],
    ["en", "tomorrow afternoon", d("2026-11-05", ...AFTERNOON)],
    ["en", "tomorrow evening", d("2026-11-05", ...EVENING)],
    ["en", "tomorrow at 3pm", at("2026-11-05", 900)],
    ["en", "tomorrow at 10am", at("2026-11-05", 600)],
    ["en", "tomorrow at 10:30", at("2026-11-05", 630)],
    ["en", "tomorrow at 2", at("2026-11-05", 840)],
    ["en", "tomorrow at noon", at("2026-11-05", 720)],
    ["en", "tomorrow, 2pm", at("2026-11-05", 840)],
    ["en", "Tomorrow at 2 PM please", at("2026-11-05", 840)],
    ["en", "tomorrow at 7pm", at("2026-11-05", 1140)],
    ["en", "tomorrow morning at 9", at("2026-11-05", 540)],
    ["en", "tomorrow between 1 and 3", d("2026-11-05", 780, 900)],
    ["en", "tomorrow between 9 and 11 am", d("2026-11-05", 540, 660)],
    ["en", "tomorrow early morning", d("2026-11-05", 420, 540)],
    ["en", "tomorrow late afternoon", d("2026-11-05", 900, 1080)],
    ["en", "tomorrow lunchtime", d("2026-11-05", 720, 840)],
    ["en", "tomorrow after lunch", d("2026-11-05", 780, 900)],
    ["en", "today at 4pm", at("2026-11-04", 960)],
    ["en", "today", d("2026-11-04")],
    ["en", "tonight", d("2026-11-04", ...EVENING)],
    ["en", "this evening", d("2026-11-04", ...EVENING)],
    ["en", "this afternoon", d("2026-11-04", ...AFTERNOON)],
    ["en", "this morning", d("2026-11-04", ...MORNING)],
    ["en", "the day after tomorrow", d("2026-11-06")],
    ["en", "day after tomorrow at 11", at("2026-11-06", 660)],
    ["en", "Thursday", d("2026-11-05")],
    ["en", "Friday", d("2026-11-06")],
    ["en", "Saturday", d("2026-11-07")],
    ["en", "Sunday", d("2026-11-08")],
    ["en", "Monday", d("2026-11-09")],
    ["en", "tues", d("2026-11-10")],
    ["en", "thurs", d("2026-11-05")],
    ["en", "Fri 3pm", at("2026-11-06", 900)],
    ["en", "Friday morning", d("2026-11-06", ...MORNING)],
    ["en", "Friday afternoon", d("2026-11-06", ...AFTERNOON)],
    ["en", "Friday at lunch", d("2026-11-06", 720, 840)],
    ["en", "on Friday at 9:30", at("2026-11-06", 570)],
    ["en", "Friday at 3pm", at("2026-11-06", 900)],
    ["en", "Friday 14:00", at("2026-11-06", 840)],
    ["en", "Thursday at 2:30 pm", at("2026-11-05", 870)],
    ["en", "Thursday 16.30", at("2026-11-05", 990)],
    ["en", "Thursday at 10", at("2026-11-05", 600)],
    ["en", "Thursday works", d("2026-11-05")],
    ["en", "Tuesday afternoon", d("2026-11-10", ...AFTERNOON)],
    ["en", "I could do Thursday afternoon", d("2026-11-05", ...AFTERNOON)],
    ["en", "let's do 3pm on Friday", at("2026-11-06", 900)],
    ["en", "Friday the 6th at 3pm", at("2026-11-06", 900)],
    ["en", "Friday, November 6", d("2026-11-06")],
    ["en", "Tuesday, November 10, 3pm", at("2026-11-10", 900)],
    ["en", "Monday the 9th", d("2026-11-09")],
    ["en", "Friday afternoon at 3", at("2026-11-06", 900)],
    ["en", "this Friday", d("2026-11-06")],
    ["en", "this Thursday at 2pm", at("2026-11-05", 840)],
    ["en", "this Wednesday", d("2026-11-04")],
    ["en", "this Monday", amb("this_weekday_passed")],
    ["en", "coming Monday", d("2026-11-09")],
    ["en", "next Friday", amb("next_weekday_this_week")],
    ["en", "next Thursday", amb("next_weekday_this_week")],
    ["en", "next Thursday at 10", amb("next_weekday_this_week")],
    ["en", "next Friday afternoon", amb("next_weekday_this_week")],
    ["en", "next Monday", d("2026-11-09")],
    ["en", "next Tuesday", d("2026-11-10")],
    ["en", "next Tuesday at 3", at("2026-11-10", 900)],
    ["en", "next Monday morning", d("2026-11-09", ...MORNING)],
    ["en", "next Tuesday afternoon", d("2026-11-10", ...AFTERNOON)],
    ["en", "next Wednesday", d("2026-11-11")],
    ["en", "How about next Tuesday at 10?", at("2026-11-10", 600)],
    ["en", "Wednesday", amb("weekday_is_today")],
    ["en", "Tuesday or Thursday", range("2026-11-05", "2026-11-10", undefined, undefined, [2, 4])],
    ["en", "Monday or Tuesday", range("2026-11-09", "2026-11-10", undefined, undefined, [1, 2])],
    ["en", "Tuesday to Thursday", range("2026-11-10", "2026-11-12", undefined, undefined, [2, 3, 4])],
    ["en", "between Monday and Wednesday", range("2026-11-09", "2026-11-11", undefined, undefined, [1, 2, 3])],
    ["en", "Monday-Wednesday", range("2026-11-09", "2026-11-11", undefined, undefined, [1, 2, 3])],
    ["en", "Thursday or Friday afternoon", range("2026-11-05", "2026-11-06", 780, 1020, [4, 5])],
    ["en", "next week", range("2026-11-09", "2026-11-15")],
    ["en", "this week", range("2026-11-04", "2026-11-08")],
    ["en", "later this week", range("2026-11-04", "2026-11-08")],
    ["en", "early next week", range("2026-11-09", "2026-11-10")],
    ["en", "beginning of next week", range("2026-11-09", "2026-11-10")],
    ["en", "mid next week", range("2026-11-11", "2026-11-11")],
    ["en", "late next week", range("2026-11-12", "2026-11-13")],
    ["en", "end of next week", range("2026-11-12", "2026-11-13")],
    ["en", "end of the week", range("2026-11-05", "2026-11-06")],
    ["en", "Thursday next week", d("2026-11-12")],
    ["en", "next week Tuesday", d("2026-11-10")],
    ["en", "Tuesday of next week", d("2026-11-10")],
    ["en", "Tuesday next week at 2", at("2026-11-10", 840)],
    ["en", "next month", range("2026-12-01", "2026-12-31")],
    ["en", "any weekday next week", range("2026-11-09", "2026-11-15", undefined, undefined, [1, 2, 3, 4, 5])],
    ["en", "the weekend", range("2026-11-07", "2026-11-08")],
    ["en", "in two weeks", d("2026-11-18")],
    ["en", "in 2 weeks", d("2026-11-18")],
    ["en", "in a week", d("2026-11-11")],
    ["en", "in 3 days", d("2026-11-07")],
    ["en", "in three days", d("2026-11-07")],
    ["en", "in a month", d("2026-12-04")],
    ["en", "in 2 months", d("2027-01-04")],
    ["en", "in 2 hours", d("2026-11-04", 720, 780)],
    ["en", "in an hour", d("2026-11-04", 660, 720)],
    ["en", "November 12", d("2026-11-12")],
    ["en", "Nov 12th", d("2026-11-12")],
    ["en", "12 November", d("2026-11-12")],
    ["en", "the 12th of November", d("2026-11-12")],
    ["en", "November 12 at 2pm", at("2026-11-12", 840)],
    ["en", "the 20th of November at 3pm", at("2026-11-20", 900)],
    ["en", "13/11", d("2026-11-13")],
    ["en", "11/13", d("2026-11-13")],
    ["en", "11/11", d("2026-11-11")],
    ["en", "12/11", amb("numeric_date_order")],
    ["en", "11/5", amb("numeric_date_order")],
    ["en", "2026-11-12", d("2026-11-12")],
    ["en", "2026-11-12 14:00", at("2026-11-12", 840)],
    ["en", "2026-12-01 at 10", at("2026-12-01", 600)],
    ["en", "December 3", d("2026-12-03")],
    ["en", "Dec 3rd morning", d("2026-12-03", ...MORNING)],
    ["en", "Dec 1", d("2026-12-01")],
    ["en", "1st of December", d("2026-12-01")],
    ["en", "January 5", d("2027-01-05")],
    ["en", "March 5", d("2027-03-05")],
    ["en", "5th of March", d("2027-03-05")],
    ["en", "November 4", d("2026-11-04")],
    ["en", "5-7 November", range("2026-11-05", "2026-11-07")],
    ["en", "from the 12th to the 14th of November", range("2026-11-12", "2026-11-14")],
    ["en", "Nov 12 - Nov 14", range("2026-11-12", "2026-11-14")],
    ["en", "3pm", time(900)],
    ["en", "3 pm", time(900)],
    ["en", "15:00", time(900)],
    ["en", "at 15:30", time(930)],
    ["en", "3:30pm", time(930)],
    ["en", "9am", time(540)],
    ["en", "9 am", time(540)],
    ["en", "9.30", time(570)],
    ["en", "noon", time(720)],
    ["en", "at 1", time(780)],
    ["en", "at 5", time(1020)],
    ["en", "at 8", time(480)],
    ["en", "at 11", time(660)],
    ["en", "at 12", time(720)],
    ["en", "at 6pm", time(1080)],
    ["en", "at 7 in the evening", time(1140)],
    ["en", "at 7 in the morning", time(420)],
    ["en", "at 6", amb("hour_ambiguous")],
    ["en", "at 7", amb("hour_ambiguous")],
    ["en", "tomorrow at 02:30", at("2026-11-05", 150)],
    ["en", "half past 3", time(930)],
    ["en", "quarter past 2", time(855)],
    ["en", "quarter to 4", time(945)],
    ["en", "between 2 and 4", window(840, 960)],
    ["en", "between 2 and 4pm", window(840, 960)],
    ["en", "between 10 and 12", window(600, 720)],
    ["en", "from 10 to 12", window(600, 720)],
    ["en", "10-12", window(600, 720)],
    ["en", "2-4pm", window(840, 960)],
    ["en", "11-1pm", window(660, 780)],
    ["en", "9-11am", window(540, 660)],
    ["en", "after 3", window(900, 1200)],
    ["en", "after 3pm", window(900, 1200)],
    ["en", "after 15:00", window(900, 1200)],
    ["en", "before noon", window(480, 720)],
    ["en", "after noon", window(720, 1200)],
    ["en", "before 11", window(480, 660)],
    ["en", "before 11am", window(480, 660)],
    ["en", "around 3", window(870, 930)],
    ["en", "around 3pm", window(870, 930)],
    ["en", "about 10", window(570, 630)],
    ["en", "Tuesday around 3", { s: "2026-11-10", e: "2026-11-10", f: 870, t: 930 }],
    ["en", "Tuesday after 2", { s: "2026-11-10", e: "2026-11-10", f: 840, t: 1200 }],
    ["en", "yesterday", amb("past_date")],
    ["en", "whenever", "none"],
    ["en", "sounds good", "none"],
    ["en", "hello", "none"],
    ["en", "thanks", "none"],
    // zones
    ["en", "3pm CET", time(900, TZ)],
    ["en", "tomorrow 3pm CET", { s: "2026-11-05", e: "2026-11-05", f: 900, t: 901, x: true, z: TZ }],
    ["en", "tomorrow 3pm EST", { s: "2026-11-05", e: "2026-11-05", f: 900, t: 901, x: true, z: "America/New_York" }],
    ["en", "Friday 10am PST", { s: "2026-11-06", e: "2026-11-06", f: 600, t: 601, x: true, z: "America/Los_Angeles" }],
    ["en", "9am GMT on Thursday", { s: "2026-11-05", e: "2026-11-05", f: 540, t: 541, x: true, z: "Europe/London" }],
    ["en", "Thursday 2pm Berlin time", { s: "2026-11-05", e: "2026-11-05", f: 840, t: 841, x: true, z: TZ }],
    ["en", "Thursday 2pm London time", { s: "2026-11-05", e: "2026-11-05", f: 840, t: 841, x: true, z: "Europe/London" }],
    ["en", "3pm New York time", time(900, "America/New_York")],
    ["en", "2pm UTC", time(840, "UTC")],
    ["en", "3pm Europe/Berlin", time(900, TZ)],
    ["en", "Thursday 3pm IST", { s: "2026-11-05", e: "2026-11-05", f: 900, t: 901, x: true, z: "Asia/Kolkata" }],
    ["en", "Monday 9am AEST", { s: "2026-11-09", e: "2026-11-09", f: 540, t: 541, x: true, z: "Australia/Sydney" }],
    ["en", "tomorrow 10:00 UTC+2", amb("zone_offset")],

    // ------------------------------------------------------------------------------------------------------------ German
    ["de", "morgen", d("2026-11-05")],
    ["de", "morgen früh", d("2026-11-05", 420, 540)],
    ["de", "morgen Vormittag", d("2026-11-05", ...MORNING)],
    ["de", "morgen Nachmittag", d("2026-11-05", ...AFTERNOON)],
    ["de", "morgen Abend", d("2026-11-05", ...EVENING)],
    ["de", "morgen Mittag", d("2026-11-05", 720, 840)],
    ["de", "morgen um 15 Uhr", at("2026-11-05", 900)],
    ["de", "morgen um 15:30", at("2026-11-05", 930)],
    ["de", "morgen um 10", at("2026-11-05", 600)],
    ["de", "morgen um halb vier", at("2026-11-05", 930)],
    ["de", "morgen um viertel nach drei", at("2026-11-05", 915)],
    ["de", "morgen um viertel vor vier", at("2026-11-05", 945)],
    ["de", "morgen früh um 9", at("2026-11-05", 540)],
    ["de", "morgen zwischen 13 und 15 Uhr", d("2026-11-05", 780, 900)],
    ["de", "morgen um 7", amb("hour_ambiguous")],
    ["de", "morgen um 19 Uhr", at("2026-11-05", 1140)],
    ["de", "morgen 10 Uhr CET", { s: "2026-11-05", e: "2026-11-05", f: 600, t: 601, x: true, z: TZ }],
    ["de", "übermorgen", d("2026-11-06")],
    ["de", "übermorgen um 11 Uhr", at("2026-11-06", 660)],
    ["de", "übermorgen Nachmittag", d("2026-11-06", ...AFTERNOON)],
    ["de", "heute", d("2026-11-04")],
    ["de", "heute Abend", d("2026-11-04", ...EVENING)],
    ["de", "heute Nachmittag", d("2026-11-04", ...AFTERNOON)],
    ["de", "heute um 16 Uhr", at("2026-11-04", 960)],
    ["de", "heute Morgen", d("2026-11-04", ...MORNING)],
    ["de", "heute morgen um 9", at("2026-11-04", 540)],
    ["de", "heute Abend um 18 Uhr", at("2026-11-04", 1080)],
    ["de", "Donnerstag", d("2026-11-05")],
    ["de", "Freitag", d("2026-11-06")],
    ["de", "Montag", d("2026-11-09")],
    ["de", "Dienstag", d("2026-11-10")],
    ["de", "Mittwoch", amb("weekday_is_today")],
    ["de", "Samstag", d("2026-11-07")],
    ["de", "Sonntag", d("2026-11-08")],
    ["de", "Donnerstag vormittag", d("2026-11-05", ...MORNING)],
    ["de", "Donnerstag Nachmittag", d("2026-11-05", ...AFTERNOON)],
    ["de", "Freitag um 10 Uhr", at("2026-11-06", 600)],
    ["de", "Freitag um 14:30", at("2026-11-06", 870)],
    ["de", "Freitag früh", d("2026-11-06", 420, 540)],
    ["de", "Freitag mittags", d("2026-11-06", 720, 840)],
    ["de", "am Freitag", d("2026-11-06")],
    ["de", "am Dienstag um 15 Uhr", at("2026-11-10", 900)],
    ["de", "Dienstag 15 Uhr", at("2026-11-10", 900)],
    ["de", "Freitag um drei Uhr", at("2026-11-06", 900)],
    ["de", "Dienstag um zehn Uhr", at("2026-11-10", 600)],
    ["de", "Donnerstag um acht", at("2026-11-05", 480)],
    ["de", "nächsten Dienstag", d("2026-11-10")],
    ["de", "nächsten Montag", d("2026-11-09")],
    ["de", "nächsten Mittwoch", d("2026-11-11")],
    ["de", "nächsten Donnerstag", amb("next_weekday_this_week")],
    ["de", "nächsten Freitag", amb("next_weekday_this_week")],
    ["de", "kommenden Montag", d("2026-11-09")],
    ["de", "kommenden Donnerstag", d("2026-11-05")],
    ["de", "diesen Freitag", d("2026-11-06")],
    ["de", "diesen Montag", amb("this_weekday_passed")],
    ["de", "nächste Woche", range("2026-11-09", "2026-11-15")],
    ["de", "kommende Woche", range("2026-11-09", "2026-11-15")],
    ["de", "diese Woche", range("2026-11-04", "2026-11-08")],
    ["de", "diese Woche noch", range("2026-11-04", "2026-11-08")],
    ["de", "nächsten Monat", range("2026-12-01", "2026-12-31")],
    ["de", "nächste Woche Dienstag", d("2026-11-10")],
    ["de", "Dienstag nächste Woche", d("2026-11-10")],
    ["de", "Anfang nächster Woche", range("2026-11-09", "2026-11-10")],
    ["de", "Mitte nächster Woche", range("2026-11-11", "2026-11-11")],
    ["de", "Ende nächster Woche", range("2026-11-12", "2026-11-13")],
    ["de", "Ende der Woche", range("2026-11-05", "2026-11-06")],
    ["de", "am Wochenende", range("2026-11-07", "2026-11-08")],
    ["de", "in zwei Wochen", d("2026-11-18")],
    ["de", "in 2 Wochen", d("2026-11-18")],
    ["de", "in einer Woche", d("2026-11-11")],
    ["de", "in drei Tagen", d("2026-11-07")],
    ["de", "in 3 Tagen", d("2026-11-07")],
    ["de", "in einem Monat", d("2026-12-04")],
    ["de", "in zwei Stunden", d("2026-11-04", 720, 780)],
    ["de", "Dienstag oder Donnerstag", range("2026-11-05", "2026-11-10", undefined, undefined, [2, 4])],
    ["de", "Montag bis Mittwoch", range("2026-11-09", "2026-11-11", undefined, undefined, [1, 2, 3])],
    ["de", "von Dienstag bis Donnerstag", range("2026-11-10", "2026-11-12", undefined, undefined, [2, 3, 4])],
    ["de", "zwischen 14 und 16 Uhr", window(840, 960)],
    ["de", "zwischen 10 und 12", window(600, 720)],
    ["de", "von 9 bis 11 Uhr", window(540, 660)],
    ["de", "ab 15 Uhr", window(900, 1200)],
    ["de", "nach 15 Uhr", window(900, 1200)],
    ["de", "bis 12 Uhr", window(480, 720)],
    ["de", "vor 11 Uhr", window(480, 660)],
    ["de", "gegen 15 Uhr", window(870, 930)],
    ["de", "ca. 15 Uhr", window(870, 930)],
    ["de", "am 12. November", d("2026-11-12")],
    ["de", "12. November", d("2026-11-12")],
    ["de", "am 12.11.", d("2026-11-12")],
    ["de", "12.11.2026", d("2026-11-12")],
    ["de", "17.11.", d("2026-11-17")],
    ["de", "am 17.11. um 10", at("2026-11-17", 600)],
    ["de", "am 5. Dezember um 14 Uhr", at("2026-12-05", 840)],
    ["de", "5. Dezember", d("2026-12-05")],
    ["de", "1. Dezember", d("2026-12-01")],
    ["de", "12.11. um 10 Uhr", at("2026-11-12", 600)],
    ["de", "vom 12. bis 14. November", range("2026-11-12", "2026-11-14")],
    ["de", "Montag, den 9. November", d("2026-11-09")],
    ["de", "halb vier", time(930)],
    ["de", "um halb 3", time(870)],
    ["de", "Viertel vor 10", time(585)],
    ["de", "Viertel nach 2", time(855)],
    ["de", "dreiviertel 4", time(945)],
    ["de", "zwölf Uhr", time(720)],
    ["de", "um zwölf", time(720)],
    ["de", "um drei", time(900)],
    ["de", "15 Uhr MEZ", time(900, TZ)],
    ["de", "jederzeit", "none"],
    ["de", "danke, passt", "none"],

    // ------------------------------------------------------------------------------------------------------------ French
    ["fr", "demain", d("2026-11-05")],
    ["fr", "demain matin", d("2026-11-05", ...MORNING)],
    ["fr", "demain après-midi", d("2026-11-05", ...AFTERNOON)],
    ["fr", "demain soir", d("2026-11-05", ...EVENING)],
    ["fr", "après-demain", d("2026-11-06")],
    ["fr", "aujourd'hui", d("2026-11-04")],
    ["fr", "ce soir", d("2026-11-04", ...EVENING)],
    ["fr", "mardi", d("2026-11-10")],
    ["fr", "jeudi", d("2026-11-05")],
    ["fr", "mercredi", amb("weekday_is_today")],
    ["fr", "mardi prochain", d("2026-11-10")],
    ["fr", "jeudi prochain", amb("next_weekday_this_week")],
    ["fr", "lundi prochain", d("2026-11-09")],
    ["fr", "la semaine prochaine", range("2026-11-09", "2026-11-15")],
    ["fr", "cette semaine", range("2026-11-04", "2026-11-08")],
    ["fr", "le mois prochain", range("2026-12-01", "2026-12-31")],
    ["fr", "dans deux semaines", d("2026-11-18")],
    ["fr", "dans 3 jours", d("2026-11-07")],
    ["fr", "dans deux heures", d("2026-11-04", 720, 780)],
    ["fr", "demain à 15h", at("2026-11-05", 900)],
    ["fr", "demain à 15h30", at("2026-11-05", 930)],
    ["fr", "jeudi à 10h", at("2026-11-05", 600)],
    ["fr", "vendredi à 14h30", at("2026-11-06", 870)],
    ["fr", "entre 14h et 16h", window(840, 960)],
    ["fr", "après 15h", window(900, 1200)],
    ["fr", "avant midi", window(480, 720)],
    ["fr", "vers 15h", window(870, 930)],
    ["fr", "le 12 novembre", d("2026-11-12")],
    ["fr", "12 novembre à 14h", at("2026-11-12", 840)],
    ["fr", "jeudi matin", d("2026-11-05", ...MORNING)],
    ["fr", "vendredi après-midi", d("2026-11-06", ...AFTERNOON)],
    ["fr", "lundi ou mardi", range("2026-11-09", "2026-11-10", undefined, undefined, [1, 2])],
    ["fr", "à midi", time(720)],
    ["fr", "demain à midi", at("2026-11-05", 720)],
    ["fr", "15 heures", time(900)],
    ["fr", "10 heures 30", time(630)],
    ["fr", "3h et demi", time(930)],

    // ------------------------------------------------------------------------------------------------------------ Spanish
    ["es", "mañana", d("2026-11-05")],
    ["es", "mañana por la mañana", d("2026-11-05", ...MORNING)],
    ["es", "mañana por la tarde", d("2026-11-05", ...AFTERNOON)],
    ["es", "mañana por la noche", d("2026-11-05", ...EVENING)],
    ["es", "pasado mañana", d("2026-11-06")],
    ["es", "hoy", d("2026-11-04")],
    ["es", "esta tarde", d("2026-11-04", ...AFTERNOON)],
    ["es", "el martes", d("2026-11-10")],
    ["es", "el jueves", d("2026-11-05")],
    ["es", "el miércoles", amb("weekday_is_today")],
    ["es", "el martes que viene", d("2026-11-10")],
    ["es", "el jueves que viene", amb("next_weekday_this_week")],
    ["es", "el lunes que viene", d("2026-11-09")],
    ["es", "la semana que viene", range("2026-11-09", "2026-11-15")],
    ["es", "esta semana", range("2026-11-04", "2026-11-08")],
    ["es", "el mes que viene", range("2026-12-01", "2026-12-31")],
    ["es", "dentro de dos semanas", d("2026-11-18")],
    ["es", "en 3 días", d("2026-11-07")],
    ["es", "mañana a las 3", at("2026-11-05", 900)],
    ["es", "mañana a las 15:00", at("2026-11-05", 900)],
    ["es", "mañana a las 10", at("2026-11-05", 600)],
    ["es", "el jueves a las 4 de la tarde", at("2026-11-05", 960)],
    ["es", "entre las 2 y las 4", window(840, 960)],
    ["es", "después de las 3", window(900, 1200)],
    ["es", "antes de las 11", window(480, 660)],
    ["es", "a las tres y media", time(930)],
    ["es", "el 12 de noviembre", d("2026-11-12")],
    ["es", "12 de noviembre a las 10", at("2026-11-12", 600)],
    ["es", "lunes o martes", range("2026-11-09", "2026-11-10", undefined, undefined, [1, 2])],
    ["es", "al mediodía", time(720)],
    ["es", "jueves por la mañana", d("2026-11-05", ...MORNING)],
    ["es", "viernes por la tarde", d("2026-11-06", ...AFTERNOON)],
    ["es", "hoy a las 5", at("2026-11-04", 1020)],

    // ------------------------------------------------------------------------------------------------------------ Dutch
    ["nl", "morgen", d("2026-11-05")],
    ["nl", "morgenochtend", d("2026-11-05", ...MORNING)],
    ["nl", "morgenmiddag", d("2026-11-05", ...AFTERNOON)],
    ["nl", "morgenavond", d("2026-11-05", ...EVENING)],
    ["nl", "overmorgen", d("2026-11-06")],
    ["nl", "vandaag", d("2026-11-04")],
    ["nl", "vanavond", d("2026-11-04", ...EVENING)],
    ["nl", "dinsdag", d("2026-11-10")],
    ["nl", "donderdag", d("2026-11-05")],
    ["nl", "woensdag", amb("weekday_is_today")],
    ["nl", "volgende week", range("2026-11-09", "2026-11-15")],
    ["nl", "volgende dinsdag", d("2026-11-10")],
    ["nl", "volgende donderdag", amb("next_weekday_this_week")],
    ["nl", "aanstaande maandag", d("2026-11-09")],
    ["nl", "deze week", range("2026-11-04", "2026-11-08")],
    ["nl", "volgende maand", range("2026-12-01", "2026-12-31")],
    ["nl", "over twee weken", d("2026-11-18")],
    ["nl", "over 3 dagen", d("2026-11-07")],
    ["nl", "morgen om 15 uur", at("2026-11-05", 900)],
    ["nl", "morgen om 3 uur", at("2026-11-05", 900)],
    ["nl", "donderdag om 10 uur", at("2026-11-05", 600)],
    ["nl", "tussen 14 en 16 uur", window(840, 960)],
    ["nl", "na 15 uur", window(900, 1200)],
    ["nl", "voor 12 uur", window(480, 720)],
    ["nl", "half vier", time(930)],
    ["nl", "kwart over drie", time(915)],
    ["nl", "kwart voor vier", time(945)],
    ["nl", "12 november", d("2026-11-12")],
    ["nl", "dinsdag of donderdag", range("2026-11-05", "2026-11-10", undefined, undefined, [2, 4])],
    ["nl", "donderdag 's ochtends", d("2026-11-05", ...MORNING)],

    // ------------------------------------------------------------------------------------------------------------ Portuguese
    ["pt", "amanhã", d("2026-11-05")],
    ["pt", "amanhã de manhã", d("2026-11-05", ...MORNING)],
    ["pt", "amanhã à tarde", d("2026-11-05", ...AFTERNOON)],
    ["pt", "amanhã à noite", d("2026-11-05", ...EVENING)],
    ["pt", "depois de amanhã", d("2026-11-06")],
    ["pt", "hoje", d("2026-11-04")],
    ["pt", "hoje à noite", d("2026-11-04", ...EVENING)],
    ["pt", "terça", d("2026-11-10")],
    ["pt", "quinta-feira", d("2026-11-05")],
    ["pt", "quarta", amb("weekday_is_today")],
    ["pt", "segunda", d("2026-11-09")],
    ["pt", "terça que vem", d("2026-11-10")],
    ["pt", "quinta que vem", amb("next_weekday_this_week")],
    ["pt", "próxima segunda", d("2026-11-09")],
    ["pt", "semana que vem", range("2026-11-09", "2026-11-15")],
    ["pt", "esta semana", range("2026-11-04", "2026-11-08")],
    ["pt", "mês que vem", range("2026-12-01", "2026-12-31")],
    ["pt", "daqui a duas semanas", d("2026-11-18")],
    ["pt", "em 3 dias", d("2026-11-07")],
    ["pt", "amanhã às 15h", at("2026-11-05", 900)],
    ["pt", "amanhã às 10", at("2026-11-05", 600)],
    ["pt", "quinta às 14h30", at("2026-11-05", 870)],
    ["pt", "entre 14h e 16h", window(840, 960)],
    ["pt", "depois das 15h", window(900, 1200)],
    ["pt", "antes das 11", window(480, 660)],
    ["pt", "12 de novembro", d("2026-11-12")],
    ["pt", "meio-dia", time(720)],
    ["pt", "amanhã ao meio-dia", at("2026-11-05", 720)],
    ["pt", "terça ou quinta", range("2026-11-05", "2026-11-10", undefined, undefined, [2, 4])],
    ["pt", "às 3 da tarde", time(900)],

    // ------------------------------------------------------------------------------------------------------------ Italian
    ["it", "domani", d("2026-11-05")],
    ["it", "domani mattina", d("2026-11-05", ...MORNING)],
    ["it", "domani pomeriggio", d("2026-11-05", ...AFTERNOON)],
    ["it", "domani sera", d("2026-11-05", ...EVENING)],
    ["it", "dopodomani", d("2026-11-06")],
    ["it", "oggi", d("2026-11-04")],
    ["it", "stasera", d("2026-11-04", ...EVENING)],
    ["it", "martedì", d("2026-11-10")],
    ["it", "giovedì", d("2026-11-05")],
    ["it", "mercoledì", amb("weekday_is_today")],
    ["it", "martedì prossimo", d("2026-11-10")],
    ["it", "giovedì prossimo", amb("next_weekday_this_week")],
    ["it", "lunedì prossimo", d("2026-11-09")],
    ["it", "la settimana prossima", range("2026-11-09", "2026-11-15")],
    ["it", "questa settimana", range("2026-11-04", "2026-11-08")],
    ["it", "il mese prossimo", range("2026-12-01", "2026-12-31")],
    ["it", "tra due settimane", d("2026-11-18")],
    ["it", "fra 3 giorni", d("2026-11-07")],
    ["it", "domani alle 15", at("2026-11-05", 900)],
    ["it", "domani alle 10:30", at("2026-11-05", 630)],
    ["it", "giovedì alle 16", at("2026-11-05", 960)],
    ["it", "tra le 14 e le 16", window(840, 960)],
    ["it", "dopo le 15", window(900, 1200)],
    ["it", "prima delle 11", window(480, 660)],
    ["it", "12 novembre", d("2026-11-12")],
    ["it", "il 12 novembre alle 10", at("2026-11-12", 600)],
    ["it", "mezzogiorno", time(720)],
    ["it", "lunedì o martedì", range("2026-11-09", "2026-11-10", undefined, undefined, [1, 2])],
    ["it", "alle 3 e mezza", time(930)],
    ["it", "alle 3 del pomeriggio", time(900)],
];

function summarise(text: string, lang: string) {
    const r = resolveDatePhrase(text, { now: NOW, tz: TZ, language: lang });
    if (r.status === "none") return "none";
    if (r.status === "ambiguous") return { amb: r.reason };
    const c = r.constraint;
    return { s: c.startDate, e: c.endDate, f: c.timeFrom, t: c.timeTo, x: c.exact, wd: c.weekdays, z: c.explicitZone ? c.tz : undefined };
}

describe("natural language dates: phrase table", () => {
    it("has more than 300 phrases and en and de are covered in depth", () => {
        expect(TABLE.length).toBeGreaterThan(300);
        expect(TABLE.filter((r) => r[0] === "en").length).toBeGreaterThan(120);
        expect(TABLE.filter((r) => r[0] === "de").length).toBeGreaterThan(90);
        for (const lang of ["fr", "es", "nl", "pt", "it"]) expect(TABLE.filter((r) => r[0] === lang).length).toBeGreaterThanOrEqual(28);
    });

    for (const [lang, phrase, expected] of TABLE) {
        it(`[${lang}] ${phrase}`, () => {
            const got: any = summarise(phrase, lang);
            if (expected === "none") return expect(got).toBe("none");
            if ("amb" in expected) return expect(got).toEqual({ amb: expected.amb });
            expect(typeof got).toBe("object");
            expect(got.amb).toBeUndefined();
            for (const key of Object.keys(expected) as (keyof typeof expected)[]) expect(got[key], `${String(key)} of "${phrase}"`).toEqual((expected as any)[key]);
        });
    }

    it("reads the same phrase without a language hint", () => {
        for (const [lang, phrase, expected] of TABLE.filter((_, i) => i % 5 === 0)) {
            if (expected === "none" || "amb" in expected) continue;
            const r = resolveDatePhrase(phrase, { now: NOW, tz: TZ });
            expect(r.status, `${lang}: ${phrase}`).toBe("ok");
            if (r.status === "ok") expect(r.constraint.startDate, `${lang}: ${phrase}`).toEqual((expected as any).s ?? null);
        }
    });
});

describe("natural language dates: constraints become real windows (DST safe)", () => {
    const resolve = (text: string, now: number, tz: string) => {
        const r = resolveDatePhrase(text, { now, tz });
        if (r.status !== "ok") throw new Error(`not resolved: ${text} ${JSON.stringify(r)}`);
        return r.constraint;
    };

    it("tomorrow 3pm on the day Europe/Berlin springs forward is 15:00 CEST", () => {
        const now = Date.parse("2027-03-27T10:00:00Z"); // Saturday, the clocks change on Sunday 28 March
        const w = constraintToWindows(resolve("tomorrow at 3pm", now, TZ), now);
        expect(w).toEqual([[Date.parse("2027-03-28T13:00:00Z"), Date.parse("2027-03-28T13:01:00Z")]]);
    });
    it("a wall time inside the spring-forward gap has no instant", () => {
        const now = Date.parse("2027-03-27T10:00:00Z");
        const c = resolve("tomorrow at 02:30", now, TZ);
        expect(constraintToWindows(c, now)).toEqual([]);
        expect(constraintAllows(c, Date.parse("2027-03-28T01:30:00Z"), now)).toBe(false);
    });
    it("tomorrow afternoon across the fall-back day covers 13:00 to 17:00 CET", () => {
        const now = Date.parse("2026-10-24T10:00:00Z"); // Saturday, clocks go back on Sunday 25 October
        const w = constraintToWindows(resolve("tomorrow afternoon", now, TZ), now);
        expect(w).toEqual([[Date.parse("2026-10-25T12:00:00Z"), Date.parse("2026-10-25T16:00:00Z")]]);
    });
    it("the day before and the day after the change keep the same wall time", () => {
        const before = Date.parse("2027-03-26T10:00:00Z");
        expect(constraintToWindows(resolve("Saturday at 3pm", before, TZ), before)[0]![0]).toBe(Date.parse("2027-03-27T14:00:00Z")); // CET
        expect(constraintToWindows(resolve("Monday at 3pm", before, TZ), before)[0]![0]).toBe(Date.parse("2027-03-29T13:00:00Z")); // CEST
    });
    it("southern hemisphere: Sydney moves to daylight time on the first Sunday of October", () => {
        const now = Date.parse("2026-10-03T00:00:00Z"); // Saturday 11:00 AEST
        const w = constraintToWindows(resolve("Sunday at 3pm", now, "Australia/Sydney"), now);
        expect(w[0]![0]).toBe(Date.parse("2026-10-04T04:00:00Z")); // 15:00 AEDT = UTC+11
    });
    it("a half hour zone: Kolkata 3pm is 09:30Z", () => {
        const now = Date.parse("2026-11-04T04:00:00Z");
        const w = constraintToWindows(resolve("tomorrow at 3pm", now, "Asia/Kolkata"), now);
        expect(w[0]![0]).toBe(Date.parse("2026-11-05T09:30:00Z"));
    });
    it("a zone the lead states wins over the zone we guessed", () => {
        const c = resolve("tomorrow at 3pm CET", NOW, "America/New_York");
        expect(c.tz).toBe("Europe/Berlin");
        expect(c.explicitZone).toBe(true);
        expect(constraintToWindows(c, NOW)[0]![0]).toBe(Date.parse("2026-11-05T14:00:00Z"));
    });
    it("CET is read as the named zone, so summer time still lands on the wall clock", () => {
        const now = Date.parse("2027-06-01T08:00:00Z");
        const c = resolve("tomorrow at 3pm CET", now, "America/New_York");
        expect(constraintToWindows(c, now)[0]![0]).toBe(Date.parse("2027-06-02T13:00:00Z")); // CEST
    });
    it("a weekday filter is applied day by day", () => {
        const c = resolve("Tuesday or Thursday", NOW, TZ);
        const days = constraintToWindows(c, NOW).map(([a]) => localDateOf(a, TZ));
        expect(days).toEqual(["2026-11-05", "2026-11-10"]);
    });
    it("a window that already started is clipped to now", () => {
        const c = resolve("today", NOW, TZ);
        const w = constraintToWindows(c, NOW);
        expect(w[0]![0]).toBe(NOW);
    });
    it("exact times match to the minute only", () => {
        const c = resolve("Thursday at 3pm", NOW, TZ);
        expect(constraintAllows(c, Date.parse("2026-11-05T14:00:00Z"), NOW)).toBe(true);
        expect(constraintAllows(c, Date.parse("2026-11-05T14:30:00Z"), NOW)).toBe(false);
        expect(constraintAllows(c, Date.parse("2026-11-06T14:00:00Z"), NOW)).toBe(false);
    });
});

describe("flexible and refusal phrases", () => {
    it.each([
        ["whenever works for you", true], ["any time next week", true], ["I am flexible", true], ["Sie entscheiden", true], ["n'importe quand", true], ["cuando quieras", true],
        ["wanneer het jou uitkomt", true], ["quando quiser", true], ["quando vuoi", true], ["Tuesday at 3", false], ["tomorrow", false],
    ])("isFlexible(%s) is %s", (text, expected) => expect(isFlexible(text as string)).toBe(expected));
    it.each([
        ["none of those work", true], ["those don't work for me", true], ["can you offer other times?", true], ["keiner davon passt", true], ["aucun ne convient", true], ["ninguno me viene bien", true],
        ["geen van beide past", true], ["nenhum funciona", true], ["nessuno va bene", true], ["the first one works", false], ["Tuesday at 3", false],
    ])("saysNoneWork(%s) is %s", (text, expected) => expect(saysNoneWork(text as string)).toBe(expected));
});

describe("choosing among offered slots", () => {
    // Tue 10 Nov 09:30, Wed 11 Nov 14:00, Thu 12 Nov 10:00 (Berlin)
    const slots = [{ starts_at: "2026-11-10T08:30:00Z" }, { starts_at: "2026-11-11T13:00:00Z" }, { starts_at: "2026-11-12T09:00:00Z" }];
    const pick = (text: string, language?: string) => matchOfferedSlot(text, slots, { now: NOW, tz: TZ, language });
    const one = (index: number) => expect.objectContaining({ kind: "one", index });

    it.each([
        ["the first one", 0], ["first", 0], ["option 2", 1], ["the second", 1], ["2nd please", 1], ["the last one", 2], ["third", 2], ["number 3", 2],
        ["Tuesday works", 0], ["Tue works for me", 0], ["Wednesday", 1], ["Thursday is good", 2], ["Thursday at 10", 2], ["9:30", 0], ["09:30 please", 0], ["Tuesday at 9:30", 0],
        ["the 2pm one", 1], ["14:00", 1], ["at 2", 1], ["the earlier one", 0], ["the later one", 2], ["the one on the 12th", 2], ["on the 11th", 1],
        ["die erste", 0], ["den zweiten bitte", 1], ["Dienstag passt", 0], ["Mittwoch um 14 Uhr", 1], ["Donnerstag", 2], ["le premier", 0], ["le deuxième", 1], ["mercredi", 1],
        ["el primero", 0], ["el martes", 0], ["jueves", 2], ["de eerste", 0], ["woensdag", 1], ["o primeiro", 0], ["quinta", 2], ["il primo", 0], ["giovedì", 2], ["la seconda", 1],
    ])("%s picks slot %i", (text, index) => {
        expect(pick(text as string)).toEqual(one(index as number));
    });
    it("a weekday that two slots share is ambiguous", () => {
        const twice = [{ starts_at: "2026-11-10T08:30:00Z" }, { starts_at: "2026-11-10T13:00:00Z" }, { starts_at: "2026-11-12T09:00:00Z" }];
        expect(matchOfferedSlot("Tuesday", twice, { now: NOW, tz: TZ })).toEqual({ kind: "ambiguous", indexes: [0, 1] });
        expect(matchOfferedSlot("Tuesday at 2pm", twice, { now: NOW, tz: TZ })).toEqual(expect.objectContaining({ kind: "one", index: 1 }));
    });
    it("refusals and unrelated text do not pick a slot", () => {
        expect(pick("none of those work")).toEqual({ kind: "none_work" });
        expect(pick("keiner davon passt")).toEqual({ kind: "none_work" });
        expect(pick("what is the agenda?")).toEqual({ kind: "no_match" });
        expect(pick("Friday")).toEqual({ kind: "no_match" });
        expect(pick("how about 4pm on Wednesday")).toEqual({ kind: "no_match" });
    });
    it("no slots offered means no match", () => {
        expect(matchOfferedSlot("the first one", [], { now: NOW, tz: TZ })).toEqual({ kind: "no_match" });
    });
});

describe("the lead's zone", () => {
    it.each([
        ["Berlin, Germany", "Europe/Berlin"], ["Greater Munich Area", "Europe/Berlin"], ["London, England, United Kingdom", "Europe/London"], ["Paris, Île-de-France, France", "Europe/Paris"],
        ["Madrid, Spain", "Europe/Madrid"], ["Amsterdam, Netherlands", "Europe/Amsterdam"], ["São Paulo, Brazil", "America/Sao_Paulo"], ["Milan, Italy", "Europe/Rome"], ["Lisbon, Portugal", "Europe/Lisbon"],
        ["San Francisco, California, United States", "America/Los_Angeles"], ["New York, NY", "America/New_York"], ["Austin, TX", "America/Chicago"], ["Mumbai, India", "Asia/Kolkata"], ["Sydney, Australia", "Australia/Sydney"],
        ["Germany", "Europe/Berlin"], ["Switzerland", "Europe/Zurich"],
    ])("%s is %s", (location, zone) => expect(zoneFromLocation(location as string)).toBe(zone));
    it("a location with several zones or none gives null, never a guess", () => {
        expect(zoneFromLocation("United States")).toBeNull();
        expect(zoneFromLocation("Remote")).toBeNull();
        expect(zoneFromLocation("")).toBeNull();
        expect(zoneFromLocation(null)).toBeNull();
    });
    it("a zone stated in a message", () => {
        expect(zoneFromText("3pm CET works", "America/New_York", NOW)).toBe("Europe/Berlin");
        expect(zoneFromText("I am in Madrid", "America/New_York", NOW)).toBe("Europe/Madrid");
        expect(zoneFromText("Tuesday works", "America/New_York", NOW)).toBeNull();
    });
});
