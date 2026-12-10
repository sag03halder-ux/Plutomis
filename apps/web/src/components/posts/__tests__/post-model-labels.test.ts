import { describe, expect, it } from "vitest";
import * as model from "@/components/posts/post-model";
import {
  isCancellable,
  isDeletable,
  isEditable,
  isReviewable,
  isScheduledAiPost,
  toUnifiedPosts,
  topicLabel,
} from "@/components/posts/post-model";
import type { GeneratedPost } from "@/lib/api/trends-api";

describe("topicLabel", () => {
  it("says a draft made from a trend comes from that trend", () => {
    expect(topicLabel({ primaryTopic: "AI ad spend", trendId: "t1" })).toBe("From trend: AI ad spend");
  });
  it("leaves a plain topic as it is, and nothing as nothing", () => {
    expect(topicLabel({ primaryTopic: "Hiring", trendId: null })).toBe("Hiring");
    expect(topicLabel({ primaryTopic: " ", trendId: "t1" })).toBeNull();
    expect(topicLabel({ primaryTopic: null, trendId: null })).toBeNull();
  });
});

describe("no hook formula codes", () => {
  it("the post model no longer turns F10 into a 'Hook F10' label", () => {
    expect("postTypeChip" in model).toBe(false);
  });
});

// ─── scheduled AI posts ─────────────────────────────────────────────────────

const gen = (over: Partial<GeneratedPost> = {}): GeneratedPost => ({
  id: "g1", workspace_id: "w", user_id: "u", trend_id: "t1", template_id: null, linkedin_account_id: "a1", content: "AI text", content_html: null,
  prompt_used: null, post_type: "F10", primary_topic: "Topic", secondary_topics: null, model_used: "m", generation_time_ms: 1, status: "review",
  scheduled_post_id: null, scheduled_for: null, published_at: null, rejection_reason: null, impressions: 0, reactions: 0, comments: 0, shares: 0,
  created_at: "2026-11-01T10:00:00Z", updated_at: "2026-11-01T10:00:00Z", ...over,
} as GeneratedPost);
const row = (over: Record<string, unknown> = {}) => ({
  id: "s1", text: "Copy text", status: "scheduled", created_at: "2026-11-01T11:00:00Z", scheduled_time: "2026-11-05T08:00:00Z",
  timezone: "Europe/Berlin", linkedin_account_id: "a2", external_link: "https://example.com", attachments: null, error_message: null, ...over,
});

describe("an approved AI post and its scheduled copy", () => {
  it("is listed once, as the AI post, with the copy's text, time, zone, account and link", () => {
    const list = toUnifiedPosts([gen({ status: "scheduled", scheduled_post_id: "s1", scheduled_for: "2026-11-04T08:00:00Z" })], [row()]);
    expect(list).toHaveLength(1);
    const p = list[0];
    expect(p.source).toBe("generated");
    expect(p.status).toBe("scheduled");
    expect(p.content).toBe("Copy text");
    expect(p.scheduledFor).toBe("2026-11-05T08:00:00Z");
    expect(p.timezone).toBe("Europe/Berlin");
    expect(p.linkedinAccountId).toBe("a2");
    expect(p.externalLink).toBe("https://example.com");
    expect(p.scheduledPostId).toBe("s1");
  });
  it("can be edited and cancelled while it is scheduled", () => {
    const [p] = toUnifiedPosts([gen({ status: "scheduled", scheduled_post_id: "s1" })], [row()]);
    expect(isScheduledAiPost(p)).toBe(true);
    expect(isEditable(p)).toBe(true);
    expect(isCancellable(p)).toBe(true);
    expect(isReviewable(p)).toBe(false);
    expect(isDeletable(p)).toBe(false);
  });
  it("is locked once the publisher has it, and shows what happened to it", () => {
    for (const status of ["publishing", "published", "failed"]) {
      const [p] = toUnifiedPosts([gen({ status: "scheduled", scheduled_post_id: "s1" })], [row({ status, error_message: status === "failed" ? "LinkedIn said no" : null })]);
      expect(p.status, status).toBe(status);
      expect(isEditable(p), status).toBe(false);
      expect(isCancellable(p), status).toBe(false);
      if (status === "failed") expect(p.errorMessage).toBe("LinkedIn said no");
    }
  });
  it("still works when the copy is not in the loaded page of scheduled posts", () => {
    const [p] = toUnifiedPosts([gen({ status: "scheduled", scheduled_post_id: "s9", scheduled_for: "2026-11-04T08:00:00Z" })], []);
    expect(p.content).toBe("AI text");
    expect(p.scheduledFor).toBe("2026-11-04T08:00:00Z");
    expect(isEditable(p)).toBe(true);
  });
  it("an AI draft that was never approved is reviewed, not edited or cancelled here", () => {
    for (const status of ["draft", "review"] as const) {
      const [p] = toUnifiedPosts([gen({ status })], []);
      expect(isReviewable(p)).toBe(true);
      expect(isEditable(p)).toBe(false);
      expect(isCancellable(p)).toBe(false);
    }
  });
  it("an old scheduled flag without a copy is not treated as editable", () => {
    const [p] = toUnifiedPosts([gen({ status: "scheduled", scheduled_post_id: null })], []);
    expect(isEditable(p)).toBe(false);
    expect(isCancellable(p)).toBe(false);
  });
});

describe("posts written by hand keep their rules", () => {
  it("a scheduled manual post can be edited and cancelled; a draft can be edited and deleted", () => {
    const list = toUnifiedPosts([], [row({ id: "m1" }), row({ id: "m2", status: "draft", created_at: "2026-11-01T09:00:00Z" })]);
    const m1 = list.find((p) => p.id === "m1")!;
    const m2 = list.find((p) => p.id === "m2")!;
    expect(m1.source).toBe("scheduled");
    expect([isEditable(m1), isCancellable(m1), isDeletable(m1)]).toEqual([true, true, false]);
    expect([isEditable(m2), isCancellable(m2), isDeletable(m2)]).toEqual([true, false, true]);
    expect(m1.scheduledPostId).toBeNull();
  });
  it("other scheduled posts are still listed next to the AI posts", () => {
    const list = toUnifiedPosts([gen({ status: "scheduled", scheduled_post_id: "s1" })], [row(), row({ id: "m1", text: "Mine" })]);
    expect(list.map((p) => p.id).sort()).toEqual(["g1", "m1"]);
  });
});
