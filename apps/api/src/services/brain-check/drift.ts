/** Where the content setup's own copy differs from the Business profile (the profile is the source of truth; every save writes both ways, so drift means one side was changed behind the other's back). Pure. */
import { fold } from "../../lib/brain-check.js";
import type { LoadedProfile } from "../business-profile/profile.service.js";
import type { ContentInfo } from "./collect.js";

export type Drift = { part: "keywords" | "icp" | "voice"; label: string; profile_text: string; content_text: string };
const setKey = (l: string[]) => l.map(fold).filter(Boolean).sort().join("|");
const show = (l: string[]) => (l.length ? l.slice(0, 12).join(", ") + (l.length > 12 ? ` and ${l.length - 12} more` : "") : "(none)");

export function contentDrift(profile: LoadedProfile | null, content: ContentInfo): Drift[] {
    if (!profile?.exists) return [];
    const out: Drift[] = [];
    if (content.hasSetup && profile.keywords.length > 0 && setKey(profile.keywords) !== setKey(content.keywords)) {
        out.push({ part: "keywords", label: "Keywords", profile_text: show(profile.keywords), content_text: show(content.keywords) });
    }
    const prim = profile.segments.find((s) => s.is_primary) ?? profile.segments[0];
    if (content.hasSetup && prim && (fold(prim.summary) !== fold(content.icp.summary) || setKey(prim.titles) !== setKey(content.icp.titles) || setKey(prim.industries) !== setKey(content.icp.industries))) {
        out.push({
            part: "icp", label: "Who you want to reach",
            profile_text: [prim.summary, `titles: ${show(prim.titles)}`, `industries: ${show(prim.industries)}`].filter(Boolean).join(". "),
            content_text: [content.icp.summary, `titles: ${show(content.icp.titles)}`, `industries: ${show(content.icp.industries)}`].filter(Boolean).join(". "),
        });
    }
    const v = profile.default_voice;
    if (v && content.voice) {
        const words = content.voice.forbidden_words.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);
        if (fold(v.voice_prompt) !== fold(content.voice.voice_prompt) || (v.tone || "professional") !== (content.voice.voice_tone || "professional") || setKey(v.forbidden_words) !== setKey(words)) {
            out.push({
                part: "voice", label: "Voice",
                profile_text: [v.voice_prompt, `tone: ${v.tone}`, `avoid: ${show(v.forbidden_words)}`].filter(Boolean).join(". "),
                content_text: [content.voice.voice_prompt, `tone: ${content.voice.voice_tone}`, `avoid: ${show(words)}`].filter(Boolean).join(". "),
            });
        }
    }
    return out;
}
