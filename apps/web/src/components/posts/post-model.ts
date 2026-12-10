/**
 * Shared model for the unified Posts page.
 *
 * Status model:
 *   Generated posts:   draft → review → scheduled → published   (rejected also possible)
 *   Scheduled posts:   draft | scheduled | publishing | published | failed | cancelled
 *
 * Approving an AI draft copies it into a scheduled_posts row (generated_posts.scheduled_post_id points at it) and the publisher only reads that
 * row. So an approved AI post is shown once, as the AI post, with the status, text and time of its scheduled row: the copy is not listed again
 * as "Written by you", and a published or failed AI post says so.
 *
 * Both sources are normalized into `UnifiedPost` by `toUnifiedPosts()` so the
 * page, rows and detail sheet never branch on the raw API shapes.
 */

import type { GeneratedPost, GeneratedPostStatus } from "@/lib/api/trends-api";

export type UnifiedStatus = GeneratedPostStatus | "publishing" | "failed" | "cancelled";

export interface UnifiedPost {
  id: string;
  source: "generated" | "scheduled";
  content: string;
  status: UnifiedStatus;
  createdAt: string | null;
  scheduledFor: string | null;
  timezone: string | null;
  linkedinAccountId: string | null;
  externalLink: string | null;
  attachments: string[] | null;
  errorMessage: string | null;
  /** AI posts only: the scheduled_posts row an approved draft was copied into (the one the publisher sends). */
  scheduledPostId: string | null;
  // Generated-only metadata:
  trendId: string | null;
  templateId: string | null;
  primaryTopic: string | null;
  postType: string | null;
  modelUsed: string | null;
  generationTimeMs: number | null;
  rejectionReason: string | null;
  impressions: number;
  reactions: number;
  comments: number;
  shares: number;
  // Raw data for handlers:
  raw: GeneratedPost | null;
}

// ─── Status presentation ────────────────────────────────────────────────────

/** `dot` is the solid swatch, `chip` the tinted pill (light + dark). */
export const STATUS_CONFIG: Record<
  UnifiedStatus,
  { label: string; dot: string; chip: string }
> = {
  draft: {
    label: "Draft",
    dot: "bg-slate-400",
    chip: "bg-slate-500/10 text-slate-700 dark:text-slate-300 ring-slate-500/20",
  },
  review: {
    label: "Needs review",
    dot: "bg-blue-500",
    chip: "bg-blue-500/10 text-blue-700 dark:text-blue-300 ring-blue-500/25",
  },
  scheduled: {
    label: "Scheduled",
    dot: "bg-emerald-500",
    chip: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 ring-emerald-500/25",
  },
  publishing: {
    label: "Publishing",
    dot: "bg-amber-500 animate-pulse",
    chip: "bg-amber-500/10 text-amber-700 dark:text-amber-300 ring-amber-500/25",
  },
  published: {
    label: "Published",
    dot: "bg-violet-500",
    chip: "bg-violet-500/10 text-violet-700 dark:text-violet-300 ring-violet-500/25",
  },
  rejected: {
    label: "Rejected",
    dot: "bg-red-500",
    chip: "bg-red-500/10 text-red-700 dark:text-red-300 ring-red-500/25",
  },
  failed: {
    label: "Failed",
    dot: "bg-red-500",
    chip: "bg-red-500/10 text-red-700 dark:text-red-300 ring-red-500/25",
  },
  cancelled: {
    label: "Cancelled",
    dot: "bg-slate-300 dark:bg-slate-600",
    chip: "bg-muted text-muted-foreground ring-border",
  },
};

export type FilterValue = "all" | UnifiedStatus;

export const FILTERS: { value: FilterValue; label: string }[] = [
  { value: "all", label: "All" },
  { value: "review", label: "Review" },
  { value: "draft", label: "Drafts" },
  { value: "scheduled", label: "Scheduled" },
  { value: "publishing", label: "Publishing" },
  { value: "published", label: "Published" },
  { value: "rejected", label: "Rejected" },
];

/** Sections shown on the "All" filter, in display order. */
export const GROUPS: { key: string; label: string; statuses: UnifiedStatus[] }[] = [
  { key: "review", label: "Needs your review", statuses: ["review"] },
  { key: "upcoming", label: "Upcoming", statuses: ["scheduled", "publishing"] },
  { key: "drafts", label: "Drafts", statuses: ["draft"] },
  { key: "history", label: "History", statuses: ["published", "rejected", "failed", "cancelled"] },
];

// ─── Capabilities ───────────────────────────────────────────────────────────

export const isReviewable = (p: UnifiedPost) =>
  p.source === "generated" && (p.status === "draft" || p.status === "review");

/**
 * An approved AI post that has not started publishing. It can still be edited (text, time, account, link) and cancelled, which sends it back to
 * the drafts. Once the publisher has picked it up (publishing) it is locked.
 */
export const isScheduledAiPost = (p: UnifiedPost) =>
  p.source === "generated" && p.status === "scheduled" && !!p.scheduledPostId;

export const isCancellable = (p: UnifiedPost) =>
  (p.source === "scheduled" && (p.status === "scheduled" || p.status === "publishing")) || isScheduledAiPost(p);

/** Manual posts the Compose dialog can edit, and scheduled AI posts; publishing/published are locked. */
export const isEditable = (p: UnifiedPost) =>
  (p.source === "scheduled" &&
    (p.status === "draft" || p.status === "scheduled" || p.status === "failed")) ||
  isScheduledAiPost(p);

export const isDeletable = (p: UnifiedPost) =>
  p.source === "scheduled" &&
  (p.status === "draft" || p.status === "cancelled" || p.status === "failed");

// ─── Normalization ──────────────────────────────────────────────────────────

/** Minimal shape of a row from `feedApi.listScheduledPosts`. */
interface ScheduledRow {
  id?: string;
  $id?: string;
  text?: string | null;
  status?: string | null;
  created_at?: string | null;
  scheduled_time?: string | null;
  timezone?: string | null;
  linkedin_account_id?: string | null;
  external_link?: string | null;
  attachments?: string | null;
  error_message?: string | null;
}

const MANUAL_STATUSES: UnifiedStatus[] = ["draft", "scheduled", "publishing", "published", "failed", "cancelled"];

export function toUnifiedPosts(
  generated: GeneratedPost[],
  scheduled: ScheduledRow[],
): UnifiedPost[] {
  const rowsById = new Map<string, ScheduledRow>();
  for (const p of scheduled) {
    const id = p.id || p.$id;
    if (id) rowsById.set(id, p);
  }
  // The scheduled rows that are copies of approved AI drafts: shown through their AI post, never on their own.
  const copies = new Set<string>();

  const out: UnifiedPost[] = generated.map((g) => {
    const copyId = g.scheduled_post_id ?? null;
    if (copyId) copies.add(copyId);
    // Only an approved draft (status scheduled) follows its copy; a draft sent back to review keeps its own status.
    const row = g.status === "scheduled" && copyId ? rowsById.get(copyId) : undefined;
    const rowStatus = row?.status as UnifiedStatus | undefined;
    return {
    id: g.id,
    source: "generated",
    content: row?.text || g.content,
    status: rowStatus && MANUAL_STATUSES.includes(rowStatus) && rowStatus !== "draft" ? rowStatus : g.status,
    createdAt: g.created_at,
    scheduledFor: row?.scheduled_time || g.scheduled_for,
    timezone: row?.timezone || null,
    linkedinAccountId: row?.linkedin_account_id || g.linkedin_account_id,
    externalLink: row?.external_link || null,
    attachments: null,
    errorMessage: row?.error_message || null,
    scheduledPostId: copyId,
    trendId: g.trend_id,
    templateId: g.template_id,
    primaryTopic: g.primary_topic,
    postType: g.post_type,
    modelUsed: g.model_used,
    generationTimeMs: g.generation_time_ms,
    rejectionReason: g.rejection_reason,
    impressions: g.impressions,
    reactions: g.reactions,
    comments: g.comments,
    shares: g.shares,
    raw: g,
    };
  });

  const seen = new Set(out.map((u) => u.id));
  for (const p of scheduled) {
    const id = p.id || p.$id || "";
    // An approved AI draft's copy is already shown as its AI post.
    if (!id || seen.has(id) || copies.has(id)) continue;
    let attachments: string[] | null = null;
    try {
      if (p.attachments) attachments = JSON.parse(p.attachments);
    } catch {
      attachments = null;
    }
    out.push({
      id,
      source: "scheduled",
      content: p.text || "",
      status: (p.status || "scheduled") as UnifiedStatus,
      createdAt: p.created_at || null,
      scheduledFor: p.scheduled_time || null,
      timezone: p.timezone || null,
      linkedinAccountId: p.linkedin_account_id || null,
      externalLink: p.external_link || null,
      attachments,
      errorMessage: p.error_message || null,
      scheduledPostId: null,
      trendId: null,
      templateId: null,
      primaryTopic: null,
      postType: null,
      modelUsed: null,
      generationTimeMs: null,
      rejectionReason: null,
      impressions: 0,
      reactions: 0,
      comments: 0,
      shares: 0,
      raw: null,
    });
  }

  return out.sort((a, b) => sortKey(b) - sortKey(a));
}

const sortKey = (p: UnifiedPost) => new Date(p.createdAt ?? p.scheduledFor ?? 0).getTime();

// ─── Text helpers ───────────────────────────────────────────────────────────

export function plainTextToHtml(text: string): string {
  if (text.includes("<p>") || text.includes("<br")) return text;
  if (!text.includes("\n")) return text;
  return text
    .split(/\n{2,}/)
    .map((para) => `<p>${para.replace(/\n/g, "<br>")}</p>`)
    .join("");
}

export function htmlToPlainText(html: string): string {
  if (!html || html === "<p></p>") return "";
  return html
    .replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, (_, inner) => {
      const text = inner.replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>/gi, "");
      return text.trim() + "\n\n";
    })
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const NAMED_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
    }
    return NAMED_ENTITIES[code.toLowerCase()] ?? whole;
  });
}

/**
 * Text to show for post, template or scheduled-post content. Post templates and
 * some older rows are stored as editor HTML ("<p>Hi</p>"), newer ones as plain
 * text. The result is always rendered as React text (with whitespace-pre-wrap),
 * never as HTML, so markup a member or the AI wrote cannot run in the app.
 */
export function postDisplayText(value: string | null | undefined): string {
  if (!value) return "";
  // No tags: plain text, or text a caller already escaped for the old HTML
  // preview (escapeHtml). Decoding shows "Don't" instead of "Don&#039;t".
  if (!/<\/?[a-z][^>]*>/i.test(value)) return decodeEntities(value);
  // Keep the shape of editor lists and headings (template editor HTML).
  const blocks = value
    .replace(/<\/p>\s*<\/li>/gi, "</li>")
    .replace(/<li[^>]*>\s*<p[^>]*>/gi, "<li>")
    .replace(/<li[^>]*>/gi, "\n• ")
    .replace(/<\/li>/gi, "")
    .replace(/<\/(?:ul|ol|h[1-6]|blockquote|div|tr)>/gi, "\n\n");
  return decodeEntities(htmlToPlainText(blocks))
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

/** Strip tags for list rows; content may arrive as HTML or plain text. */
export const stripTags = (s: string) => s.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();

export function formatWhen(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function timeAgo(iso: string | null): string | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return null;
  const mins = Math.round((Date.now() - t) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.round(hrs / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** The topic line of a post: a draft made from a trend says so (its title is the trend's title), anything else is a plain topic. */
export function topicLabel(post: Pick<UnifiedPost, "primaryTopic" | "trendId">): string | null {
  const t = post.primaryTopic?.trim();
  if (!t) return null;
  return post.trendId ? `From trend: ${t}` : t;
}
