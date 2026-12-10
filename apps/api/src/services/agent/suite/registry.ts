/**
 * The workspace-suite tool registry (migration 59). One flat list; names must be unique and none may reuse a name
 * of the Content Automation tools in ../tools.ts (a test checks both, and that the list parses).
 * Add a tool by appending to its domain file and listing it here.
 */
import type { SuiteTool } from "./kit.js";
import { TASK_TOOLS } from "./tools-tasks.js";
import { CRM_TOOLS } from "./tools-crm.js";
import { MESSAGE_TOOLS } from "./tools-messages.js";
import { DOC_FILE_TOOLS } from "./tools-docs.js";
import { CALENDAR_TOOLS } from "./tools-calendar.js";
import { INSIGHT_TOOLS } from "./tools-insights.js";
import { MEMORY_TOOLS } from "./tools-memory.js";
import { MEETING_NOTE_TOOLS } from "./tools-meeting-notes.js";
import { BRAIN_TOOLS } from "./tools-brain.js";
import { PROFILE_TOOLS } from "./tools-profile.js";
import { COPILOT_BUILD_TOOLS } from "./tools-copilot-build.js";
import { COPILOT_ICP_TOOLS } from "./tools-copilot-icp.js";
import { COPILOT_OVERVIEW_TOOLS } from "./tools-copilot-overview.js";
import { COPILOT_PLAN_TOOLS } from "./tools-copilot-plan.js";
import { BRAIN_CHECK_TOOLS } from "./tools-brain-check.js";
import { PROACTIVE_STEP_TOOLS } from "./tools-proactive-steps.js";
import { PROACTIVE_TOOLS } from "./tools-proactive.js";
import { PLAYBOOK_TOOLS } from "./tools-playbooks.js";
import { LEARNING_TOOLS } from "./tools-learning.js";
import { COPILOT_FLOW_TOOLS } from "./tools-copilot-flow.js";
import { RECRUIT_TOOLS } from "./tools-recruit.js";
import { AGENCY_TOOLS } from "./tools-recruit-agency.js";
import { CAREER_TOOLS } from "./tools-career.js";

export const TOOLS: SuiteTool<any>[] = [
    ...TASK_TOOLS,
    ...CRM_TOOLS,
    ...MESSAGE_TOOLS,
    ...DOC_FILE_TOOLS,
    ...CALENDAR_TOOLS,
    ...INSIGHT_TOOLS,
    ...MEMORY_TOOLS,
    ...MEETING_NOTE_TOOLS,
    ...BRAIN_TOOLS,
    ...PROFILE_TOOLS,
    // Xupy (migration 69): creation and edit tools, the ICP finder, overview and diagnosis, show me, plans. No tool here sends, starts, runs or deletes.
    ...COPILOT_BUILD_TOOLS,
    ...COPILOT_ICP_TOOLS,
    ...COPILOT_OVERVIEW_TOOLS,
    ...COPILOT_PLAN_TOOLS,
    ...BRAIN_CHECK_TOOLS,
    // the proactive Xupy (migration 71): briefing, setup score, alerts, the setup interview and the launch plan. Reads, drafts and proposals only.
    ...PROACTIVE_STEP_TOOLS,
    ...PROACTIVE_TOOLS,
    ...PLAYBOOK_TOOLS,
    // the learning loop (migration 72): reads, one draft and one scan that only writes proposals. Nothing here applies, sends or starts anything.
    ...LEARNING_TOOLS,
    // the campaign setup flow (feature flag XUPY_SETUP_FLOW, off by default: with the flag off these are neither offered nor run, see setup-flow.ts)
    ...COPILOT_FLOW_TOOLS,
    // Plutomis Recruit (feature flag RECRUITER_SUITE per workspace, off by default: with it off these are neither offered nor run, see tools-recruit.ts)
    ...RECRUIT_TOOLS,
    // Recruit agency mode (offered only for a workspace in agency mode, see tools-recruit-agency.ts)
    ...AGENCY_TOOLS,
    // Plutomis Career (feature flag CAREERS_SUITE, off by default: with it off these are neither offered nor run, see tools-career.ts)
    ...CAREER_TOOLS,
];
