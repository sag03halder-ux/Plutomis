/**
 * Custom property rules (migration 39): limits, the sensitive-label blocklist and value validation. Pure functions.
 *
 * A custom field is not a place for sensitive personal traits. Definitions whose label or key matches the list from the
 * research note (health, religion, politics, family, sexual orientation, ethnicity, and close relatives of those) are
 * refused, for people and for the agent alike.
 */

export const PROPERTY_OBJECT_TYPES = ["person", "company", "deal"] as const;
export type PropertyObjectType = (typeof PROPERTY_OBJECT_TYPES)[number];

export const PROPERTY_DATA_TYPES = ["text", "number", "boolean", "date", "select", "multi_select", "link", "user"] as const;
export type PropertyDataType = (typeof PROPERTY_DATA_TYPES)[number];

export const CRM_LIMITS = {
    maxDefinitionsPerType: 50,
    maxOptionsPerDefinition: 100,
    maxTags: 200,
    maxViewsPerType: 50,
    maxPipelines: 10,
    maxStagesPerPipeline: 20,
    maxBulk: 500,
    maxTextLength: 1000,
    maxLinkLength: 500,
    maxMultiSelect: 50,
    maxNumber: 1e15,
    mergeUndoDays: 30,
} as const;

const SENSITIVE = [
    "health", "medical", "medication", "disease", "illness", "disabilit\\w*", "diagnos\\w*", "therapy", "mental",
    "religio\\w*", "church", "faith", "muslim", "christian", "jewish", "hindu", "politic\\w*", "voting", "voter",
    "family", "families", "marital", "married", "spouse", "wife", "husband", "partner status", "children", "kids", "pregnan\\w*",
    "sexual\\w*", "gay", "lesbian", "lgbt\\w*", "transgender", "ethnic\\w*", "race", "racial", "caste", "nationality",
    "trade union", "union member\\w*", "criminal", "convict\\w*", "biometric", "genetic\\w*",
];
const SENSITIVE_RE = new RegExp(`(^|[^a-z0-9])(${SENSITIVE.join("|")})([^a-z0-9]|$)`, "i");

/** The word that made the label sensitive, or null when it is fine. */
export function sensitiveMatch(...texts: (string | null | undefined)[]): string | null {
    for (const t of texts) {
        if (!t) continue;
        const flat = t.toLowerCase().replace(/[_\-./]+/g, " ");
        const m = flat.match(SENSITIVE_RE);
        if (m) return m[2]!;
    }
    return null;
}

export const SENSITIVE_MESSAGE =
    "Custom properties cannot hold sensitive personal information (health, religion, politics, family, sexual orientation, ethnicity and similar). Pick a different label.";

/** snake_case key from a label: letters, digits and underscores, at most 64 characters. */
export function keyFromLabel(label: string): string {
    const k = label
        .normalize("NFKD")
        .replace(/[̀-ͯ]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 64);
    return k || "property";
}

export const KEY_RE = /^[a-z][a-z0-9_]{0,63}$/;

export type DefinitionLike = { id: string; data_type: PropertyDataType; is_multi?: boolean };

export type ValidationResult = { ok: true; value: PropertyValue } | { ok: false; message: string };

/** What is stored for one (object, definition): exactly one typed column set. `null` clears the value. */
export type PropertyValue =
    | { column: "clear" }
    | { column: "text"; text: string }
    | { column: "num"; num: number }
    | { column: "date"; date: string }
    | { column: "bool"; bool: boolean }
    | { column: "json"; json: string[] };

const bad = (message: string): ValidationResult => ({ ok: false, message });

function isCalendarDate(v: string): boolean {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** An http(s) URL, nothing else: javascript:, data: and the like are refused. */
export function isSafeLink(v: string): boolean {
    if (v.length > CRM_LIMITS.maxLinkLength) return false;
    try {
        const u = new URL(v);
        return u.protocol === "http:" || u.protocol === "https:";
    } catch {
        return false;
    }
}

/**
 * Validates a client-supplied value against its definition. `optionIds` are the ids of the definition's options and
 * `memberIds` the workspace members (user type); ids outside them are rejected so one workspace's option or user
 * can never be stored in another's field.
 */
export function validatePropertyValue(def: DefinitionLike, raw: unknown, ctx: { optionIds?: Set<string>; memberIds?: Set<string> } = {}): ValidationResult {
    if (raw === null || raw === undefined || raw === "") return { ok: true, value: { column: "clear" } };
    switch (def.data_type) {
        case "text": {
            if (typeof raw !== "string") return bad("Expected text");
            if (raw.length > CRM_LIMITS.maxTextLength) return bad(`Text is limited to ${CRM_LIMITS.maxTextLength} characters`);
            return { ok: true, value: { column: "text", text: raw } };
        }
        case "link": {
            if (typeof raw !== "string" || !isSafeLink(raw.trim())) return bad("Expected a web address starting with http:// or https://");
            return { ok: true, value: { column: "text", text: raw.trim() } };
        }
        case "number": {
            if (typeof raw !== "number" || !Number.isFinite(raw)) return bad("Expected a number");
            if (Math.abs(raw) > CRM_LIMITS.maxNumber) return bad("That number is out of range");
            return { ok: true, value: { column: "num", num: raw } };
        }
        case "boolean": {
            if (typeof raw !== "boolean") return bad("Expected true or false");
            return { ok: true, value: { column: "bool", bool: raw } };
        }
        case "date": {
            if (typeof raw !== "string" || !isCalendarDate(raw)) return bad("Expected a date as YYYY-MM-DD");
            return { ok: true, value: { column: "date", date: raw } };
        }
        case "select": {
            if (typeof raw !== "string" || !ctx.optionIds?.has(raw)) return bad("That option does not exist on this property");
            return { ok: true, value: { column: "text", text: raw } };
        }
        case "multi_select": {
            if (!Array.isArray(raw) || raw.some((x) => typeof x !== "string")) return bad("Expected a list of options");
            const unique = [...new Set(raw as string[])];
            if (unique.length > CRM_LIMITS.maxMultiSelect) return bad(`At most ${CRM_LIMITS.maxMultiSelect} options`);
            if (unique.some((id) => !ctx.optionIds?.has(id))) return bad("An option does not exist on this property");
            return unique.length === 0 ? { ok: true, value: { column: "clear" } } : { ok: true, value: { column: "json", json: unique } };
        }
        case "user": {
            if (typeof raw !== "string" || !ctx.memberIds?.has(raw)) return bad("That person is not a member of this workspace");
            return { ok: true, value: { column: "text", text: raw } };
        }
    }
    return bad("Unsupported property type");
}

/** The JS value of a stored row, as the API returns it. */
export function readStoredValue(def: Pick<DefinitionLike, "data_type">, row: { value_text: string | null; value_num: number | null; value_date: Date | string | null; value_bool: number | null; value_json: string | null }): unknown {
    switch (def.data_type) {
        case "text":
        case "link":
        case "select":
        case "user":
            return row.value_text ?? null;
        case "number":
            return row.value_num === null ? null : Number(row.value_num);
        case "boolean":
            return row.value_bool === null ? null : Boolean(row.value_bool);
        case "date": {
            if (!row.value_date) return null;
            return row.value_date instanceof Date ? row.value_date.toISOString().slice(0, 10) : String(row.value_date).slice(0, 10);
        }
        case "multi_select": {
            if (!row.value_json) return [];
            try {
                const v = JSON.parse(row.value_json);
                return Array.isArray(v) ? v : [];
            } catch {
                return [];
            }
        }
    }
    return null;
}

/** The filter operators each data type supports. */
export const FILTER_OPS: Record<PropertyDataType, readonly string[]> = {
    text: ["contains", "eq", "is_empty", "not_empty"],
    link: ["contains", "is_empty", "not_empty"],
    number: ["eq", "gt", "gte", "lt", "lte", "between", "is_empty", "not_empty"],
    date: ["on", "before", "after", "between", "is_empty", "not_empty"],
    boolean: ["is_true", "is_false", "is_empty"],
    select: ["is", "is_not", "any_of", "is_empty", "not_empty"],
    multi_select: ["has_any", "has_all", "is_empty", "not_empty"],
    user: ["is", "any_of", "is_empty", "not_empty"],
};
