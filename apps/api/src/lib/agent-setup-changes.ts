/**
 * Pure logic for the agent's settings proposals: merge the agent's requested
 * changes into the current Content Automation settings, and describe what
 * changed so the user sees an honest before/after before pressing Apply.
 *
 * Order of keyword edits: replace, then remove, then add.
 */

import { normalizeKeywords } from "./content-automation.js";

const lower = (s) => s.toLowerCase();
const cleanList = (v) => (Array.isArray(v) ? v.map((x) => String(x).replace(/\s+/g, " ").trim()).filter(Boolean) : []);
const defined = (obj) => Object.fromEntries(Object.entries(obj ?? {}).filter(([, v]) => v !== undefined));

/** The shape the Setup page edits and saveContentAutomation takes: settings + voice. */
export function formFromState(state) {
    return {
        keywords: [...state.settings.keywords],
        icp: { ...state.settings.icp },
        schedule: { ...state.settings.schedule, days: [...state.settings.schedule.days] },
        daily_comment_limit: state.settings.daily_comment_limit,
        run_until: state.settings.run_until ?? null,
        comments_use_voice: state.settings.comments_use_voice,
        engines: { ...state.settings.engines },
        voice: { ...state.voice },
    };
}

export function applySetupChanges(form, changes = {}) {
    const next = formFromState({ settings: form, voice: form.voice });
    if (Array.isArray(changes.keywords_replace)) {
        next.keywords = normalizeKeywords(changes.keywords_replace);
    }
    if (changes.keywords_remove?.length) {
        const remove = new Set(normalizeKeywords(changes.keywords_remove).map(lower));
        next.keywords = next.keywords.filter((k) => !remove.has(lower(k)));
    }
    if (changes.keywords_add?.length) {
        next.keywords = normalizeKeywords([...next.keywords, ...changes.keywords_add]);
    }
    if (changes.icp) {
        const icp = defined(changes.icp);
        if (icp.summary !== undefined) next.icp.summary = String(icp.summary);
        if (icp.titles !== undefined) next.icp.titles = cleanList(icp.titles).slice(0, 30);
        if (icp.industries !== undefined) next.icp.industries = cleanList(icp.industries).slice(0, 30);
    }
    if (changes.schedule) next.schedule = { ...next.schedule, ...defined(changes.schedule) };
    if (changes.daily_comment_limit !== undefined) next.daily_comment_limit = changes.daily_comment_limit;
    if (changes.run_until !== undefined) next.run_until = changes.run_until; // null clears it
    if (changes.comments_use_voice !== undefined) next.comments_use_voice = changes.comments_use_voice;
    if (changes.engines) next.engines = { ...next.engines, ...defined(changes.engines) };
    if (changes.voice) next.voice = { ...next.voice, ...defined(changes.voice) };
    return next;
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Only what changed; `{}` means nothing to do. */
export function diffSetup(before, after) {
    const diff = {};
    const kb = new Set(before.keywords.map(lower));
    const ka = new Set(after.keywords.map(lower));
    const added = after.keywords.filter((k) => !kb.has(lower(k)));
    const removed = before.keywords.filter((k) => !ka.has(lower(k)));
    if (added.length || removed.length) diff.keywords = { added, removed };

    for (const key of ["summary", "titles", "industries"]) {
        if (!same(before.icp[key], after.icp[key])) (diff.icp ??= {})[key] = { from: before.icp[key], to: after.icp[key] };
    }
    for (const key of ["days", "from", "to", "timezone"]) {
        if (!same(before.schedule[key], after.schedule[key])) (diff.schedule ??= {})[key] = { from: before.schedule[key], to: after.schedule[key] };
    }
    for (const key of ["daily_comment_limit", "run_until", "comments_use_voice"]) {
        if (!same(before[key], after[key])) diff[key] = { from: before[key], to: after[key] };
    }
    for (const key of ["trends", "engagement"]) {
        if (before.engines[key] !== after.engines[key]) (diff.engines ??= {})[key] = { from: before.engines[key], to: after.engines[key] };
    }
    for (const key of Object.keys(after.voice)) {
        if (!same(before.voice[key], after.voice[key])) (diff.voice ??= {})[key] = { from: before.voice[key], to: after.voice[key] };
    }
    return diff;
}

export const isEmptyDiff = (diff) => Object.keys(diff).length === 0;
