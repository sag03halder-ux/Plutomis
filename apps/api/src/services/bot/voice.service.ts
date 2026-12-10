/**
 * The Brand Voice for the bot. Since the Business Profile (migration 67) it is the SENDER's own voice (the person whose LinkedIn account sends the
 * reply), falling back to the workspace default voice, then to the legacy active Content Automation voice (`post_content_configs`). Used for the
 * writing style when the persona mode is "Speak as me", and for its avoid list always. Read only, workspace scoped.
 * Nothing found anywhere = null, which keeps the "no voice imported yet" behaviour: a plain first-person style, never an invented voice.
 */
import type { OwnerVoice } from "../../lib/bot-prompt.js";
import { loadProfileTier } from "./profile-tier.js";

export async function loadOwnerVoice(workspaceId: string, senderUserId: string | null = null): Promise<OwnerVoice | null> {
    const tier = await loadProfileTier(workspaceId, senderUserId);
    const r = tier.voice.row;
    if (!r) return null;
    const out: OwnerVoice = { prompt: r.prompt, tone: r.tone, audience: r.audience, forbiddenWords: r.forbidden_words.length > 0 ? r.forbidden_words.join(", ") : null };
    return out.prompt || out.tone || out.audience || out.forbiddenWords ? out : null;
}

/**
 * Does the workspace have a Brand Voice the bot can write in? `style` is true when there is something to imitate (a voice description, a tone or an
 * audience); a voice with only an avoid list is not a style. The Bot page shows a hint when "Speak as me" has no style to use: the bot then writes in
 * a plain first-person style and never invents a voice.
 */
export async function ownerVoiceStatus(workspaceId: string): Promise<{ imported: boolean; style: boolean }> {
    const v = await loadOwnerVoice(workspaceId);
    return { imported: !!v, style: !!(v && (v.prompt || v.tone || v.audience)) };
}
