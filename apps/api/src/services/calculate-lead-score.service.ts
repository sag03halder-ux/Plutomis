import { queryOne, execute } from "@plutomis/db";
import crypto from "crypto";
import { getUnipileConfig } from "../lib/unipile.js";
import { resolveUnipileAccountId } from "./lib/unipile-account-resolver.js";
function calculateGrade(total) {
    if (total >= 80)
        return "elite";
    if (total >= 60)
        return "hot";
    if (total >= 40)
        return "warm";
    return "cold";
}
function calculateProfileScore(lead) {
    let score = 0;
    // NOTE: custom_fields column does not exist in leads table, removed
    if (lead.profile_picture_url)
        score += 5;
    const parseArray = (value) => {
        if (Array.isArray(value))
            return value;
        if (typeof value === "string") {
            try {
                const parsed = JSON.parse(value);
                return Array.isArray(parsed) ? parsed : [];
            }
            catch {
                return [];
            }
        }
        return [];
    };
    const experience = parseArray(lead.experience);
    if (experience.length >= 2)
        score += 10;
    const skills = parseArray(lead.skills);
    if (skills.length > 0) {
        const hasEndorsedSkill = skills.some((item) => {
            if (!item || typeof item !== "object")
                return false;
            const row = item;
            return row.endorsed === true || Number(row.endorsement_count || 0) > 0;
        });
        if (hasEndorsedSkill)
            score += 5;
    }
    // NOTE: custom_fields does not exist in leads table, removed
    const isOpenProfile = lead.is_open_profile === 1;
    if (isOpenProfile)
        score += 10;
    const headline = String(lead.headline || "").toLowerCase();
    const industryKeywords = [
        "tech", "software", "ai", "data", "cloud", "digital", "marketing", "sales",
        "finance", "health", "medical", "consulting", "engineering", "product",
        "design", "dev", "developer", "ceo", "cto", "founder", "co-founder",
        "director", "manager", "lead", "head", "vp", "president"
    ];
    if (industryKeywords.some(keyword => headline.includes(keyword)))
        score += 5;
    return Math.min(score, 30);
}
function calculateEngagementScore(lead) {
    let score = 0;
    // NOTE: custom_fields does not exist in leads table, removed
    const hasAcceptedDate = lead.accepted_date;
    if (hasAcceptedDate)
        score += 5;
    if (lead.status === "replied")
        score += 10;
    const openCount = Number(lead.open_count ?? 0);
    score += Math.min(openCount * 2, 15);
    return Math.min(score, 30);
}
async function fetchUnipileJson(url) {
    const { apiKey } = getUnipileConfig();
    const res = await fetch(url, {
        headers: { accept: "application/json", "X-API-KEY": apiKey },
    });
    if (!res.ok)
        return null;
    return res.json();
}
function normalizeArray(data) {
    if (Array.isArray(data))
        return data;
    if (data && typeof data === "object") {
        const obj = data;
        for (const key of ["data", "items", "results", "records", "content", "posts", "comments", "reactions"]) {
            if (Array.isArray(obj[key]))
                return obj[key];
        }
        if (obj.$values && Array.isArray(obj.$values))
            return obj.$values;
    }
    return [];
}
async function calculateActivityScore(profileId, accountId) {
    const { apiUrl } = getUnipileConfig();
    let score = 0;
    // Fetch posts
    const postsRaw = await fetchUnipileJson(`${apiUrl}/api/v1/users/${encodeURIComponent(profileId)}/posts?account_id=${encodeURIComponent(accountId)}`);
    const posts = normalizeArray(postsRaw);
    const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const recent = posts.filter((p) => {
        const row = p;
        const d = new Date(String(row.parsed_datetime || row.created_at || row.date || 0));
        return !Number.isNaN(d.getTime()) && d.getTime() >= sevenDaysAgo;
    });
    if (recent.length > 0)
        score += 10;
    if (posts.length >= 5)
        score += 5;
    // FIXED: Add comment unique days scoring (matching v1 logic)
    // V1 awards +5 points if lead commented on 3+ unique days
    const commentsRaw = await fetchUnipileJson(`${apiUrl}/api/v1/users/${encodeURIComponent(profileId)}/comments?account_id=${encodeURIComponent(accountId)}`);
    const comments = normalizeArray(commentsRaw);
    const uniqueDays = new Set();
    comments.forEach((c) => {
        const row = c;
        const d = new Date(String(row.parsed_datetime || row.created_at || row.date || ""));
        if (!Number.isNaN(d.getTime())) {
            uniqueDays.add(d.toISOString().split("T")[0]);
        }
    });
    if (uniqueDays.size >= 3)
        score += 5;
    // Activity score max is 20 (posts: 10 + 5, comments unique days: 5)
    return Math.min(score, 20);
}
async function calculateIntentScore(profileId, accountId) {
    const { apiUrl } = getUnipileConfig();
    const [reactionsRaw, commentsRaw] = await Promise.all([
        fetchUnipileJson(`${apiUrl}/api/v1/users/${encodeURIComponent(profileId)}/reactions?account_id=${encodeURIComponent(accountId)}`),
        fetchUnipileJson(`${apiUrl}/api/v1/users/${encodeURIComponent(profileId)}/comments?account_id=${encodeURIComponent(accountId)}`),
    ]);
    const reactions = normalizeArray(reactionsRaw);
    const comments = normalizeArray(commentsRaw);
    const reactionScore = Math.min(reactions.length * 3, 10);
    const commentScore = Math.min(comments.length * 3, 10);
    return Math.min(reactionScore + commentScore, 20);
}
export async function calculateLeadScore(_db, input, log) {
    const lead = await queryOne("SELECT * FROM leads WHERE id = ? LIMIT 1", [input.lead_id]);
    if (!lead) {
        return { success: false, error: "Lead not found" };
    }
    const profileScore = calculateProfileScore(lead);
    const engagementScore = calculateEngagementScore(lead);
    // FIXED: Use correct column name 'profile_id' (was 'linkedin_profile_id' which doesn't exist)
    const profileId = lead.profile_id;
    let activityScore = 0;
    let intentScore = 0;
    if (profileId && input.account_id) {
        // Resolve caller's account_id (DB UUID or Unipile ID) so Unipile returns data for the right account.
        let unipileAccountId;
        try {
            unipileAccountId = (await resolveUnipileAccountId(input.account_id)).unipileAccountId;
        }
        catch (resolveErr) {
            // best-effort; fall through with zeros
        }
        try {
            [activityScore, intentScore] = await Promise.all([
                calculateActivityScore(profileId, unipileAccountId),
                calculateIntentScore(profileId, unipileAccountId),
            ]);
        }
        catch (e) {
            log.warn({ err: e }, "Activity/intent scoring skipped");
        }
    }
    const totalScore = profileScore + engagementScore + activityScore + intentScore;
    const grade = calculateGrade(totalScore);
    const breakdown = {
        profile_score: profileScore,
        engagement_score: engagementScore,
        activity_score: activityScore,
        intent_score: intentScore,
        total_score: totalScore,
        grade,
    };
    const existing = await queryOne("SELECT id, total_score, score_grade FROM lead_scores WHERE lead_id = ? LIMIT 1", [input.lead_id]);
    // FIXED: Track previous grade for return value
    const previousGrade = existing?.score_grade ?? null;
    const gradeChanged = previousGrade !== null && previousGrade !== grade;
    const workspaceId = input.workspace_id || lead.workspace_id || null;
    const now = new Date();
    if (existing) {
        await execute(`UPDATE lead_scores SET profile_score = ?, engagement_score = ?, activity_score = ?,
       intent_score = ?, total_score = ?, score_grade = ?, workspace_id = ?, last_scored_at = ?,
       updated_at = ? WHERE id = ?`, [
            profileScore, engagementScore, activityScore, intentScore,
            totalScore, grade, workspaceId, now, now,
            existing.id,
        ]);
    }
    else {
        await execute(`INSERT INTO lead_scores (id, lead_id, profile_score, engagement_score, activity_score,
       intent_score, total_score, score_grade, workspace_id, last_scored_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
            crypto.randomUUID(), input.lead_id, profileScore, engagementScore, activityScore,
            intentScore, totalScore, grade, workspaceId, now,
        ]);
    }
    // NOTE: phase_1_score, profile_score, score_grade are stored in the lead_scores table,
    // NOT in the leads table. The leads table has no such columns.
    // priority_tier IS a valid leads column, so update only that.
    await execute(`UPDATE leads SET priority_tier = ?, updated_at = ? WHERE id = ?`, [
        grade === "elite" || grade === "hot" ? "high" : "normal",
        now, input.lead_id,
    ]);
    log.info({ lead_id: input.lead_id, totalScore, grade, gradeChanged, previousGrade }, "Lead score calculated");
    // FIXED: Return grade_changed and previous_grade (matching v1 API response)
    return {
        success: true,
        lead_id: input.lead_id,
        scores: breakdown,
        grade_changed: gradeChanged,
        previous_grade: previousGrade,
    };
}
