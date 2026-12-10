import crypto from "node:crypto";
import { execute, queryOne } from "@plutomis/db";
import { reserveCredits, surfaceExhaustedOnce, withUsageScope } from "./ai-credits/meter.js";
import { classifyLlmError, parseJsonFromLlmContent, profileAnalysisProviderLabel, profileJsonMaxCharsForProvider, resolveProfileAnalysisProvider, runProfileAnalysisChat, } from "../lib/profile-analysis-llm.js";
const ABOUT_MAX_CHARS = 1200;
const EXPERIENCE_MAX_ITEMS = 5;
const EDUCATION_MAX_ITEMS = 3;
const SKILL_MAX_ITEMS = 10;
const FIELD_TEXT_MAX = 200;
const PROFILE_JSON_MAX_CHARS = 8000;
const ANALYSIS_SUMMARY_MAX = 65000;
const PROFILE_ANALYSIS_SCHEMA = `Return JSON only with this shape:
{
  "career_trajectory": { "status": "ascending"|"stable"|"transitioning"|"uncertain", "change_frequency": "frequent"|"occasional"|"rare"|"none", "industry_hopping": boolean, "level": "executive"|"senior"|"mid"|"junior"|"entry" },
  "pain_points": { "mentioned": string[], "asked_help": string[], "confidence": number },
  "buying_signals": { "budget_indicators": string[], "urgency": "high"|"medium"|"low"|"none", "decision_maker": boolean, "authority": "final"|"influencer"|"evaluator"|"unknown", "timeline": "immediate"|"1-3months"|"3-6months"|"6+"|"unknown" },
  "personalization_hooks": { "recent_achievements": string[], "content_themes": string[], "humor_style": "formal"|"casual"|"dry"|"none"|"unknown", "talk_about": string[] },
  "intent_level": "cold"|"warm"|"hot"|"elite",
  "optimal_message_angle": string,
  "recommended_action_type": "connection_request"|"follow_up"|"inmail"|"post_engagement"|"wait",
  "recommended_timing": { "day": "Monday"|"Tuesday"|"Wednesday"|"Thursday"|"Friday", "hour": 9-18, "timezone": string }
}
Rules: conservative evidence only; use unknown/empty arrays when missing; timeline must be "6+".`;
function parseJsonArrayField(value) {
    if (value == null || value === "")
        return null;
    try {
        const parsed = typeof value === "string" ? JSON.parse(value) : value;
        return Array.isArray(parsed) ? parsed : null;
    }
    catch {
        return null;
    }
}
function trimExperience(items) {
    return items.slice(0, EXPERIENCE_MAX_ITEMS).map((item) => {
        const row = {};
        const it = item;
        row.company = it.company || it.current_company;
        row.position = it.position || it.occupation;
        row.location = it.location;
        row.start = it.start;
        row.end = it.end;
        if (it.description) {
            row.description = String(it.description).slice(0, FIELD_TEXT_MAX);
        }
        return row;
    });
}
function trimEducation(items) {
    return items.slice(0, EDUCATION_MAX_ITEMS).map((item) => {
        const it = item;
        return {
            school: it.school,
            degree: it.degree,
            start: it.start,
            end: it.end,
        };
    });
}
function trimSkills(items) {
    return items.slice(0, SKILL_MAX_ITEMS).map((item) => {
        if (typeof item === "string")
            return item;
        const it = item;
        return String(it.name || it.skill || item);
    });
}
function buildCompactProfileForLlm(lead) {
    // NOTE: custom_fields does NOT exist in leads table, removed
    const rawExperience = parseJsonArrayField(lead.experience);
    const rawEducation = parseJsonArrayField(lead.education);
    const rawSkills = parseJsonArrayField(lead.skills);
    const raw = {
        name: lead.name || lead.full_name || `${lead.first_name || ""} ${lead.last_name || ""}`.trim() || "Unknown",
        first_name: lead.first_name,
        last_name: lead.last_name,
        // NOTE: title/company_name/lead_source/title/about/summary/source/profile_views/last_activity_date/website/intent_level
        // do NOT exist in leads table. Using available columns instead.
        title: lead.occupation || lead.headline || "",
        company: lead.current_company || "",
        industry: lead.industry || "",
        location: lead.location || "",
        about: String(lead.notes || "").slice(0, ABOUT_MAX_CHARS),
        headline: lead.headline || "",
        occupation: lead.occupation || "",
        time_at_current_company: lead.time_at_current_company || "",
        connection_count: lead.shared_connections_count ?? 0,
        profile_views: 0, // NOTE: profile_views does NOT exist in leads table
        experience: rawExperience ? trimExperience(rawExperience) : undefined,
        education: rawEducation ? trimEducation(rawEducation) : undefined,
        skills: rawSkills ? trimSkills(rawSkills) : undefined,
        engagement_count: lead.engagement_count ?? 0,
        reply_count: lead.reply_count ?? 0,
        connection_status: lead.connection_status || lead.status,
        profile_score: lead.profile_score || 0,
        // NOTE: phase_1_score, intent_level, last_activity_date, website do NOT exist in leads table
        last_activity: lead.last_engagement_at || "",
        website: lead.profile_url || "",
    };
    const out = {};
    for (const [k, v] of Object.entries(raw)) {
        if (v === "" || v === null || v === undefined)
            continue;
        out[k] = v;
    }
    return out;
}
function profileFingerprint(compact) {
    return crypto.createHash("sha256").update(JSON.stringify(compact)).digest("hex").slice(0, 64);
}
function enforceProfileJsonBudget(compact, maxChars = PROFILE_JSON_MAX_CHARS) {
    const working = { ...compact };
    const shrink = () => {
        if (working.about && String(working.about).length > 400) {
            working.about = String(working.about).slice(0, Math.max(400, Math.floor(String(working.about).length * 0.6)));
            return true;
        }
        if (Array.isArray(working.experience) && working.experience.length > 2) {
            working.experience = working.experience.slice(0, -1);
            return true;
        }
        if (Array.isArray(working.experience)) {
            working.experience = working.experience.map((row) => {
                if (!row.description)
                    return row;
                const { description, ...rest } = row;
                return rest;
            });
            return true;
        }
        if (working.about) {
            working.about = String(working.about).slice(0, 300);
            return true;
        }
        if (Array.isArray(working.skills) && working.skills.length > 5) {
            working.skills = working.skills.slice(0, 5);
            return true;
        }
        if (Array.isArray(working.education) && working.education.length > 1) {
            working.education = working.education.slice(0, 1);
            return true;
        }
        delete working.headline;
        delete working.occupation;
        delete working.website;
        delete working.email;
        return false;
    };
    let guard = 0;
    while (JSON.stringify(working).length > maxChars && guard < 24) {
        if (!shrink())
            break;
        guard += 1;
    }
    return working;
}
function getStoredAnalysisObject(doc) {
    if (!doc)
        return null;
    const d = doc;
    if (d.analysis_data != null) {
        if (typeof d.analysis_data === "object")
            return d.analysis_data;
        if (typeof d.analysis_data === "string") {
            try {
                return JSON.parse(d.analysis_data);
            }
            catch {
                // fall through
            }
        }
    }
    if (d.analysis_summary) {
        try {
            return JSON.parse(d.analysis_summary);
        }
        catch {
            // fall through
        }
    }
    if (d.profile_analysis) {
        try {
            return JSON.parse(d.profile_analysis);
        }
        catch {
            // fall through
        }
    }
    try {
        return {
            career_trajectory: JSON.parse(d.career_trajectory || "{}"),
            pain_points: JSON.parse(d.pain_points || "{}"),
            buying_signals: JSON.parse(d.buying_signals || "{}"),
            personalization_hooks: JSON.parse(d.personalization_hooks || "{}"),
            intent_level: d.intent_level || "cold",
            optimal_message_angle: d.optimal_message_angle || "",
            recommended_action_type: d.recommended_action_type || "wait",
            recommended_timing: JSON.parse(d.recommended_timing || "{}"),
        };
    }
    catch {
        return null;
    }
}
function safeAnalysisSummaryJson(analysis) {
    const s = JSON.stringify(analysis);
    if (s.length <= ANALYSIS_SUMMARY_MAX)
        return s;
    return s.slice(0, ANALYSIS_SUMMARY_MAX);
}
function analysisWritePayload(analysis, compactProfile, now) {
    return {
        career_trajectory: JSON.stringify(analysis.career_trajectory),
        pain_points: JSON.stringify(analysis.pain_points),
        buying_signals: JSON.stringify(analysis.buying_signals),
        personalization_hooks: JSON.stringify(analysis.personalization_hooks),
        intent_level: analysis.intent_level,
        intent_recommendation: analysis.intent_level || "",
        optimal_message_angle: analysis.optimal_message_angle || "",
        recommended_action_type: analysis.recommended_action_type || "wait",
        recommended_timing: JSON.stringify(analysis.recommended_timing),
        profile_snapshot: JSON.stringify(compactProfile),
        analysis_data: JSON.stringify(analysis),
        analysis_summary: safeAnalysisSummaryJson(analysis),
        analyzed_at: now,
        updated_at: now,
    };
}
function calculateWinProbability(analysis) {
    let probability = 0.5;
    const intent = analysis.intent_level;
    switch (intent) {
        case "elite":
            probability += 0.3;
            break;
        case "hot":
            probability += 0.2;
            break;
        case "warm":
            probability += 0.05;
            break;
        case "cold":
            probability -= 0.1;
            break;
        default:
            break;
    }
    const buying = analysis.buying_signals;
    if (buying) {
        if (buying.urgency === "high")
            probability += 0.1;
        if (buying.decision_maker === true)
            probability += 0.1;
        if (buying.timeline === "immediate")
            probability += 0.1;
        if (buying.authority === "final")
            probability += 0.05;
    }
    if (analysis.career_trajectory) {
        const ct = analysis.career_trajectory;
        if (ct.status === "ascending")
            probability += 0.05;
        if (ct.status === "transitioning")
            probability += 0.03;
    }
    return Math.max(0.01, Math.min(0.99, probability));
}
export async function analyzeLeadProfile(_db, input, log) {
    const { lead_id, workspace_id, force_refresh = false } = input;
    const lead = await queryOne(`SELECT id, name, first_name, last_name,
            current_company, location, status,
            email, headline, occupation, industry,
            time_at_current_company, shared_connections_count,
            engagement_count, reply_count, connection_status,
            last_engagement_at, profile_url, experience, education, skills,
            campaign_id, workspace_id, notes
     FROM leads WHERE id = ?`, [lead_id]);
    if (!lead) {
        return { success: false, reason: "not_found", lead_id, error: "Lead not found" };
    }
    let campaign = null;
    try {
        if (lead.campaign_id) {
            campaign = await queryOne("SELECT * FROM campaigns WHERE id = ?", [lead.campaign_id]);
            if (campaign && campaign.status !== "active") {
                return { success: false, reason: "campaign_not_active", lead_id };
            }
        }
    }
    catch (e) {
        log.info(`Could not verify campaign status: ${e.message}`);
    }
    const resolvedWorkspaceId = workspace_id || lead.workspace_id || campaign?.workspace_id;
    if (!resolvedWorkspaceId) {
        return { success: false, reason: "missing_workspace", lead_id };
    }
    if (!force_refresh) {
        const existing = await queryOne("SELECT * FROM lead_profile_analysis WHERE lead_id = ? LIMIT 1", [lead_id]);
        if (existing?.analyzed_at) {
            const hoursSince = (Date.now() - existing.analyzed_at.getTime()) / (1000 * 60 * 60);
            if (hoursSince < 24) {
                const cached = getStoredAnalysisObject(existing);
                if (cached) {
                    log.info({ lead_id, hoursSince }, "Using cached profile analysis");
                    return {
                        success: true,
                        lead_id,
                        analysis: cached,
                        analysis_id: existing.id,
                        cached: true,
                    };
                }
                log.info("Existing analysis document is fresh but unreadable; recomputing");
            }
        }
    }
    const provider = resolveProfileAnalysisProvider();
    const compactProfile = enforceProfileJsonBudget(buildCompactProfileForLlm(lead), profileJsonMaxCharsForProvider(provider));
    const profileHash = profileFingerprint(compactProfile);
    const profileJson = JSON.stringify(compactProfile);
    const llmProvider = profileAnalysisProviderLabel();
    log.info({ lead_id }, `Gathered profile data (LLM: ${llmProvider}, profile_json=${profileJson.length} chars)`);
    const systemPrompt = `You are a B2B sales analyst. ${PROFILE_ANALYSIS_SCHEMA}`;
    const userPrompt = `Analyze this lead profile:\n${profileJson}`;
    // AI credits (off unless switched on): one insight is one charge. With none left in enforce mode the analysis pauses (the lead is simply not analysed yet)
    // and the owners are told once; the charge is given back when the model fails.
    // The key says WHICH run this is, so a replay of one run is free but a deliberate re-run is charged: a forced refresh carries its own request id (a fresh one when
    // the caller gave none), and an automatic run after the cache expired is keyed by the analysis it replaces (a retry before it was stored has the same key).
    const prior = await queryOne("SELECT analyzed_at FROM lead_profile_analysis WHERE lead_id = ? LIMIT 1", [lead_id]);
    const runKey = force_refresh ? `force:${input.request_id ?? crypto.randomUUID()}` : prior?.analyzed_at ? String(new Date(prior.analyzed_at).getTime()) : "first";
    const credit = await reserveCredits({ workspaceId: resolvedWorkspaceId, action: "leads.analysis", idempotencyKey: `lead-analysis:${lead_id}:${profileHash}:${runKey}`, entity: { type: "lead", id: lead_id } }, { log });
    if (credit.blocked) {
        await surfaceExhaustedOnce(resolvedWorkspaceId, "Lead insights", log);
        return { success: false, reason: "ai_credits_exhausted", lead_id };
    }
    let completion;
    try {
        completion = await withUsageScope(credit, { workspaceId: resolvedWorkspaceId, action: "leads.analysis" }, () => runProfileAnalysisChat({
            systemPrompt,
            userPrompt,
            log: (msg) => log.info(msg),
        }));
    }
    catch (e) {
        await credit.refund("The insight was not produced");
        const classified = classifyLlmError(e);
        if (classified.kind === "request_too_large") {
            return { success: false, reason: "llm_request_too_large", lead_id, error: classified.message };
        }
        if (classified.kind === "rate_limited") {
            return { success: false, reason: "llm_rate_limited", lead_id, error: classified.message };
        }
        throw e;
    }
    const analysisContent = completion.choices[0]?.message?.content;
    let analysis;
    try {
        analysis = parseJsonFromLlmContent(analysisContent);
    }
    catch (e) {
        log.error({ err: e, provider: profileAnalysisProviderLabel() }, "Invalid LLM JSON");
        return {
            success: false,
            reason: "invalid_llm_json",
            lead_id,
            error: String(e),
        };
    }
    log.info({ lead_id, intentLevel: analysis.intent_level }, "Analysis complete");
    const now = new Date();
    const writeBase = analysisWritePayload(analysis, compactProfile, now);
    const existingRow = await queryOne("SELECT id FROM lead_profile_analysis WHERE lead_id = ? LIMIT 1", [lead_id]);
    let analysisId;
    try {
        if (existingRow) {
            await execute("UPDATE lead_profile_analysis SET workspace_id = ?, profile_hash = ?, career_trajectory = ?, pain_points = ?, buying_signals = ?, personalization_hooks = ?, intent_level = ?, intent_recommendation = ?, optimal_message_angle = ?, recommended_action_type = ?, recommended_timing = ?, profile_snapshot = ?, analysis_data = ?, analysis_summary = ?, analyzed_at = ?, updated_at = ? WHERE id = ?", [
                resolvedWorkspaceId,
                profileHash,
                writeBase.career_trajectory,
                writeBase.pain_points,
                writeBase.buying_signals,
                writeBase.personalization_hooks,
                writeBase.intent_level,
                writeBase.intent_recommendation,
                writeBase.optimal_message_angle,
                writeBase.recommended_action_type,
                writeBase.recommended_timing,
                writeBase.profile_snapshot,
                writeBase.analysis_data,
                writeBase.analysis_summary,
                now,
                now,
                existingRow.id,
            ]);
            analysisId = existingRow.id;
            log.info({ analysisId }, "Updated existing analysis");
        }
        else {
            // `id` is CHAR(36) with no default (and no auto-increment), so the row needs its own id.
            const newId = crypto.randomUUID();
            await execute(`INSERT INTO lead_profile_analysis (id, lead_id, workspace_id, profile_hash, career_trajectory, pain_points, buying_signals, personalization_hooks, intent_level, intent_recommendation, optimal_message_angle, recommended_action_type, recommended_timing, profile_snapshot, analysis_data, analysis_summary, analyzed_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
                newId,
                lead_id,
                resolvedWorkspaceId,
                profileHash,
                writeBase.career_trajectory,
                writeBase.pain_points,
                writeBase.buying_signals,
                writeBase.personalization_hooks,
                writeBase.intent_level,
                writeBase.intent_recommendation,
                writeBase.optimal_message_angle,
                writeBase.recommended_action_type,
                writeBase.recommended_timing,
                writeBase.profile_snapshot,
                writeBase.analysis_data,
                writeBase.analysis_summary,
                now,
                now,
                now,
            ]);
            analysisId = newId;
            log.info({ analysisId }, "Created new analysis");
        }
    }
    catch (e) {
        log.warn({ error: e.message }, "Failed to store analysis");
        analysisId = "";
    }
    try {
        await execute("UPDATE leads SET needs_ml_analysis = ?, last_analysis_at = ? WHERE id = ?", [false, now, lead_id]);
        log.info({ lead_id }, "Updated lead (analysis flags)");
    }
    catch (e) {
        log.warn({ error: e.message }, "Failed to update lead flags");
    }
    try {
        await execute("UPDATE leads SET win_probability = ? WHERE id = ?", [calculateWinProbability(analysis), lead_id]);
        log.info({ lead_id }, "Updated lead (win_probability)");
    }
    catch (e) {
        log.warn({ error: e.message }, "Skipped win_probability on lead (attribute may be missing)");
    }
    log.info({ lead_id, intentLevel: analysis.intent_level }, "Profile analysis complete");
    return {
        success: true,
        lead_id,
        analysis,
        analysis_id: analysisId,
    };
}
