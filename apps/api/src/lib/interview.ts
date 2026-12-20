/**
 * Interview mode ("Set me up", migration 71): the steps and questions, the validation of what a person writes, and the pure part of what finishing makes.
 *
 * Answers are plain text the person wrote. They are never secrets: a text that looks like a key, a token or a password is refused with the reason, so it is
 * never stored. Finishing makes PROPOSALS only (a draft SOP doc that only Pluto may read, fields for the Business Profile review, a starter plan and a
 * Brain check); nothing is applied. Every proposed field cites the person's own answer, which sits verbatim in the draft SOP, as its source.
 */
import { VOICE_TONES } from "./content-automation-schema.js";
import { PROFILE_LIMITS, normalizeList } from "./business-profile.js";

export const INTERVIEW_STEPS = ["company", "audience", "selling", "red_lines", "voice", "meetings"] as const;
export type InterviewStep = (typeof INTERVIEW_STEPS)[number];

export type Question = { key: string; label: string; hint: string; kind: "short" | "long" | "list" | "select"; max: number; options?: { value: string; label: string }[]; required?: boolean };
export type StepSpec = { key: InterviewStep; title: string; intro: string; questions: Question[] };

export const INTERVIEW: StepSpec[] = [
    {
        key: "company", title: "Company and offer", intro: "What you do and what you sell, in your own words.",
        questions: [
            { key: "what_we_do", label: "What does your company do?", hint: "One or two sentences a stranger would understand.", kind: "long", max: 800, required: true },
            { key: "what_we_sell", label: "What do you sell?", hint: "The product or service, and the outcome it gives.", kind: "long", max: 800, required: true },
            { key: "proof", label: "What proof do you have?", hint: "Customers, results, numbers. One per line.", kind: "list", max: 600 },
        ],
    },
    {
        key: "audience", title: "Who you sell to", intro: "The people you want to reach, and who you do not.",
        questions: [
            { key: "segment_name", label: "Name this audience", hint: "For example Heads of recruiting in Germany.", kind: "short", max: 100, required: true },
            { key: "titles", label: "Job titles", hint: "Separate with commas or new lines.", kind: "list", max: 400, required: true },
            { key: "industries", label: "Industries", hint: "Separate with commas or new lines.", kind: "list", max: 400 },
            { key: "company_sizes", label: "Company sizes", hint: "For example 50 to 200 employees.", kind: "list", max: 200 },
            { key: "regions", label: "Regions", hint: "Countries or cities.", kind: "list", max: 300 },
            { key: "pains", label: "What problems do they have?", hint: "One per line.", kind: "list", max: 800 },
            { key: "exclusions", label: "Who should we not contact?", hint: "Titles, industries or companies to leave out.", kind: "list", max: 400 },
        ],
    },
    {
        key: "selling", title: "How you sell", intro: "Your process, and what happens once a meeting is booked.",
        questions: [
            { key: "how_we_sell", label: "How do you sell?", hint: "The steps from first message to a deal.", kind: "long", max: 1000, required: true },
            { key: "after_meeting", label: "What happens after a meeting is booked?", hint: "Preparation, reminders, who joins.", kind: "long", max: 800 },
            { key: "meeting_outcomes", label: "What does a good meeting and a bad one look like?", hint: "And what you do next in each case.", kind: "long", max: 800 },
        ],
    },
    {
        key: "red_lines", title: "Red lines and tone", intro: "What the AI must never say, and how it should sound.",
        questions: [
            { key: "never_words", label: "Words or phrases never to use", hint: "One per line.", kind: "list", max: 600 },
            { key: "never_claims", label: "Claims you cannot make", hint: "For example guaranteed results. One per line.", kind: "list", max: 600 },
            { key: "never_topics", label: "Topics never to discuss", hint: "For example pricing in chat, competitors by name.", kind: "list", max: 600 },
            { key: "tone", label: "Tone", hint: "How should messages sound?", kind: "select", max: 20, options: VOICE_TONES.map((t) => ({ value: t, label: t.charAt(0).toUpperCase() + t.slice(1) })) },
        ],
    },
    {
        key: "voice", title: "Your voice", intro: "Paste one or two things you wrote yourself, such as a LinkedIn post or a message. It stays plain text.",
        questions: [
            { key: "sample_1", label: "A sample of your writing", hint: "A post or message in your own voice.", kind: "long", max: 1000 },
            { key: "sample_2", label: "Another sample (optional)", hint: "A different kind of text if you have one.", kind: "long", max: 1000 },
        ],
    },
    {
        key: "meetings", title: "Meeting preferences", intro: "How long a first call is and when you take calls.",
        questions: [
            { key: "meeting_name", label: "Name of the first meeting", hint: "For example Intro call.", kind: "short", max: 100 },
            { key: "meeting_length", label: "Length in minutes", hint: "A number from 5 to 480.", kind: "short", max: 3 },
            { key: "meeting_days", label: "Days and times you take calls", hint: "For example Tuesday to Thursday, 10:00 to 16:00 Berlin time.", kind: "short", max: 200 },
            { key: "meeting_where", label: "Where the call happens", hint: "Video link, phone or in person.", kind: "select", max: 20, options: [{ value: "meet", label: "Video call" }, { value: "phone", label: "Phone" }, { value: "in_person", label: "In person" }] },
        ],
    },
];

export const STEP_ORDER: Record<InterviewStep, number> = Object.fromEntries(INTERVIEW_STEPS.map((s, i) => [s, i])) as Record<InterviewStep, number>;
export const questionOf = (step: InterviewStep, key: string) => INTERVIEW.find((s) => s.key === step)?.questions.find((q) => q.key === key);

export type Answers = Partial<Record<InterviewStep, Record<string, string>>>;
export type Violation = { field: string; message: string };

/** Text that looks like a secret: a provider key, a bearer token, a password assignment, a private key block or a long unbroken token. */
export function looksLikeSecret(text: string): boolean {
    const t = String(text ?? "");
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(t)) return true;
    if (/\b(sk|pk|rk|gsk|xox[abp]|ghp|gho|AKIA)[-_][A-Za-z0-9_-]{16,}/.test(t) || /\bAKIA[0-9A-Z]{16}\b/.test(t)) return true;
    if (/\b(bearer|authorization)\s*[:=]?\s*[A-Za-z0-9._-]{20,}/i.test(t)) return true;
    if (/\b(password|passwd|pwd|secret|api[_ -]?key|token)\s*(is|[:=])\s*\S{6,}/i.test(t)) return true;
    if (/\b[A-Za-z0-9+/_-]{40,}={0,2}\b/.test(t) && !/\s/.test(t.match(/\b[A-Za-z0-9+/_-]{40,}={0,2}\b/)![0])) return true;
    return false;
}

export function checkAnswer(step: unknown, key: unknown, value: unknown): { ok: true; step: InterviewStep; key: string; value: string } | { ok: false; violations: Violation[] } {
    if (typeof step !== "string" || !(INTERVIEW_STEPS as readonly string[]).includes(step)) return { ok: false, violations: [{ field: "step", message: `step is one of ${INTERVIEW_STEPS.join(", ")}` }] };
    const q = typeof key === "string" ? questionOf(step as InterviewStep, key) : undefined;
    if (!q) return { ok: false, violations: [{ field: "key", message: "That question does not exist in this step" }] };
    if (typeof value !== "string") return { ok: false, violations: [{ field: "value", message: "The answer is plain text" }] };
    const v = value.replace(/\r\n/g, "\n").trim();
    if (v.length > q.max) return { ok: false, violations: [{ field: "value", message: `${q.label} can be at most ${q.max} characters` }] };
    if (q.kind === "select" && v !== "" && !(q.options ?? []).some((o) => o.value === v)) return { ok: false, violations: [{ field: "value", message: `Pick one of: ${(q.options ?? []).map((o) => o.value).join(", ")}` }] };
    if (q.key === "meeting_length" && v !== "" && !(/^\d{1,3}$/.test(v) && Number(v) >= 5 && Number(v) <= 480)) return { ok: false, violations: [{ field: "value", message: "Length is a whole number of minutes from 5 to 480" }] };
    if (looksLikeSecret(v)) return { ok: false, violations: [{ field: "value", message: "That looks like a password, key or token. Interview answers are stored as plain text, so leave secrets out." }] };
    return { ok: true, step: step as InterviewStep, key: q.key, value: v };
}

export const answerOf = (a: Answers, step: InterviewStep, key: string): string => (a[step]?.[key] ?? "").trim();
export const hasAnyAnswer = (a: Answers) => INTERVIEW_STEPS.some((s) => Object.values(a[s] ?? {}).some((v) => String(v).trim()));
export const missingRequired = (a: Answers, skipped: string[] = []): { step: InterviewStep; key: string; label: string }[] =>
    INTERVIEW.flatMap((s) => (skipped.includes(s.key) ? [] : s.questions.filter((q) => q.required && !answerOf(a, s.key, q.key)).map((q) => ({ step: s.key, key: q.key, label: q.label }))));

// ---- what finishing makes -----------------------------------------------------------------------------------------------------------

const lines = (s: string) => normalizeList(s, PROFILE_LIMITS.list_items, PROFILE_LIMITS.list_item_length);
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** A list answer as one line ("Berlin; Munich"): the same text goes in the draft SOP and in the quote, so the quote is found word for word. */
export const listText = (answer: string) => lines(answer).join("; ");
const valueText = (q: Question, v: string) => (q.kind === "list" ? listText(v) : oneLine(v));

/** The draft SOP: every answer verbatim under its question, so each proposal can quote the person's own words. */
export function sopMarkdown(a: Answers, skipped: string[] = []): string {
    const out: string[] = ["# Company SOP (draft from your interview)", "", "This is a draft Pluto wrote from your own answers. Edit it, then choose which AI jobs may read it."];
    for (const s of INTERVIEW) {
        if (skipped.includes(s.key)) continue;
        const rows = s.questions.map((q) => ({ q, v: valueText(q, answerOf(a, s.key, q.key)) })).filter((r) => r.v);
        if (rows.length === 0) continue;
        out.push("", `## ${s.title}`);
        for (const { q, v } of rows) out.push("", `**${q.label}**`, "", v);
    }
    return out.join("\n");
}

/** A short exact piece of the draft SOP: the question and the start of the answer under it. It is the source quote of a proposed field. */
export const quoteOf = (label: string, answer: string, max = 200): string => {
    const t = oneLine(answer);
    let body = t;
    if (t.length > max) {
        const cut = t.slice(0, max);
        const at = cut.lastIndexOf(" ");
        body = (at > 60 ? cut.slice(0, at) : cut).trim();
    }
    return `${oneLine(label)} ${body}`;
};

export type FillRaw = { section: "company" | "how_we_sell" | "segments" | "voice" | "red_lines"; segment_name?: string | null; field: string; value: string | string[]; confidence: "high" | "medium" | "low"; sources: { doc: string; chunk: number; quote: string }[] };

/** The Business Profile fields the answers support, shaped like the model's output so the existing review flow (quotes verified, diff, accept or dismiss) takes them. */
export function fillFieldsFromAnswers(a: Answers, skipped: string[] = [], docLabel = "D1"): FillRaw[] {
    const out: FillRaw[] = [];
    const skip = (s: InterviewStep) => skipped.includes(s);
    const add = (section: FillRaw["section"], step: InterviewStep, key: string, field: string, kind: "text" | "list", seg?: string, valueOverride?: string) => {
        const q = questionOf(step, key)!;
        const answer = answerOf(a, step, key);
        if (!answer) return;
        const shown = valueText(q, answer);
        const value: string | string[] = kind === "list" ? lines(answer) : valueOverride ?? oneLine(answer);
        if (Array.isArray(value) && value.length === 0) return;
        out.push({ section, field, segment_name: seg ?? null, value, confidence: "high", sources: [{ doc: docLabel, chunk: 0, quote: quoteOf(q.label, shown) }] });
    };
    if (!skip("company")) {
        add("company", "company", "what_we_do", "what_we_do", "text");
        add("company", "company", "what_we_sell", "what_we_sell", "text");
        add("company", "company", "proof", "proof_points", "list");
    }
    if (!skip("audience")) {
        const seg = answerOf(a, "audience", "segment_name") || "Primary audience";
        for (const k of ["titles", "industries", "company_sizes", "regions", "pains", "exclusions"]) add("segments", "audience", k, k, "list", seg);
    }
    if (!skip("selling")) add("how_we_sell", "selling", "how_we_sell", "how_we_sell", "text");
    if (!skip("red_lines")) {
        add("red_lines", "red_lines", "never_words", "forbidden_words", "list");
        add("red_lines", "red_lines", "never_claims", "forbidden_claims", "list");
        add("red_lines", "red_lines", "never_topics", "forbidden_topics", "list");
        const tone = answerOf(a, "red_lines", "tone");
        if (tone && VOICE_TONES.includes(tone)) out.push({ section: "voice", field: "tone", value: tone, confidence: "high", sources: [{ doc: docLabel, chunk: 0, quote: quoteOf("Tone", tone) }] });
    }
    if (!skip("voice")) {
        const key = answerOf(a, "voice", "sample_1") ? "sample_1" : "sample_2";
        const sample = answerOf(a, "voice", key);
        if (sample) out.push({ section: "voice", field: "voice_prompt", value: `Write like this sample from the owner: "${oneLine(sample).slice(0, 400)}"`, confidence: "medium", sources: [{ doc: docLabel, chunk: 0, quote: quoteOf(questionOf("voice", key)!.label, sample) }] });
    }
    return out;
}

/** The audience of the starter plan: LinkedIn search keywords from the titles (and industries), never invented. */
export function audienceFromAnswers(a: Answers): { name: string; titles: string[]; industries: string[]; regions: string[] } | null {
    const titles = lines(answerOf(a, "audience", "titles"));
    if (titles.length === 0) return null;
    return { name: answerOf(a, "audience", "segment_name") || "Primary audience", titles, industries: lines(answerOf(a, "audience", "industries")), regions: lines(answerOf(a, "audience", "regions")) };
}

/** Plain placeholder wording for the starter campaign, built from the person's answers only. They edit it before they press Start. */
export function starterMessages(a: Answers): { connection_note: string; follow_ups: { message: string; delay_days: number }[] } {
    const what = oneLine(answerOf(a, "company", "what_we_do")).split(/(?<=[.!?])\s/)[0] ?? "";
    const note = `Hi {{first_name}}, I work with ${lines(answerOf(a, "audience", "titles"))[0] ? "people like you" : "teams like yours"}. ${what}`.replace(/\s+/g, " ").trim();
    const clipNote = note.length > 280 ? `${note.slice(0, 277).trimEnd()}...` : note;
    const sell = oneLine(answerOf(a, "company", "what_we_sell")).split(/(?<=[.!?])\s/)[0] ?? "";
    return {
        connection_note: clipNote,
        follow_ups: [
            { message: `Thanks for connecting, {{first_name}}. ${sell} Would a short call be useful?`.replace(/\s+/g, " ").trim(), delay_days: 3 },
            { message: "Hi {{first_name}}, a quick follow-up in case my last message got buried. Happy to share how it works if it is relevant.", delay_days: 5 },
        ],
    };
}

export function meetingFromAnswers(a: Answers): { name: string; duration_min: number; location_kind: "meet" | "phone" | "in_person" } | null {
    const len = Number(answerOf(a, "meetings", "meeting_length"));
    if (!Number.isInteger(len) || len < 5 || len > 480) return null;
    const where = answerOf(a, "meetings", "meeting_where");
    return { name: answerOf(a, "meetings", "meeting_name") || "Intro call", duration_min: len, location_kind: where === "phone" ? "phone" : where === "in_person" ? "in_person" : "meet" };
}
