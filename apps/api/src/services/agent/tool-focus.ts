/**
 * Which tools the model is offered on a turn. Xupy has ~96 tools (about 21k tokens of definitions). With all of them in view a small model
 * wandered: asked for a campaign it loaded a post-writing skill and listed post formulas, and asked to "set up my workspace" it only proposed the
 * Trends and Posts settings. So a request about building outreach (sheets, campaigns, templates, bots, the profile) is offered the build tools plus a
 * few always-useful reads, and a request about posts and trends is offered the content tools. When the request is not clearly one of these, or
 * mentions both, every tool is offered, as before. Roles are enforced elsewhere (filterToolDefsForRole and the pipeline on every call).
 *
 * With the token diet's work-focus switched on (token-diet.ts) there is a third focus, "work", for a plain request about tasks, the CRM, messages,
 * meetings, meeting notes or files: those tools plus the always-useful reads, about 50 tools instead of 96. It is only chosen when the message has none
 * of the build or content words, so anything that touches campaigns, sheets, posts or the setup gets the same tools as before. With it on, a message
 * that is clearly about one kind of work also decides for itself even right after a message of another kind ("mark the tenth task as done" after a
 * funnel question used to inherit the funnel's build focus and was offered no task tool). With every flag off nothing here differs from before.
 */
import { DIET_OFF, type DietFlags } from "./token-diet.js";

const ALWAYS = new Set([
    "get_setup", "get_business_profile", "search_workspace", "open_screen", "recall_memory", "propose_memory", "get_workspace_overview", "get_briefing",
    "get_setup_score", "list_alerts", "list_docs", "read_doc",
]);

const BUILD = new Set([
    "create_lead_sheet", "update_lead_sheet", "create_campaign_draft", "update_campaign", "create_campaign_funnel", "create_template", "update_template",
    "propose_bot_config", "propose_booking_setup", "propose_plan", "propose_profile_changes", "propose_setup_changes", "add_icp_segment", "plan_outreach_in_a_box",
    "begin_interview", "save_interview_answer", "finish_interview", "analyze_best_customers", "suggest_keywords", "count_matching_leads", "list_campaigns",
    "explain_campaign", "diagnose_funnel", "get_funnel", "list_meeting_types", "check_setup_against_sops", "run_brain_check", "list_brain_findings",
    "propose_profile_from_sops", "import_sop_from_text", "create_doc", "append_to_doc", "set_doc_ai_use", "get_campaign_stats", "list_bot_waiting", "get_bot_draft",
    // the campaign setup flow (XUPY_SETUP_FLOW)
    "discover_setup", "ask_choice", "list_lead_sheets", "list_templates", "list_follow_up_sops", "get_campaign_definition", "list_follow_ups", "use_ai_for_follow_up", "edit_follow_up_goal", "use_fixed_follow_up",
    "edit_follow_up_text", "edit_follow_up_timing", "attach_lead_sheet", "detach_lead_sheet", "edit_campaign_hours", "duplicate_campaign",
    // Plutomis Recruit (dropped again for a workspace without RECRUITER_SUITE, see suite/tools-recruit.ts)
    "list_recruit_jobs", "draft_recruit_job", "explain_candidate_fit", "suggest_candidate_search", "candidate_outreach_facts",
]);

/** Day-to-day work with what already exists: tasks, CRM, inbox, calendar, meeting notes, docs, files and the numbers of a campaign. Read-mostly, never setup. */
const WORK = new Set([
    "list_tasks", "create_task", "update_task", "comment_on_task", "delete_task",
    "search_crm", "get_person", "list_deals", "list_pipelines", "update_person", "add_crm_note", "create_deal", "move_deal",
    "list_message_channels", "search_messages", "read_message_thread", "draft_message",
    "list_meetings", "list_meeting_types", "find_free_slots", "propose_booking",
    "search_meeting_notes", "get_meeting_note", "list_note_actions", "propose_followups",
    "list_campaigns", "get_campaign_stats", "get_funnel", "list_bot_waiting", "get_bot_draft",
    "create_doc", "append_to_doc", "suggest_doc_edit", "list_files", "read_file",
    // Recruit agency mode: day-to-day agency work (dropped again for a workspace that is not in agency mode, see suite/tools-recruit-agency.ts)
    "list_recruit_clients", "draft_recruit_client", "submission_note_facts", "find_hiring_companies", "placements_summary",
]);

const CONTENT = new Set([
    "list_trends", "get_trend", "list_posts", "create_post_from_trend", "create_post", "list_post_options", "get_post", "revise_post", "run_trend_scan",
    "load_skill", "propose_setup_changes", "suggest_doc_edit", "list_canvases", "read_canvas", "propose_canvas_changes",
]);

const BUILD_WORDS = /\b(set ?-?up|setup|set me up|campaigns?|lead ?(sheets?|lists?)|sequences?|follow[- ]?ups?|connection (notes?|requests?)|outreach|templates?|reply bot|booking|meeting types?|icp|ideal customers?|segments?|business profile|sops?|onboard\w*|launch|workspace|daily leads|decision makers?|funnel|inmail)\b/i;
const CONTENT_WORDS = /\b(posts?|trends?|trending|feed|comments?|hooks?|formulas?|carousel|thread|content calendar|write me a post|draft a post|linkedin content)\b/i;

const WORK_WORDS = /\b(tasks?|to-?dos?|crm|deals?|pipelines?|repl(?:y|ies|ied)|inbox|messages?|dms?|meetings?|calendar|transcripts?|notes?|files?|contacts?|prospects?)\b/i;
// areas whose tools are not in the work set: a message that names one stays on "all" even when it also says "note" or "meeting"
const NOT_WORK_WORDS = /\b(playbooks?|canvas(?:es)?|brain|learning|experiments?|improvements?|ai quality|setup score)\b/i;

const nameOf = (def: any): string => String(def?.function?.name ?? def?.name ?? "");

const focusOfText = (text: string, workFocus = false): Focus => {
    const build = BUILD_WORDS.test(text);
    const content = CONTENT_WORDS.test(text);
    if (build && !content) return "build";
    if (content && !build) return "content";
    if (!build && !content && workFocus && WORK_WORDS.test(text) && !NOT_WORK_WORDS.test(text)) return "work";
    return "all";
};

export type Focus = "build" | "content" | "work" | "all";

const setOf = (focus: Focus): Set<string> | null => (focus === "build" ? BUILD : focus === "work" ? WORK : focus === "content" ? CONTENT : null);

/** The tools the assistant called in the person's last two turns (the stored history keeps them on the assistant messages). */
function recentToolNames(history: any[]): string[] {
    const list = history ?? [];
    let seenUsers = 0;
    let from = 0;
    for (let i = list.length - 1; i >= 0; i--) {
        if (list[i]?.role === "user" && ++seenUsers === 2) { from = i; break; }
    }
    const out: string[] = [];
    for (const m of list.slice(from)) {
        if (m?.role !== "assistant" || !Array.isArray(m.tool_calls)) continue;
        for (const c of m.tool_calls) if (c?.function?.name) out.push(String(c.function.name));
    }
    return out;
}

/**
 * This message decides when it is clearly one kind of work; otherwise the person's previous message does ("yes, do it" keeps the focus of what came
 * before). An inherited focus is only used when it still fits the conversation: when the last two turns called a tool that focus does not offer
 * (a task tool right after a funnel question), or when this message itself names tasks, deals, the inbox, meetings or files, the focus is "all".
 */
export function focusOf(userMessage: string, history: any[], flags: DietFlags = DIET_OFF): Focus {
    const now = focusOfText(userMessage ?? "", flags.workFocus);
    if (now !== "all") return now;
    const previous = [...(history ?? [])].reverse().find((m) => m?.role === "user" && typeof m.content === "string");
    const inherited = previous ? focusOfText(previous.content, flags.workFocus) : "all";
    const keep = setOf(inherited);
    if (!keep) return "all";
    if (inherited !== "work" && WORK_WORDS.test(userMessage ?? "")) return "all";
    if (recentToolNames(history).some((n) => !keep.has(n) && !ALWAYS.has(n))) return "all";
    return inherited;
}

export function focusTools<T>(tools: T[], userMessage: string, history: any[], flags: DietFlags = DIET_OFF): T[] {
    const focus = focusOf(userMessage, history, flags);
    if (focus === "all") return tools;
    const keep = focus === "build" ? BUILD : focus === "work" ? WORK : CONTENT;
    return tools.filter((t) => ALWAYS.has(nameOf(t)) || keep.has(nameOf(t)));
}

/** The tool names each focus offers (for tests and measurements). */
export const FOCUS_TOOL_SETS = { always: ALWAYS, build: BUILD, work: WORK, content: CONTENT } as const;

/** A message that asks for something to be made or changed. A plain question about what exists ("how is the funnel doing") does not. */
const BUILD_ACTION = /\b(set ?-?up|setup|set me up|create|build|make|draft|write|add|update|change|edit|rewrite|replace|launch|start|plan|configure|import|generate|propose|suggest|improve|fix|connect|turn on|switch on|enable|i need|i want|i'd like|help me|give me|can you|could you|please|let's|lets)\b/i;
const QUESTION_START = /^\s*(how|what|which|who|whom|when|where|why|is|are|was|were|do|does|did|show|list|tell me|explain|compare|summari[sz]e)\b/i;

/**
 * Whether this turn needs the larger build model. Without the build-routing flag that is every turn with the build focus (as before). With it, a
 * build-focus turn goes to the larger model when the message asks for something to be made or changed. A plain question about what exists ("how is the
 * funnel doing", "what is wrong with my campaign?") goes to the everyday model. Anything that is neither (a bare "yes", "the first one", an answer
 * such as "we sell recruiting software") carries no verb of its own, so the person's previous message decides. When unsure it picks the larger model.
 */
export function needsBuildModel(userMessage: string, history: any[], flags: DietFlags = DIET_OFF): boolean {
    if (focusOf(userMessage, history, flags) !== "build") return false;
    if (!flags.buildRouting) return true;
    const msg = userMessage ?? "";
    if (BUILD_ACTION.test(msg)) return true;
    if (/\?\s*$/.test(msg) || QUESTION_START.test(msg)) return false;
    const previous = [...(history ?? [])].reverse().find((m) => m?.role === "user" && typeof m.content === "string");
    return previous ? BUILD_ACTION.test(previous.content) : true;
}
