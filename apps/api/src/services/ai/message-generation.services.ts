import { query, queryOne, execute } from "@plutomis/db";
import { groqChatJson, GROQ_JSON_MODEL } from "./groq.js";
function asStringArray(value) {
    if (Array.isArray(value)) {
        return value.filter((v) => typeof v === "string");
    }
    return [];
}
function analysisFromRow(row) {
    if (!row)
        return null;
    const data = (row.analysisData ?? {});
    return {
        pain_points: asStringArray(row.painPoints ?? data.pain_points),
        interests: asStringArray(data.interests),
        communication_style: typeof data.communication_style === "string" ? data.communication_style : undefined,
        buying_signals: asStringArray(row.buyingSignals ?? data.buying_signals),
        concerns: asStringArray(data.concerns),
    };
}
export async function generateAIFullMessage(_db, input, log) {
    const lead = await queryOne("SELECT * FROM leads WHERE id = ?", [input.lead_id]);
    if (!lead)
        throw new Error("Lead not found");
    const campaign = await queryOne("SELECT * FROM campaigns WHERE id = ?", [input.campaign_id]);
    const profileAnalysis = await queryOne("SELECT * FROM lead_profile_analysis WHERE lead_id = ?", [input.lead_id]);
    const signals = await query("SELECT * FROM intent_signals WHERE lead_id = ? ORDER BY detected_at DESC LIMIT 5", [input.lead_id]);
    const workspaceId = lead.workspaceId ?? campaign?.workspaceId;
    let provenPatterns = [];
    if (workspaceId) {
        const patterns = await query("SELECT * FROM message_variations WHERE campaign_id = ? AND workspace_id = ? LIMIT 5", [input.campaign_id, workspaceId]);
        provenPatterns = patterns.map((p) => ({
            content: p.messageContent ?? "",
            angle: p.messageType ?? "",
            performance: 0.75,
        }));
    }
    const personalizationLevel = input.personalization_level ?? "enhanced";
    const profile = analysisFromRow(profileAnalysis ?? undefined);
    const prompt = `You are an expert LinkedIn message copywriter. Generate a highly personalized message using ALL available context.

Message Type: ${input.message_type || "follow_up"}
Personalization Level: ${personalizationLevel}

LEAD CONTEXT:
${lead.firstName ?? ""} ${lead.lastName ?? ""}
Company: ${lead.company ?? "Unknown"}
Title: ${lead.title ?? "Unknown"}
Industry: ${lead.industry ?? "General"}
${lead.headline ? `Headline: ${lead.headline}` : ""}

${profile ? `PROFILE ANALYSIS:
- Pain Points: ${profile.pain_points.join(", ") || "Unknown"}
- Interests: ${profile.interests.join(", ") || "Unknown"}
- Communication Style: ${profile.communication_style || "Unknown"}
- Buying Signals: ${profile.buying_signals.join(", ") || "None"}
- Concerns: ${profile.concerns.join(", ") || "None"}` : ""}

${signals.length > 0 ? `RECENT SIGNALS:\n- ${signals.map((s) => s.signalType).join("\n- ")}` : ""}

${provenPatterns.length > 0 ? `PROVEN PATTERNS:\n${provenPatterns.map((p) => `- "${p.content}" (${p.angle})`).join("\n")}` : ""}

${campaign ? `CAMPAIGN:\n- Name: ${campaign.name}\n- Template hint: ${campaign.messageTemplate ?? "N/A"}` : ""}

Return JSON only:
{
  "content": "the message text",
  "angle": "social_proof|authority|reciprocity|urgency|personalization",
  "personalization_hooks_used": ["hook1"],
  "expected_performance": 0.75
}`;
    const result = await groqChatJson({
        prompt,
        log,
    });
    return {
        message_id: crypto.randomUUID(),
        content: result.content,
        angle: result.angle,
        personalization_hooks_used: result.personalization_hooks_used ?? [],
        expected_performance: result.expected_performance ?? 0.7,
        personalization_level: personalizationLevel,
        profile_analysis_used: !!profileAnalysis,
    };
}
export async function generateAILimitedMessage(_db, input) {
    const campaign = await queryOne("SELECT * FROM campaigns WHERE id = ?", [input.campaign_id]);
    const { first_name, company, title, industry } = input.available_data;
    const prompt = `You are an expert LinkedIn message copywriter. Generate a single personalized message.

Message Type: ${input.message_type || "follow_up"}
Lead Information:
- Name: ${first_name || "Unknown"}
- Company: ${company || "Unknown"}
- Title: ${title || "Unknown"}
- Industry: ${industry || "General"}

${campaign ? `Campaign Context:\n- Name: ${campaign.name}\n- Template: ${campaign.messageTemplate ?? "N/A"}` : ""}

Return JSON only:
{
  "content": "the generated message text",
  "angle": "social_proof|authority|reciprocity|urgency|personalization",
  "expected_performance": 0.7
}`;
    const result = await groqChatJson({ prompt });
    return {
        message_id: crypto.randomUUID(),
        content: result.content,
        angle: result.angle,
        expected_performance: result.expected_performance ?? 0.65,
        personalization_level: "basic",
    };
}
async function generateVariationsWithGroq(count, message_type, context) {
    const prompt = `You are an expert LinkedIn message copywriter. Generate ${count} message variations for A/B testing.

Message Type: ${message_type}
${context.reason ? `Regeneration reason: ${context.reason}` : ""}
${context.campaign ? `Campaign: ${context.campaign.name}` : ""}
${context.lead ? `Lead: ${context.lead.firstName ?? ""} ${context.lead.lastName ?? ""}\nCompany: ${context.lead.company ?? "Unknown"}\nTitle: ${context.lead.title ?? "Unknown"}` : "Lead: Anonymous"}
${context.existing?.length ? `Existing variations to improve on:\n${context.existing.map((v) => `- "${v.content}" (${v.angle}, perf ${v.performance})`).join("\n")}` : ""}
${context.performanceData ? `Poor performance context — avg ${context.performanceData.avg_performance.toFixed(2)}` : ""}

Return JSON only:
{
  "variations": [
    { "content": "text", "angle": "social_proof|authority|reciprocity|urgency|personalization", "expected_performance": 0.7 }
  ]
}`;
    const result = await groqChatJson({
        prompt,
        model: GROQ_JSON_MODEL,
    });
    return (result.variations ?? []).slice(0, count);
}
export async function generateMessageVariations(_db, input) {
    const count = input.count ?? 3;
    const messageType = input.message_type ?? "follow_up";
    const campaign = await queryOne("SELECT * FROM campaigns WHERE id = ?", [input.campaign_id]);
    let lead = null;
    if (input.lead_id) {
        const row = await queryOne("SELECT * FROM leads WHERE id = ?", [input.lead_id]);
        lead = row ?? null;
    }
    const variations = await generateVariationsWithGroq(count, messageType, {
        campaign: campaign ? { name: campaign.name ?? "", messageTemplate: campaign.messageTemplate } : null,
        lead,
    });
    const stored = [];
    const leadIdForStore = input.lead_id ?? lead?.id;
    for (const variation of variations) {
        const variationId = crypto.randomUUID();
        if (leadIdForStore) {
            try {
                await execute(`INSERT INTO message_variations (id, workspace_id, lead_id, campaign_id, message_type, message_content, llm_used)
           VALUES (?, ?, ?, ?, ?, ?, ?)`, [variationId, input.workspace_id, leadIdForStore, input.campaign_id, messageType, variation.content, GROQ_JSON_MODEL]);
            }
            catch {
                // still return variation if persistence fails
            }
        }
        stored.push({
            variation_id: variationId,
            content: variation.content,
            angle: variation.angle,
            expected_performance: variation.expected_performance,
            score: variation.expected_performance,
        });
    }
    return { variations: stored };
}
export async function regenerateMessageVariations(_db, input) {
    const count = input.count ?? 3;
    const messageType = input.message_type ?? "follow_up";
    let whereClause = "campaign_id = ?";
    const params = [input.campaign_id];
    if (input.lead_id) {
        whereClause += " AND lead_id = ?";
        params.push(input.lead_id);
    }
    const existingRows = await query(`SELECT * FROM message_variations WHERE ${whereClause} LIMIT 10`, params);
    let performanceData;
    if (input.reason === "poor_performance") {
        const outcomes = await query("SELECT * FROM campaign_outcomes WHERE campaign_id = ? LIMIT 10", [input.campaign_id]);
        if (outcomes.length > 0) {
            const rates = outcomes.map((o) => o.replyRate ?? 0);
            performanceData = {
                avg_performance: rates.reduce((a, b) => a + b, 0) / rates.length,
                lowest_performers: outcomes.slice(0, 3).map((o) => ({
                    content: String(o.finalStatus ?? "outcome"),
                    performance: o.replyRate ?? 0,
                })),
            };
        }
    }
    const campaign = await queryOne("SELECT * FROM campaigns WHERE id = ?", [input.campaign_id]);
    let lead = null;
    if (input.lead_id) {
        const row = await queryOne("SELECT * FROM leads WHERE id = ?", [input.lead_id]);
        lead = row ?? null;
    }
    const variations = await generateVariationsWithGroq(count, messageType, {
        campaign: campaign ? { name: campaign.name ?? "", messageTemplate: campaign.messageTemplate } : null,
        lead,
        reason: input.reason,
        existing: existingRows.map((v) => ({
            content: v.messageContent ?? "",
            angle: v.messageType ?? "",
            performance: 0.5,
        })),
        performanceData,
    });
    const stored = [];
    const leadIdForStore = input.lead_id ?? lead?.id;
    for (const variation of variations) {
        const variationId = crypto.randomUUID();
        if (leadIdForStore) {
            try {
                await execute(`INSERT INTO message_variations (id, workspace_id, lead_id, campaign_id, message_type, message_content, llm_used)
           VALUES (?, ?, ?, ?, ?, ?, ?)`, [variationId, input.workspace_id, leadIdForStore, input.campaign_id, messageType, variation.content, GROQ_JSON_MODEL]);
            }
            catch {
                // ignore
            }
        }
        stored.push({
            variation_id: variationId,
            content: variation.content,
            angle: variation.angle,
            expected_performance: variation.expected_performance,
            score: variation.expected_performance,
        });
    }
    return { variations: stored, reason: input.reason };
}
export async function classifyMessageIntent(input) {
    const prompt = `You are an expert at analyzing LinkedIn message intent. Classify the following message.

Sender: ${input.sender_name || "Unknown"}

Message Content:
"${input.message}"

Return JSON only:
{
  "intent": "positive|negative|neutral|meeting_request|objection|unsubscribe",
  "confidence": 0.85,
  "key_phrases": ["phrase1"],
  "recommended_action": "schedule_meeting|handle_objection|mark_converted|continue_sequence|archive_lead",
  "reasoning": "brief explanation",
  "category": "engagement"
}`;
    const result = await groqChatJson({ prompt });
    return {
        intent: result.intent,
        confidence: result.confidence,
        key_phrases: result.key_phrases ?? [],
        recommended_action: result.recommended_action,
        reasoning: result.reasoning,
        category: result.category ?? "engagement",
    };
}
export async function extractKeyPhrases(_db, input) {
    const analysisType = input.analysis_type ?? "lead_intelligence";
    const prompt = `You are an expert NLP analyst. Extract key phrases and topics from the following LinkedIn message.

Analysis Type: ${analysisType}
Sender: ${input.sender_name || "Unknown"}

Message Content:
"${input.message}"

Return JSON only:
{
  "key_phrases": [{ "phrase": "example phrase", "category": "pain_point|buying_signal|interest|need|objection", "confidence": 0.8 }],
  "topics": ["topic1"],
  "sentiment": "positive|negative|neutral|frustrated|enthusiastic|interested",
  "summary": "brief summary"
}`;
    const result = await groqChatJson({ prompt });
    const storedPhrases = [];
    const messageId = input.message_id ?? crypto.randomUUID();
    for (const phrase of result.key_phrases ?? []) {
        const phraseId = crypto.randomUUID();
        try {
            await execute(`INSERT INTO key_phrases (id, workspace_id, message_id, lead_id, phrase, category, confidence)
         VALUES (?, ?, ?, ?, ?, ?, ?)`, [
                phraseId,
                input.workspace_id,
                messageId,
                input.lead_id ?? null,
                phrase.phrase,
                phrase.category,
                phrase.confidence,
            ]);
            storedPhrases.push({
                phrase_id: phraseId,
                phrase: phrase.phrase,
                category: phrase.category,
                confidence: phrase.confidence,
            });
        }
        catch {
            storedPhrases.push({
                phrase_id: phraseId,
                phrase: phrase.phrase,
                category: phrase.category,
                confidence: phrase.confidence,
            });
        }
    }
    return {
        key_phrases: storedPhrases,
        entities: result.topics ?? [],
        topics: result.topics ?? [],
        sentiment: result.sentiment,
        summary: result.summary,
    };
}
export async function scoreMessageQuality(_db, input) {
    const benchmarkType = input.benchmark_type ?? input.channel ?? "follow_up";
    let benchmarkBlock = "";
    if (input.campaign_id) {
        const patterns = await query(`SELECT * FROM message_variations WHERE campaign_id = ? AND message_type = ? ORDER BY created_at DESC LIMIT 5`, [input.campaign_id, benchmarkType]);
        if (patterns.length > 0) {
            benchmarkBlock = `HIGH-PERFORMING PATTERNS:\n${patterns.map((p) => `- "${p.messageContent}"`).join("\n")}`;
        }
    }
    const prompt = `You are an expert LinkedIn message quality analyst. Score the following message.

Message to Score:
"${input.message}"

Benchmark Type: ${benchmarkType}
${benchmarkBlock}

Return JSON only:
{
  "overall_score": 0.75,
  "dimensions": {
    "personalization": { "score": 0.8, "feedback": "..." },
    "clarity": { "score": 0.8, "feedback": "..." },
    "value_proposition": { "score": 0.7, "feedback": "..." },
    "cta_strength": { "score": 0.7, "feedback": "..." }
  },
  "improvements": ["suggestion 1"]
}`;
    const result = await groqChatJson({ prompt });
    const overall = result.overall_score ?? 0;
    const dimensions = result.dimensions ?? {};
    return {
        quality_score: Math.round(overall * 100),
        overall_score: overall,
        readability: Math.round((dimensions.clarity?.score ?? overall) * 100),
        personalization: Math.round((dimensions.personalization?.score ?? overall) * 100),
        call_to_action: Math.round((dimensions.cta_strength?.score ?? overall) * 100),
        value_proposition: Math.round((dimensions.value_proposition?.score ?? overall) * 100),
        dimensions,
        improvements: result.improvements ?? [],
    };
}
