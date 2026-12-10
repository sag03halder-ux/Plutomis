/**
 * TanStack Query setup for new pages. Existing pages keep their own fetch
 * wrappers; nothing here migrates them.
 *
 * Query keys always start with a domain name and (for workspace data) carry the
 * workspace id, so switching workspace never shows another workspace's cache.
 */

import { QueryClient } from "@tanstack/react-query";
import { ApiError } from "@/lib/api/http";

/** Do not retry client errors (4xx): they will not change on a second try. */
function shouldRetry(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
  return failureCount < 2;
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 5 * 60_000,
      retry: shouldRetry,
      refetchOnWindowFocus: true,
    },
    mutations: {
      retry: false,
    },
  },
});

export const queryKeys = {
  /** The signed-in person's organization (people, invitations, seats). Not per workspace: it follows the person. */
  org: {
    all: ["org"] as const,
    current: ["org", "current"] as const,
    members: ["org", "members"] as const,
    seats: ["org", "seats"] as const,
  },
  /** Notifications belong to a user, not a workspace. */
  notifications: {
    all: (userId: string | null) => ["notifications", userId] as const,
    list: (userId: string | null) => ["notifications", userId, "list"] as const,
  },
  files: {
    all: (workspaceId: string | null) => ["files", workspaceId] as const,
    list: (workspaceId: string | null, params: object) => ["files", workspaceId, "list", params] as const,
    folders: (workspaceId: string | null) => ["files", workspaceId, "folders"] as const,
    config: (workspaceId: string | null) => ["files", workspaceId, "config"] as const,
  },
  search: {
    results: (workspaceId: string | null, q: string, mode: string) => ["search", workspaceId, mode, q] as const,
  },
  calendar: {
    all: (workspaceId: string | null) => ["calendar", workspaceId] as const,
    connections: (workspaceId: string | null) => ["calendar", workspaceId, "connections"] as const,
    calendars: (workspaceId: string | null, connectionId: string) => ["calendar", workspaceId, "calendars", connectionId] as const,
  },
  /** Bookings, meeting types, schedules and the booking page (api /api/v1/booking). */
  booking: {
    all: (workspaceId: string | null) => ["booking", workspaceId] as const,
    window: (workspaceId: string | null, params: unknown) => ["booking", workspaceId, "window", params] as const,
    list: (workspaceId: string | null, params: unknown) => ["booking", workspaceId, "list", params] as const,
    detail: (workspaceId: string | null, id: string) => ["booking", workspaceId, "detail", id] as const,
    meetingTypes: (workspaceId: string | null) => ["booking", workspaceId, "meeting-types"] as const,
    schedules: (workspaceId: string | null) => ["booking", workspaceId, "schedules"] as const,
    page: (workspaceId: string | null, userId: string | null) => ["booking", workspaceId, "page", userId] as const,
    external: (workspaceId: string | null, from: string, to: string) => ["booking", workspaceId, "external", from, to] as const,
  },
  tasks: {
    all: (workspaceId: string | null) => ["tasks", workspaceId] as const,
    lists: (workspaceId: string | null) => ["tasks", workspaceId, "list"] as const,
    list: (workspaceId: string | null, params: unknown) => ["tasks", workspaceId, "list", params] as const,
    detail: (workspaceId: string | null, id: string) => ["tasks", workspaceId, "detail", id] as const,
    projects: (workspaceId: string | null) => ["tasks", workspaceId, "projects"] as const,
  },
  comms: {
    all: (workspaceId: string | null) => ["comms", workspaceId] as const,
    conversations: (workspaceId: string | null, scope: "mine" | "browse") => ["comms", workspaceId, "conversations", scope] as const,
    unread: (workspaceId: string | null) => ["comms", workspaceId, "unread"] as const,
    messages: (workspaceId: string | null, conversationId: string) => ["comms", workspaceId, "messages", conversationId] as const,
    replies: (workspaceId: string | null, conversationId: string, rootId: string) =>
      ["comms", workspaceId, "replies", conversationId, rootId] as const,
    record: (workspaceId: string | null, type: string, id: string) => ["comms", workspaceId, "record", type, id] as const,
  },
  docs: {
    all: (workspaceId: string | null) => ["docs", workspaceId] as const,
    tree: (workspaceId: string | null) => ["docs", workspaceId, "tree"] as const,
    detail: (workspaceId: string | null, id: string) => ["docs", workspaceId, "detail", id] as const,
    versions: (workspaceId: string | null, id: string) => ["docs", workspaceId, "versions", id] as const,
    suggestions: (workspaceId: string | null, id: string) => ["docs", workspaceId, "suggestions", id] as const,
    aiUse: (workspaceId: string | null, id: string) => ["docs", workspaceId, "ai-use", id] as const,
    aiPreview: (workspaceId: string | null, id: string, job: string) => ["docs", workspaceId, "ai-preview", id, job] as const,
    aiConfig: (workspaceId: string | null) => ["docs", workspaceId, "ai-config"] as const,
    botTagSources: (workspaceId: string | null, campaignId: string | null) => ["docs", workspaceId, "bot-tag-sources", campaignId] as const,
  },
  /** CRM data is workspace data: every key carries the workspace id. */
  crm: {
    all: (workspaceId: string | null) => ["crm", workspaceId] as const,
    people: (workspaceId: string | null, req?: unknown) => ["crm", workspaceId, "people", req ?? null] as const,
    outreach: (workspaceId: string | null, req?: unknown) => ["crm", workspaceId, "outreach", req ?? null] as const,
    listOptions: (workspaceId: string | null) => ["crm", workspaceId, "list-options"] as const,
    person: (workspaceId: string | null, id: string) => ["crm", workspaceId, "person", id] as const,
    timeline: (workspaceId: string | null, id: string) => ["crm", workspaceId, "timeline", id] as const,
    companies: (workspaceId: string | null, req?: unknown) => ["crm", workspaceId, "companies", req ?? null] as const,
    company: (workspaceId: string | null, id: string) => ["crm", workspaceId, "company", id] as const,
    properties: (workspaceId: string | null, objectType?: string) => ["crm", workspaceId, "properties", objectType ?? "all"] as const,
    tags: (workspaceId: string | null) => ["crm", workspaceId, "tags"] as const,
    views: (workspaceId: string | null, objectType: string) => ["crm", workspaceId, "views", objectType] as const,
    pipelines: (workspaceId: string | null) => ["crm", workspaceId, "pipelines"] as const,
    deals: (workspaceId: string | null, filters?: unknown) => ["crm", workspaceId, "deals", filters ?? null] as const,
    backfill: (workspaceId: string | null) => ["crm", workspaceId, "backfill"] as const,
  },
  /** Meeting notes: recorded calls, transcripts and summaries (api /api/v1/meeting-notes). */
  meetingNotes: {
    all: (workspaceId: string | null) => ["meeting-notes", workspaceId] as const,
    list: (workspaceId: string | null, params: unknown) => ["meeting-notes", workspaceId, "list", params] as const,
    detail: (workspaceId: string | null, id: string | undefined) => ["meeting-notes", workspaceId, "detail", id] as const,
    settings: (workspaceId: string | null) => ["meeting-notes", workspaceId, "settings"] as const,
    devices: (workspaceId: string | null) => ["meeting-notes", workspaceId, "devices"] as const,
    calendarStatus: (workspaceId: string | null) => ["meeting-notes", workspaceId, "calendar-status"] as const,
    actions: (workspaceId: string | null, noteId: string | undefined) => ["meeting-notes", workspaceId, "actions", noteId] as const,
    recordActions: (workspaceId: string | null, scope: unknown) => ["meeting-notes", workspaceId, "record-actions", scope] as const,
  },
  /** Agent team memory (api /api/v1/agent/memory). */
  memory: {
    all: (workspaceId: string | null) => ["memory", workspaceId] as const,
    list: (workspaceId: string | null, params: unknown) => ["memory", workspaceId, "list", params] as const,
  },
  /** Warm intro: the routes to an investor (api /api/v1/fundraising/.../intro-path). */
  fundraisingIntro: {
    all: (workspaceId: string | null) => ["fundraising-intro", workspaceId] as const,
    path: (workspaceId: string | null, personId: string) => ["fundraising-intro", workspaceId, "path", personId] as const,
  },
  /** Funding suite, Raise (api /api/v1/funding/raise). */
  fundingRaise: {
    all: (workspaceId: string | null) => ["funding-raise", workspaceId] as const,
    profile: (workspaceId: string | null) => ["funding-raise", workspaceId, "profile"] as const,
    matches: (workspaceId: string | null, filters: unknown) => ["funding-raise", workspaceId, "matches", filters] as const,
    targets: (workspaceId: string | null) => ["funding-raise", workspaceId, "targets"] as const,
    cuts: (workspaceId: string | null) => ["funding-raise", workspaceId, "cuts"] as const,
    deck: (workspaceId: string | null) => ["funding-raise", workspaceId, "deck"] as const,
    summary: (workspaceId: string | null) => ["funding-raise", workspaceId, "summary"] as const,
  },
  funnel: {
    all: (workspaceId: string | null) => ["funnel", workspaceId] as const,
    run: (workspaceId: string | null, req: unknown) => ["funnel", workspaceId, "run", req] as const,
    saved: (workspaceId: string | null, filter?: unknown) => ["funnel", workspaceId, "saved", filter ?? null] as const,
    savedOne: (workspaceId: string | null, id: string | undefined) => ["funnel", workspaceId, "saved-one", id] as const,
    savedRun: (workspaceId: string | null, id: string | undefined, req: unknown) => ["funnel", workspaceId, "saved-run", id, req] as const,
    versions: (workspaceId: string | null, id: string | undefined) => ["funnel", workspaceId, "versions", id] as const,
    widget: (workspaceId: string | null) => ["funnel", workspaceId, "widget"] as const,
    qualified: (workspaceId: string | null, leadId: string) => ["funnel", workspaceId, "qualified", leadId] as const,
  },
  canvas: {
    all: (workspaceId: string | null) => ["canvas", workspaceId] as const,
    list: (workspaceId: string | null, archived: boolean) => ["canvas", workspaceId, "list", archived] as const,
    detail: (workspaceId: string | null, id: string | undefined) => ["canvas", workspaceId, "detail", id] as const,
  },
  /** The Brain check and the fill from SOPs (api /api/v1/brain-check). */
  brainCheck: {
    all: (workspaceId: string | null) => ["brain-check", workspaceId] as const,
    overview: (workspaceId: string | null) => ["brain-check", workspaceId, "overview"] as const,
    summary: (workspaceId: string | null) => ["brain-check", workspaceId, "summary"] as const,
    findings: (workspaceId: string | null, status: string) => ["brain-check", workspaceId, "findings", status] as const,
    fill: (workspaceId: string | null) => ["brain-check", workspaceId, "fill"] as const,
  },
  /** The learning loop and the AI quality view (api /api/v1/learning). */
  learning: {
    all: (workspaceId: string | null) => ["learning", workspaceId] as const,
    overview: (workspaceId: string | null) => ["learning", workspaceId, "overview"] as const,
    summary: (workspaceId: string | null) => ["learning", workspaceId, "summary"] as const,
    signals: (workspaceId: string | null, status: string) => ["learning", workspaceId, "signals", status] as const,
    proposals: (workspaceId: string | null, status: string) => ["learning", workspaceId, "proposals", status] as const,
    experiments: (workspaceId: string | null) => ["learning", workspaceId, "experiments"] as const,
    quality: (workspaceId: string | null, days: number) => ["learning", workspaceId, "quality", days] as const,
  },
  /** The shared Business Profile (api /api/v1/business-profile). */
  businessProfile: {
    all: (workspaceId: string | null) => ["business-profile", workspaceId] as const,
    view: (workspaceId: string | null) => ["business-profile", workspaceId, "view"] as const,
    versions: (workspaceId: string | null) => ["business-profile", workspaceId, "versions"] as const,
  },
  /** Bot configuration and knowledge. `scope` is "workspace" or a campaign id. */
  bot: {
    all: (workspaceId: string | null) => ["bot", workspaceId] as const,
    config: (workspaceId: string | null, scope: string) => ["bot", workspaceId, "config", scope] as const,
    effective: (workspaceId: string | null, scope: string, use: string) => ["bot", workspaceId, "effective", scope, use] as const,
    versions: (workspaceId: string | null, scope: string) => ["bot", workspaceId, "versions", scope] as const,
    sources: (workspaceId: string | null, scope: string) => ["bot", workspaceId, "sources", scope] as const,
    items: (workspaceId: string | null, scope: string) => ["bot", workspaceId, "items", scope] as const,
    attachable: (workspaceId: string | null, scope: string, params: unknown) => ["bot", workspaceId, "attachable", scope, params] as const,
    health: (workspaceId: string | null) => ["bot", workspaceId, "health"] as const,
    /** The review queue (phase B1b). All keys sit under bot.all so a config change refreshes them too. */
    waiting: (workspaceId: string | null, scope: string) => ["bot", workspaceId, "waiting", scope] as const,
    drafts: (workspaceId: string | null, params: unknown) => ["bot", workspaceId, "drafts", params] as const,
    handoffs: (workspaceId: string | null, params: unknown) => ["bot", workspaceId, "handoffs", params] as const,
    sandboxCases: (workspaceId: string | null, scope: string) => ["bot", workspaceId, "sandbox", "cases", scope] as const,
    sandboxGate: (workspaceId: string | null, scope: string) => ["bot", workspaceId, "sandbox", "gate", scope] as const,
    /** Assist, guard rails and performance (phase B2/B4). Under bot.all so a config change refreshes them. */
    autonomy: (workspaceId: string | null, scope: string) => ["bot", workspaceId, "autonomy", scope] as const,
    assistGate: (workspaceId: string | null, scope: string) => ["bot", workspaceId, "assist-gate", scope] as const,
    samples: (workspaceId: string | null, params: unknown) => ["bot", workspaceId, "samples", params] as const,
    metrics: (workspaceId: string | null, scope: string, days: number) => ["bot", workspaceId, "metrics", scope, days] as const,
    autonomyEvents: (workspaceId: string | null, scope: string) => ["bot", workspaceId, "autonomy-events", scope] as const,
  },
  /** The unified inbox list and AI helpers (api /api/v1/inbox/conversations). */
  inbox: {
    all: (workspaceId: string | null) => ["inbox", workspaceId] as const,
    list: (workspaceId: string | null, params: unknown) => ["inbox", workspaceId, "list", params] as const,
    summary: (workspaceId: string | null, id: string, lastMessageAt: string) => ["inbox", workspaceId, "summary", id, lastMessageAt] as const,
    messages: (workspaceId: string | null, id: string) => ["inbox", workspaceId, "messages", id] as const,
    draft: (workspaceId: string | null, id: string) => ["inbox", workspaceId, "draft", id] as const,
  },
  /** Unified email inbox (api /api/v1/inbox/email). */
  emailInbox: {
    all: (workspaceId: string | null) => ["email-inbox", workspaceId] as const,
    accounts: (workspaceId: string | null) => ["email-inbox", workspaceId, "accounts"] as const,
    counts: (workspaceId: string | null) => ["email-inbox", workspaceId, "counts"] as const,
    threads: (workspaceId: string | null, params: unknown) => ["email-inbox", workspaceId, "threads", params] as const,
    thread: (workspaceId: string | null, id: string) => ["email-inbox", workspaceId, "thread", id] as const,
    personRow: (workspaceId: string | null, id: string) => ["email-inbox", workspaceId, "person-row", id] as const,
    drafts: (workspaceId: string | null) => ["email-inbox", workspaceId, "drafts"] as const,
  },
  workspace: {
    all: (workspaceId: string | null) => ["workspace", workspaceId] as const,
    members: (workspaceId: string | null) => ["workspace", workspaceId, "members"] as const,
  },
};
