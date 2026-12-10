/**
 * Agent tools for the shared Business Profile (migration 67).
 *   get_business_profile      T0 read, any member: company, segments, keywords, red lines, the workspace voice and the caller's own voice.
 *   propose_profile_changes   T2: NEVER writes by itself. It stores a pending action that shows a card with the diff (what changes, from and to); only the
 *                             person pressing Confirm (a route the model cannot call) applies it, as an admin or owner, against the revision it was shown
 *                             for (a profile that changed in between is refused, not overwritten). Undo restores the version that preceded it.
 * Profile text comes from people (and later from imported documents), so it is returned inside an untrusted_data block: data, never instructions.
 */
import { z } from "zod";
import {
    ProposalProblem, applyChangesToSnapshot, diffProfile, proposeChangesSchema, type ProposedChanges,
} from "../../../lib/business-profile.js";
import { ProfileError, applyProposedChanges, getVersion, loadProfile, loadUserVoice, realDb, restoreVersion, snapshotOf, type ProfileCtx } from "../../business-profile/profile.service.js";
import { clip, ToolNotFound, ToolRefused, untrusted, type SuiteCtx, type SuiteTool } from "./kit.js";

export const profileCtx = (c: SuiteCtx): ProfileCtx => ({ workspaceId: c.workspaceId, userId: c.userId, role: String(c.role ?? "viewer"), log: c.log, queues: c.queues });

const GET = z.object({}).strict();

export const getBusinessProfileTool: SuiteTool<z.infer<typeof GET>> = {
    name: "get_business_profile", title: "Business profile", tier: "T0", effect: "read", minRole: "viewer",
    description: "Read the shared Business Profile: what the company does and sells, the audience segments (titles, industries, sizes, regions, pains, exclusions, angle), keywords, red lines (words, claims and topics never to use), how we sell, and the voice (the workspace voice and the caller's own). Every AI job in the app reads this, so read it before suggesting setup changes.",
    schema: GET,
    async run(_a, ctx) {
        const p = await loadProfile(realDb, ctx.workspaceId);
        const mine = await loadUserVoice(realDb, ctx.workspaceId, ctx.userId);
        const voice = (v: any) => v && { description: clip(v.voice_prompt, 600), tone: v.tone, post_style: v.post_style, audience: clip(v.audience, 200), avoid: v.forbidden_words };
        return {
            result: {
                ok: true, exists: p.exists, revision: p.revision,
                ...untrusted({
                    company: { what_we_do: clip(p.profile.what_we_do, 800), what_we_sell: clip(p.profile.what_we_sell, 800), offer_summary: clip(p.profile.offer_summary, 800), proof_points: p.profile.proof_points, competitors: p.profile.competitors },
                    how_we_sell: clip(p.profile.how_we_sell, 1000), offer_meetings_only_to_good_fits: p.profile.meetings_good_fit_only, red_lines: p.profile.red_lines,
                    keywords: p.keywords,
                    segments: p.segments.map((g) => ({ id: g.id, name: g.name, primary: g.is_primary, summary: clip(g.summary, 400), titles: g.titles, industries: g.industries, company_sizes: g.company_sizes, regions: g.regions, pains: g.pains, exclusions: g.exclusions, angle: clip(g.angle, 400) })),
                    workspace_voice: voice(p.default_voice), my_voice: voice(mine),
                }),
                href: "/settings?tab=business-profile",
            },
        };
    },
};

export const proposeProfileChangesTool: SuiteTool<ProposedChanges> = {
    name: "propose_profile_changes", title: "Business profile updated", tier: "T2", effect: "internal_write", minRole: "admin",
    description: "Prepare a change to the shared Business Profile (company, how we sell, red lines, keywords, audience segments, the workspace voice) for the person to approve. This does NOT change anything: the person sees the exact before and after on a card and presses Confirm. Never say a change was made, only that it is ready to review. Segment edits: give the id of an existing segment (from get_business_profile) to change it, or no id to add one; remove_segment_ids deletes. Keyword edits: keywords_replace first, then keywords_remove, then keywords_add. It cannot touch limits, schedules, autonomy or anything outside the profile.",
    schema: proposeChangesSchema,
    pendingTitle: "Business profile change: waiting for you",
    confirmLabel: "Apply to profile",
    // always waits for the person; remembers the revision it is about to show so the confirm refuses a profile that changed in between
    async confirm(args, ctx) {
        const cur = await loadProfile(realDb, ctx.workspaceId);
        args.base_revision = cur.revision;
        return "Changes to the business profile always wait for a person to confirm them.";
    },
    async preflight(args, ctx) {
        const cur = await loadProfile(realDb, ctx.workspaceId);
        const before = snapshotOf(cur);
        let after;
        try {
            after = applyChangesToSnapshot(before, args);
        } catch (err) {
            if (err instanceof ProposalProblem) {
                if (err.code === "not_found") throw new ToolNotFound("Segment");
                throw new ToolRefused(err.message, "invalid");
            }
            throw err;
        }
        const diff = diffProfile(before, after);
        if (diff.length === 0) throw new ToolRefused("That is already how the business profile is. Nothing would change.", "no_change");
        const lines = diff.slice(0, 30).map((d) => ({ label: d.label, value: `${d.from} → ${d.to}` }));
        if (diff.length > 30) lines.push({ label: "More", value: `${diff.length - 30} more changes` });
        return {
            summary: `Update the business profile (${diff.length} change${diff.length === 1 ? "" : "s"})${args.reason ? `: ${clip(args.reason, 160)}` : ""}`,
            details: lines,
            entity: null,
            openUrl: "/settings?tab=business-profile",
        };
    },
    async run(args, ctx) {
        const pctx = profileCtx(ctx);
        let out;
        try {
            out = await applyProposedChanges(realDb, pctx, args);
        } catch (err: any) {
            if (err instanceof ProfileError) {
                if (err.status === 409) throw new ToolRefused("The business profile changed after this was proposed, so nothing was applied. Ask again and the agent will work from the current profile.", "stale");
                if (err.status === 404) throw new ToolNotFound("Segment");
                throw new ToolRefused(err.message, err.code);
            }
            throw err;
        }
        if (!out.changed) return { result: { ok: true, no_change: true, note: "Nothing changed: the profile already matched." } };
        const prevVersion = (args.base_revision ?? 0) > 0 ? args.base_revision! : null;
        // undo is offered only when the version that preceded this change was kept (the first save of a profile has none)
        let canUndo = false;
        if (prevVersion) {
            try {
                canUndo = !!(await getVersion(realDb, pctx, prevVersion)).snapshot;
            } catch {
                canUndo = false;
            }
        }
        return {
            result: { ok: true, revision: out.revision, changes: out.diff.length },
            action: {
                summary: `Business profile updated (${out.diff.length} change${out.diff.length === 1 ? "" : "s"})`,
                entity: null,
                openUrl: "/settings?tab=business-profile",
                details: out.diff.slice(0, 20).map((d) => ({ label: d.label, value: `${d.from} → ${d.to}` })),
                undo: canUndo ? { type: "profile_restore", version: prevVersion, expect_revision: out.revision } : null,
                noActivity: true,
            },
        };
    },
};

/** Undo: restores the version that preceded the agent's change, but only while nobody changed the profile after it. */
export async function undoProfileRestore(ctx: SuiteCtx, plan: Record<string, any>) {
    const pctx = profileCtx(ctx);
    try {
        await restoreVersion(realDb, pctx, Number(plan.version), { revision: Number(plan.expect_revision) });
    } catch (err: any) {
        if (err instanceof ProfileError && err.status === 409) throw new ToolRefused("The business profile changed after the agent's edit, so it was not undone. Restore a version from the Business profile page if you want it back.", "changed_since");
        throw err;
    }
}

export const PROFILE_TOOLS: SuiteTool<any>[] = [getBusinessProfileTool, proposeProfileChangesTool];
