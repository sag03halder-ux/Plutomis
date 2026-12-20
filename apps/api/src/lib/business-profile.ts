/**
 * The shared Business Profile (migration 67): shapes, validation and the pure rules every consumer shares. No database and no network in this
 * file, so every rule is table-testable.
 *
 *   - zod schemas with limits for each section, segment and voice (the routes, the agent tool and the Content Automation write-through all use them)
 *   - normalisers (lists are trimmed, de-duplicated case-insensitively and capped)
 *   - segment fit: deterministic matching of a lead's title and industry against the ICP segments (reply bot, booking bot)
 *   - red lines merged into the bot's banned topics (stricter wins: the union, never fewer)
 *   - qualification question suggestions derived from a segment
 *   - the registry of consumers ("Where this is used") and the field list each consumer reads
 *   - a readable diff between two profile states (the agent proposal card)
 */
import { z } from "zod";
import { POST_STYLES, VOICE_TONES } from "./content-automation-schema.js";

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

export const PROFILE_LIMITS = {
    text: 2000,
    summary: 1000,
    angle: 1000,
    segment_name: 120,
    list_items: 30,
    list_item_length: 200,
    proof_points: 20,
    competitors: 20,
    red_line_items: 50,
    red_line_item_length: 160,
    segments: 12,
    keywords: 300,
    keyword_length: 200,
    voice_prompt: 5000,
    voice_audience: 500,
    voice_forbidden_words: 50,
    example_posts: 10,
    note: 500,
} as const;

export const PROFILE_SECTIONS = ["company", "how_we_sell", "red_lines", "keywords"] as const;
export type ProfileSection = (typeof PROFILE_SECTIONS)[number];

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

export type RedLines = { forbidden_words: string[]; forbidden_claims: string[]; forbidden_topics: string[] };

export type ProfileCore = {
    what_we_do: string;
    what_we_sell: string;
    offer_summary: string;
    proof_points: string[];
    competitors: string[];
    how_we_sell: string;
    red_lines: RedLines;
    meetings_good_fit_only: boolean;
};

export type SegmentRow = {
    id: string;
    name: string;
    is_primary: boolean;
    summary: string;
    titles: string[];
    industries: string[];
    company_sizes: string[];
    regions: string[];
    pains: string[];
    exclusions: string[];
    angle: string;
    position: number;
};

export type VoiceRow = {
    user_id: string | null;
    voice_prompt: string;
    tone: string;
    post_style: string;
    audience: string;
    forbidden_words: string[];
    example_post_ids: string[];
};

export const emptyRedLines = (): RedLines => ({ forbidden_words: [], forbidden_claims: [], forbidden_topics: [] });

export const emptyCore = (): ProfileCore => ({
    what_we_do: "", what_we_sell: "", offer_summary: "", proof_points: [], competitors: [], how_we_sell: "", red_lines: emptyRedLines(), meetings_good_fit_only: false,
});

export const emptyVoice = (userId: string | null = null): VoiceRow => ({
    user_id: userId, voice_prompt: "", tone: "professional", post_style: "conversational", audience: "", forbidden_words: [], example_post_ids: [],
});

export const emptySegment = (name = "Primary"): Omit<SegmentRow, "id" | "position"> => ({
    name, is_primary: false, summary: "", titles: [], industries: [], company_sizes: [], regions: [], pains: [], exclusions: [], angle: "",
});

// ---------------------------------------------------------------------------
// Normalisers
// ---------------------------------------------------------------------------

const clean = (s: unknown, max: number) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/** Trim, collapse spaces, drop empties, de-duplicate case-insensitively (first casing wins), cap count and length. */
export function normalizeList(input: unknown, maxItems: number = PROFILE_LIMITS.list_items, maxLength: number = PROFILE_LIMITS.list_item_length): string[] {
    const raw = Array.isArray(input) ? input : typeof input === "string" ? input.split(/[\n,;]/) : [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of raw) {
        const v = clean(item, maxLength);
        if (!v || seen.has(v.toLowerCase())) continue;
        seen.add(v.toLowerCase());
        out.push(v);
        if (out.length >= maxItems) break;
    }
    return out;
}

export const normalizeRedLines = (v: Partial<RedLines> | null | undefined): RedLines => ({
    forbidden_words: normalizeList(v?.forbidden_words, PROFILE_LIMITS.red_line_items, PROFILE_LIMITS.red_line_item_length),
    forbidden_claims: normalizeList(v?.forbidden_claims, PROFILE_LIMITS.red_line_items, PROFILE_LIMITS.red_line_item_length),
    forbidden_topics: normalizeList(v?.forbidden_topics, PROFILE_LIMITS.red_line_items, PROFILE_LIMITS.red_line_item_length),
});

/** The legacy brand voice stores its avoid list as one comma separated string. */
export const wordsToString = (words: string[]) => words.join(", ");
export const stringToWords = (s: unknown) => normalizeList(typeof s === "string" ? s : "", PROFILE_LIMITS.voice_forbidden_words, PROFILE_LIMITS.red_line_item_length);

// ---------------------------------------------------------------------------
// zod schemas (zod 3)
// ---------------------------------------------------------------------------

const text = (max: number) => z.string().trim().max(max, `must be at most ${max} characters`);
const list = (maxItems: number, maxLength: number = PROFILE_LIMITS.list_item_length) =>
    z.array(z.string().trim().max(maxLength, `each item must be at most ${maxLength} characters`)).max(maxItems, `at most ${maxItems} items`);

const revision = z.number().int().min(0).optional();

export const companySectionSchema = z
    .object({
        what_we_do: text(PROFILE_LIMITS.text),
        what_we_sell: text(PROFILE_LIMITS.text),
        offer_summary: text(PROFILE_LIMITS.text),
        proof_points: list(PROFILE_LIMITS.proof_points),
        competitors: list(PROFILE_LIMITS.competitors, 120),
    })
    .partial()
    .strict();

export const howWeSellSectionSchema = z
    .object({ how_we_sell: text(PROFILE_LIMITS.text), meetings_good_fit_only: z.boolean() })
    .partial()
    .strict();

export const redLinesSectionSchema = z
    .object({
        forbidden_words: list(PROFILE_LIMITS.red_line_items, PROFILE_LIMITS.red_line_item_length),
        forbidden_claims: list(PROFILE_LIMITS.red_line_items, PROFILE_LIMITS.red_line_item_length),
        forbidden_topics: list(PROFILE_LIMITS.red_line_items, PROFILE_LIMITS.red_line_item_length),
    })
    .partial()
    .strict();

export const keywordsSectionSchema = z
    .object({ keywords: list(PROFILE_LIMITS.keywords, PROFILE_LIMITS.keyword_length) })
    .strict();

export const SECTION_SCHEMAS = {
    company: companySectionSchema,
    how_we_sell: howWeSellSectionSchema,
    red_lines: redLinesSectionSchema,
    keywords: keywordsSectionSchema,
} as const;

export const sectionBodySchema = z.object({ revision, note: text(PROFILE_LIMITS.note).nullish(), data: z.record(z.unknown()) }).strict();

const segmentFields = {
    name: text(PROFILE_LIMITS.segment_name).min(1, "give the segment a name"),
    is_primary: z.boolean(),
    summary: text(PROFILE_LIMITS.summary),
    titles: list(PROFILE_LIMITS.list_items),
    industries: list(PROFILE_LIMITS.list_items),
    company_sizes: list(PROFILE_LIMITS.list_items, 60),
    regions: list(PROFILE_LIMITS.list_items, 80),
    pains: list(PROFILE_LIMITS.list_items, 300),
    exclusions: list(PROFILE_LIMITS.list_items),
    angle: text(PROFILE_LIMITS.angle),
};
export const segmentCreateSchema = z.object({ ...segmentFields, revision, note: text(PROFILE_LIMITS.note).nullish() }).partial({ is_primary: true, summary: true, titles: true, industries: true, company_sizes: true, regions: true, pains: true, exclusions: true, angle: true }).strict();
export const segmentUpdateSchema = z.object({ ...segmentFields, revision, note: text(PROFILE_LIMITS.note).nullish() }).partial().strict();
export const segmentReorderSchema = z.object({ ids: z.array(z.string().min(1).max(64)).min(1).max(PROFILE_LIMITS.segments), revision, note: text(PROFILE_LIMITS.note).nullish() }).strict();

export const voiceFields = {
    voice_prompt: text(PROFILE_LIMITS.voice_prompt),
    tone: z.enum(VOICE_TONES as [string, ...string[]]),
    post_style: z.enum(POST_STYLES as [string, ...string[]]),
    audience: text(PROFILE_LIMITS.voice_audience),
    forbidden_words: list(PROFILE_LIMITS.voice_forbidden_words, PROFILE_LIMITS.red_line_item_length),
    example_post_ids: z.array(z.string().min(1).max(64)).max(PROFILE_LIMITS.example_posts),
};
export const voiceBodySchema = z
    .object({ scope: z.enum(["mine", "workspace"]).default("mine"), revision, note: text(PROFILE_LIMITS.note).nullish(), ...voiceFields })
    .partial({ voice_prompt: true, tone: true, post_style: true, audience: true, forbidden_words: true, example_post_ids: true })
    .strict();

export const effectiveQuerySchema = z.object({
    for: z.enum(["content", "bot", "booking", "lead_finding"]),
    segment: z.string().min(1).max(64).optional(),
    user: z.string().min(1).max(255).optional(),
});

// ---------------------------------------------------------------------------
// Segment fit (deterministic)
// ---------------------------------------------------------------------------

export type LeadFacts = { occupation?: string | null; headline?: string | null; industry?: string | null; location?: string | null; company?: string | null };
export type FitLevel = "good" | "poor" | "unknown";
export type FitResult = {
    level: FitLevel;
    segment_id: string | null;
    segment_name: string | null;
    /** short human readable reasons ("title matches VP Sales", "industry SaaS"), shown in the sandbox and the turn inspector */
    reasons: string[];
};

/** The segment fields a consumer needs for a fit check. */
export type FitSegment = Pick<SegmentRow, "id" | "name" | "is_primary" | "summary" | "titles" | "industries" | "company_sizes" | "regions" | "pains" | "exclusions" | "angle" | "position">;

const norm = (s: unknown) => String(s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const words = (s: string) => new Set(norm(s).split(" ").filter(Boolean));

/** "vp sales" matches "VP, Sales and Marketing" (every word present) and "Head of VP Sales" (phrase). A one word pattern must be a whole word. */
function phraseMatches(pattern: string, haystack: string): boolean {
    const p = norm(pattern);
    if (!p) return false;
    const h = norm(haystack);
    if (!h) return false;
    if ((` ${h} `).includes(` ${p} `)) return true;
    const pw = p.split(" ").filter((w) => w.length > 0);
    if (pw.length < 2) return false;
    const hw = words(h);
    return pw.every((w) => hw.has(w));
}

/** Industry names are looser: "software" matches "Computer Software", "saas" matches "SaaS". */
function industryMatches(pattern: string, haystack: string): boolean {
    const p = norm(pattern);
    const h = norm(haystack);
    if (!p || !h) return false;
    return h.includes(p) || p.includes(h);
}

export function hasFitCriteria(s: Pick<FitSegment, "titles" | "industries">): boolean {
    return s.titles.length > 0 || s.industries.length > 0;
}

/**
 * Does this lead match one of the segments?
 *   excluded      an exclusion phrase appears in the title, headline, industry or company: that segment cannot match
 *   title rule    a listed job title appears in the occupation or headline (word order free, every word present)
 *   industry rule a listed industry is contained in the lead's industry (or the other way round)
 *   match         every listed dimension whose value is KNOWN for the lead must match (title AND industry), an unknown value does not count against it, and at least one dimension must positively match. Regions are a bonus, a known location outside every listed region counts as a miss.
 * The best score wins; ties go to the primary, then to the segment higher up the list.
 * `unknown` means the answer cannot be judged: no segment with criteria, or nothing known about the lead. A caller must never treat unknown as poor.
 */
export function matchLeadToSegment(lead: LeadFacts, segments: FitSegment[]): FitResult {
    const judgeable = segments.filter(hasFitCriteria);
    const titleText = [lead.occupation, lead.headline].filter(Boolean).join(" | ");
    const known = !!(titleText.trim() || String(lead.industry ?? "").trim());
    if (judgeable.length === 0) return { level: "unknown", segment_id: null, segment_name: null, reasons: [] };
    if (!known) return { level: "unknown", segment_id: null, segment_name: null, reasons: ["nothing is known about the lead's title or industry yet"] };

    const scored: { seg: FitSegment; score: number; reasons: string[] }[] = [];
    for (const seg of judgeable) {
        const all = [lead.occupation, lead.headline, lead.industry, lead.company].filter(Boolean).join(" | ");
        const excluded = seg.exclusions.find((e) => phraseMatches(e, all) || (!!norm(lead.industry) && industryMatches(e, String(lead.industry))));
        if (excluded) continue;
        const reasons: string[] = [];
        let failed = false;
        let score = 0;
        let hit = false;
        if (seg.titles.length > 0) {
            const t = seg.titles.find((x) => phraseMatches(x, titleText));
            if (t) { hit = true; score += 2; reasons.push(`title matches ${t}`); }
            else if (titleText.trim()) failed = true;
        }
        if (seg.industries.length > 0) {
            const industry = String(lead.industry ?? "").trim();
            if (industry) {
                const i = seg.industries.find((x) => industryMatches(x, industry));
                if (i) { hit = true; score += 1; reasons.push(`industry ${i}`); }
                else failed = true;
            }
        }
        if (failed || !hit) continue;
        if (seg.regions.length > 0 && String(lead.location ?? "").trim()) {
            const r = seg.regions.find((x) => phraseMatches(x, String(lead.location)) || industryMatches(x, String(lead.location)));
            if (r) { score += 1; reasons.push(`region ${r}`); }
        }
        scored.push({ seg, score, reasons });
    }
    if (scored.length === 0) return { level: "poor", segment_id: null, segment_name: null, reasons: ["no segment matches this lead's title and industry"] };
    scored.sort((a, b) => b.score - a.score || Number(b.seg.is_primary) - Number(a.seg.is_primary) || a.seg.position - b.seg.position);
    const best = scored[0]!;
    return { level: "good", segment_id: best.seg.id, segment_name: best.seg.name, reasons: best.reasons };
}

// ---------------------------------------------------------------------------
// Bot: red lines and qualification suggestions
// ---------------------------------------------------------------------------

const lowerKey = (s: string) => s.trim().toLowerCase();

/** Stricter wins: the bot's own banned topics plus the profile's. The result is never smaller than either input. */
export function mergeBannedTopics(botTopics: string[], redLines: RedLines | null | undefined): { value: string[]; from_profile: string[] } {
    const own = normalizeList(botTopics, 500, 200);
    const seen = new Set(own.map(lowerKey));
    const fromProfile: string[] = [];
    for (const t of redLines?.forbidden_topics ?? []) {
        if (seen.has(lowerKey(t))) continue;
        seen.add(lowerKey(t));
        fromProfile.push(t);
    }
    return { value: [...own, ...fromProfile], from_profile: fromProfile };
}

/** Suggestions for the bot's qualification questions, from what the segment says about a good fit. Never saved by themselves. */
export function suggestQualificationQuestions(seg: Pick<FitSegment, "name" | "titles" | "industries" | "company_sizes" | "regions" | "pains"> | null | undefined): { key: string; text: string; required: boolean }[] {
    if (!seg) return [];
    const out: { key: string; text: string; required: boolean }[] = [];
    const some = (l: string[], n = 3) => l.slice(0, n).join(", ");
    if (seg.titles.length > 0) out.push({ key: "fit_role", text: `Which of these is closest to your role: ${some(seg.titles)}?`, required: false });
    if (seg.company_sizes.length > 0) out.push({ key: "fit_size", text: `Roughly how big is your company (for example ${some(seg.company_sizes)})?`, required: false });
    if (seg.pains.length > 0) out.push({ key: "fit_pain", text: `Is this something you are dealing with right now: ${seg.pains[0]}?`, required: false });
    if (seg.industries.length > 0) out.push({ key: "fit_industry", text: `Which industry are you in today (we work mostly with ${some(seg.industries)})?`, required: false });
    if (seg.regions.length > 0) out.push({ key: "fit_region", text: `Which regions do you sell into (we cover ${some(seg.regions)})?`, required: false });
    return out.slice(0, 4);
}

// ---------------------------------------------------------------------------
// Bot profile tier: overrides ("different here") and the inputs the resolver takes
// ---------------------------------------------------------------------------

export type ProfileOverrides = {
    /** a different voice for this bot; only the fields set here replace the profile's */
    voice?: { prompt?: string | null; tone?: string | null; audience?: string | null; forbidden_words?: string | null } | null;
    /** the bot targets only these segments (default: every segment of the profile) */
    segment_ids?: string[] | null;
};

export const profileOverridesSchema = z
    .object({
        voice: z
            .object({
                prompt: text(PROFILE_LIMITS.voice_prompt).nullable().optional(),
                tone: z.enum(VOICE_TONES as [string, ...string[]]).nullable().optional(),
                audience: text(PROFILE_LIMITS.voice_audience).nullable().optional(),
                forbidden_words: text(1000).nullable().optional(),
            })
            .strict()
            .nullable()
            .optional(),
        segment_ids: z.array(z.string().min(1).max(64)).max(PROFILE_LIMITS.segments).nullable().optional(),
    })
    .strict();

/** True when the overrides hold nothing: they stay out of the stored settings hash. */
export function overridesEmpty(o: ProfileOverrides | null | undefined): boolean {
    if (!o) return true;
    const v = o.voice;
    const voiceEmpty = !v || Object.values(v).every((x) => x === null || x === undefined || String(x).trim() === "");
    const segEmpty = !o.segment_ids || o.segment_ids.length === 0;
    return voiceEmpty && segEmpty;
}

/** What the bot's resolver is given about the profile. `present` is false when the workspace has no profile row (or the tables do not exist yet). */
export type ProfileTierInput = {
    present: boolean;
    voice: { row: { prompt: string | null; tone: string | null; audience: string | null; forbidden_words: string[] } | null; from: "sender" | "workspace_default" | "legacy" | "none"; user_id: string | null };
    segments: FitSegment[];
    red_lines: RedLines;
    meetings_good_fit_only: boolean;
};

export const emptyProfileTier = (): ProfileTierInput => ({ present: false, voice: { row: null, from: "none", user_id: null }, segments: [], red_lines: emptyRedLines(), meetings_good_fit_only: false });

export const VOICE_FIELD_LABEL: Record<string, string> = { prompt: "Voice description", tone: "Tone", audience: "Writing for", forbidden_words: "Words to avoid" };

// ---------------------------------------------------------------------------
// Consumers ("Where this is used")
// ---------------------------------------------------------------------------

export type ConsumerId = "content_automation" | "reply_bot" | "booking_bot" | "lead_finding" | "copilot";
export type Consumer = {
    id: ConsumerId;
    name: string;
    status: "live" | "planned";
    /** profile fields this consumer reads, as "section.field" paths that exist in the effective-profile response */
    reads: { field: string; label: string }[];
    description: string;
    href: string;
    note?: string;
};

export const CONSUMERS: Consumer[] = [
    {
        id: "content_automation", name: "Content automation", status: "live", href: "/content-automation",
        description: "Trends, posts and feed engagement use the same keywords, the primary audience and the voice. Edits there write back here.",
        reads: [
            { field: "keywords", label: "Keywords" },
            { field: "icp.summary", label: "Who you want to reach" },
            { field: "icp.titles", label: "Job titles" },
            { field: "icp.industries", label: "Industries" },
            { field: "voice", label: "Workspace voice" },
        ],
    },
    {
        id: "reply_bot", name: "Reply bot", status: "live", href: "/bot",
        description: "Writes in the sender's own voice, checks how well a lead fits, and never crosses your red lines.",
        reads: [
            { field: "voice", label: "The sender's voice (workspace voice as the fallback)" },
            { field: "segments", label: "Audience segments: fit check and the angle to lead with" },
            { field: "red_lines.forbidden_topics", label: "Topics never to discuss" },
            { field: "red_lines.forbidden_claims", label: "Claims never to make" },
            { field: "red_lines.forbidden_words", label: "Words never to use" },
        ],
    },
    {
        id: "booking_bot", name: "Booking bot", status: "live", href: "/calendar?tab=settings",
        description: "Offers the meeting type that suits the lead's segment, and can keep meetings for good fits only.",
        reads: [
            { field: "segments", label: "Audience segments (matched to meeting types)" },
            { field: "meetings_good_fit_only", label: "Offer meetings only to good fits" },
        ],
    },
    {
        id: "lead_finding", name: "Lead finding", status: "planned", href: "/lists",
        description: "Daily leads and lead sheets will start from the primary segment's titles, industries, sizes, regions and exclusions.",
        reads: [
            { field: "segments", label: "Titles, industries, sizes, regions, exclusions" },
            { field: "keywords", label: "Keywords" },
        ],
        note: "Not connected yet.",
    },
    {
        id: "copilot", name: "Pluto", status: "live", href: "/copilot",
        description: "The agent reads the whole profile and can propose changes to it. You approve every change.",
        reads: [{ field: "all", label: "Everything on this page" }],
    },
];

// ---------------------------------------------------------------------------
// Diff between two profile states (the agent proposal card, the version history)
// ---------------------------------------------------------------------------

export type ProfileSnapshot = {
    profile: ProfileCore;
    segments: Omit<SegmentRow, "position">[];
    keywords: string[];
    voice: VoiceRow;
};

export type DiffLine = { path: string; label: string; from: string; to: string };

const show = (v: unknown): string => {
    if (Array.isArray(v)) return v.length === 0 ? "(empty)" : v.join(", ");
    if (typeof v === "boolean") return v ? "on" : "off";
    const s = String(v ?? "").trim();
    return s === "" ? "(empty)" : s.length > 300 ? s.slice(0, 299) + "…" : s;
};
const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const CORE_LABELS: Record<string, string> = {
    what_we_do: "What we do", what_we_sell: "What we sell", offer_summary: "Offer", proof_points: "Proof points", competitors: "Competitors", how_we_sell: "How we sell",
    meetings_good_fit_only: "Offer meetings only to good fits",
};
const SEGMENT_LABELS: Record<string, string> = {
    name: "Name", is_primary: "Primary", summary: "Summary", titles: "Job titles", industries: "Industries", company_sizes: "Company sizes", regions: "Regions", pains: "Pains", exclusions: "Exclusions", angle: "Angle",
};
const VOICE_LABELS: Record<string, string> = { voice_prompt: "Voice description", tone: "Tone", post_style: "Post style", audience: "Writing for", forbidden_words: "Words to avoid" };
const RED_LABELS: Record<string, string> = { forbidden_words: "Red line: words", forbidden_claims: "Red line: claims", forbidden_topics: "Red line: topics" };

export function diffProfile(before: ProfileSnapshot, after: ProfileSnapshot): DiffLine[] {
    const out: DiffLine[] = [];
    for (const key of Object.keys(CORE_LABELS)) {
        const a = (before.profile as any)[key];
        const b = (after.profile as any)[key];
        if (!sameValue(a, b)) out.push({ path: `profile.${key}`, label: CORE_LABELS[key]!, from: show(a), to: show(b) });
    }
    for (const key of Object.keys(RED_LABELS)) {
        const a = (before.profile.red_lines as any)[key];
        const b = (after.profile.red_lines as any)[key];
        if (!sameValue(a, b)) out.push({ path: `red_lines.${key}`, label: RED_LABELS[key]!, from: show(a), to: show(b) });
    }
    if (!sameValue(before.keywords, after.keywords)) out.push({ path: "keywords", label: "Keywords", from: show(before.keywords), to: show(after.keywords) });
    for (const key of Object.keys(VOICE_LABELS)) {
        const a = (before.voice as any)[key];
        const b = (after.voice as any)[key];
        if (!sameValue(a, b)) out.push({ path: `voice.${key}`, label: VOICE_LABELS[key]!, from: show(a), to: show(b) });
    }
    const beforeById = new Map(before.segments.map((s) => [s.id, s]));
    const afterById = new Map(after.segments.map((s) => [s.id, s]));
    for (const [id, seg] of afterById) {
        const old = beforeById.get(id);
        if (!old) {
            out.push({ path: `segments.${id}`, label: `New segment "${seg.name}"`, from: "(none)", to: [seg.summary, seg.titles.length ? `titles: ${seg.titles.join(", ")}` : ""].filter(Boolean).join(". ") || "(empty)" });
            continue;
        }
        for (const key of Object.keys(SEGMENT_LABELS)) {
            const a = (old as any)[key];
            const b = (seg as any)[key];
            if (!sameValue(a, b)) out.push({ path: `segments.${id}.${key}`, label: `${seg.name}: ${SEGMENT_LABELS[key]}`, from: show(a), to: show(b) });
        }
    }
    for (const [id, seg] of beforeById) if (!afterById.has(id)) out.push({ path: `segments.${id}`, label: `Removed segment "${seg.name}"`, from: show(seg.summary || seg.titles), to: "(removed)" });
    return out;
}

// ---------------------------------------------------------------------------
// Proposed changes (the agent): validated, applied to a snapshot in memory, diffed. Applying for real writes the snapshot (profile.service.ts).
// ---------------------------------------------------------------------------

export const proposeChangesSchema = z
    .object({
        company: companySectionSchema.optional(),
        how_we_sell: howWeSellSectionSchema.optional(),
        red_lines: redLinesSectionSchema.optional(),
        keywords_replace: list(PROFILE_LIMITS.keywords, PROFILE_LIMITS.keyword_length).optional(),
        keywords_add: list(PROFILE_LIMITS.keywords, PROFILE_LIMITS.keyword_length).optional(),
        keywords_remove: list(PROFILE_LIMITS.keywords, PROFILE_LIMITS.keyword_length).optional(),
        segments: z
            .array(
                z
                    .object({
                        id: z.string().min(1).max(64).optional().describe("The id of an existing segment to change; leave out to add a new one (or change the one with the same name)"),
                        name: segmentFields.name.optional(),
                        is_primary: segmentFields.is_primary.optional(),
                        summary: segmentFields.summary.optional(),
                        titles: segmentFields.titles.optional(),
                        industries: segmentFields.industries.optional(),
                        company_sizes: segmentFields.company_sizes.optional(),
                        regions: segmentFields.regions.optional(),
                        pains: segmentFields.pains.optional(),
                        exclusions: segmentFields.exclusions.optional(),
                        angle: segmentFields.angle.optional(),
                    })
                    .strict(),
            )
            .max(PROFILE_LIMITS.segments)
            .optional(),
        remove_segment_ids: z.array(z.string().min(1).max(64)).max(PROFILE_LIMITS.segments).optional(),
        voice: z
            .object({
                voice_prompt: voiceFields.voice_prompt.optional(),
                tone: voiceFields.tone.optional(),
                post_style: voiceFields.post_style.optional(),
                audience: voiceFields.audience.optional(),
                forbidden_words: voiceFields.forbidden_words.optional(),
            })
            .strict()
            .optional(),
        reason: text(300).optional(),
        base_revision: z.number().int().min(0).optional().describe("Leave out: the server sets it when the proposal is shown"),
    })
    .strict();
export type ProposedChanges = z.infer<typeof proposeChangesSchema>;

export class ProposalProblem extends Error {
    code: "not_found" | "invalid";
    constructor(code: "not_found" | "invalid", message: string) {
        super(message);
        this.code = code;
    }
}

/** Applies proposed changes to a snapshot. Unknown segment ids are `not_found` (the same message for a foreign and a missing id). */
export function applyChangesToSnapshot(before: ProfileSnapshot, c: ProposedChanges): ProfileSnapshot {
    const next: ProfileSnapshot = JSON.parse(JSON.stringify(before));
    if (c.company) {
        const k = c.company;
        if (k.what_we_do !== undefined) next.profile.what_we_do = k.what_we_do;
        if (k.what_we_sell !== undefined) next.profile.what_we_sell = k.what_we_sell;
        if (k.offer_summary !== undefined) next.profile.offer_summary = k.offer_summary;
        if (k.proof_points !== undefined) next.profile.proof_points = normalizeList(k.proof_points, PROFILE_LIMITS.proof_points);
        if (k.competitors !== undefined) next.profile.competitors = normalizeList(k.competitors, PROFILE_LIMITS.competitors, 120);
    }
    if (c.how_we_sell) {
        if (c.how_we_sell.how_we_sell !== undefined) next.profile.how_we_sell = c.how_we_sell.how_we_sell;
        if (c.how_we_sell.meetings_good_fit_only !== undefined) next.profile.meetings_good_fit_only = c.how_we_sell.meetings_good_fit_only;
    }
    if (c.red_lines) next.profile.red_lines = normalizeRedLines({ ...next.profile.red_lines, ...c.red_lines });
    if (c.keywords_replace) next.keywords = normalizeList(c.keywords_replace, PROFILE_LIMITS.keywords, PROFILE_LIMITS.keyword_length);
    if (c.keywords_remove?.length) {
        const drop = new Set(c.keywords_remove.map((k) => k.trim().toLowerCase()));
        next.keywords = next.keywords.filter((k) => !drop.has(k.toLowerCase()));
    }
    if (c.keywords_add?.length) next.keywords = normalizeList([...next.keywords, ...c.keywords_add], PROFILE_LIMITS.keywords, PROFILE_LIMITS.keyword_length);

    for (const id of c.remove_segment_ids ?? []) {
        if (!next.segments.some((g) => g.id === id)) throw new ProposalProblem("not_found", "Segment not found");
        next.segments = next.segments.filter((g) => g.id !== id);
    }
    let created = 0;
    for (const patch of c.segments ?? []) {
        let seg = patch.id ? next.segments.find((g) => g.id === patch.id) : patch.name ? next.segments.find((g) => g.name.toLowerCase() === patch.name!.trim().toLowerCase()) : undefined;
        if (patch.id && !seg) throw new ProposalProblem("not_found", "Segment not found");
        if (!seg) {
            if (!patch.name) throw new ProposalProblem("invalid", "A new segment needs a name");
            if (next.segments.length >= PROFILE_LIMITS.segments) throw new ProposalProblem("invalid", `A workspace can have at most ${PROFILE_LIMITS.segments} segments`);
            seg = { id: `new-${++created}`, ...emptySegment(patch.name) };
            next.segments.push(seg);
        }
        if (patch.name !== undefined) seg.name = patch.name;
        if (patch.summary !== undefined) seg.summary = patch.summary;
        if (patch.titles !== undefined) seg.titles = normalizeList(patch.titles);
        if (patch.industries !== undefined) seg.industries = normalizeList(patch.industries);
        if (patch.company_sizes !== undefined) seg.company_sizes = normalizeList(patch.company_sizes, 30, 60);
        if (patch.regions !== undefined) seg.regions = normalizeList(patch.regions, 30, 80);
        if (patch.pains !== undefined) seg.pains = normalizeList(patch.pains, 30, 300);
        if (patch.exclusions !== undefined) seg.exclusions = normalizeList(patch.exclusions);
        if (patch.angle !== undefined) seg.angle = patch.angle;
        if (patch.is_primary === true) for (const g of next.segments) g.is_primary = g === seg;
    }
    // exactly one primary while there is any segment
    if (next.segments.length > 0 && !next.segments.some((g) => g.is_primary)) next.segments[0]!.is_primary = true;
    if (c.voice) {
        const v = next.voice;
        if (c.voice.voice_prompt !== undefined) v.voice_prompt = c.voice.voice_prompt;
        if (c.voice.tone !== undefined) v.tone = c.voice.tone;
        if (c.voice.post_style !== undefined) v.post_style = c.voice.post_style;
        if (c.voice.audience !== undefined) v.audience = c.voice.audience;
        if (c.voice.forbidden_words !== undefined) v.forbidden_words = normalizeList(c.voice.forbidden_words, PROFILE_LIMITS.voice_forbidden_words, PROFILE_LIMITS.red_line_item_length);
    }
    return next;
}
