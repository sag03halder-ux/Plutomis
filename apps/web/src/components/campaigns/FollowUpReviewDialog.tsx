"use client";

/**
 * "Follow-ups to review": the AI written follow-ups that wait for a person because the step has "Review each message before it is sent" switched on.
 * Server: services/follow-ups/review.service.ts. Approving makes the text final; the follow-up cron sends it at its next cycle, inside the working hours
 * and under every limit. A text nobody reviews within 3 days is skipped and marked, never sent.
 *
 * Exports the entry points: `useReviewCount`, `FollowUpReviewButton` (a button with a count badge, for the campaign flow) and `FollowUpReviewBar`
 * (a notice on the campaign page that appears only while something waits), and the dialog itself.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, ClipboardCheck, Loader2, Mail, MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { StatusBadge, Tag } from "@/components/ds/StatusBadge";
import { followUpsApi, type ReviewItem } from "@/lib/api/follow-ups-api";
import { ModalShell } from "./flow/ModalShell";
import { InlineNotice } from "./flow/FlowParts";
import { EXTRAS_NOTE } from "./flow/SopModePanel";

const fmt = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
};

/** How many AI follow-ups wait for review in a campaign. Never throws: a failed read is "none". */
export function useReviewCount(campaignId: string | undefined) {
  const [count, setCount] = useState(0);
  const refresh = useCallback(async () => {
    if (!campaignId) return;
    try {
      setCount(await followUpsApi.reviewCount(campaignId));
    } catch {
      /* the badge is a convenience */
    }
  }, [campaignId]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  return { count, refresh, setCount };
}

export function FollowUpReviewButton({ campaignId, className }: { campaignId?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const { count, refresh } = useReviewCount(campaignId);
  if (!campaignId) return null;
  return (
    <>
      <Button type="button" variant="outline" size="sm" className={cn("h-11 gap-2 sm:h-9", className)} onClick={() => setOpen(true)} aria-label={count > 0 ? `Follow-ups to review, ${count} waiting` : "Follow-ups to review"}>
        <ClipboardCheck className="size-4" aria-hidden />
        Follow-ups to review
        {count > 0 && <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-xs font-semibold leading-5 text-primary-foreground">{count}</span>}
      </Button>
      <FollowUpReviewDialog
        campaignId={campaignId}
        open={open}
        onOpenChange={(v) => {
          setOpen(v);
          if (!v) void refresh();
        }}
      />
    </>
  );
}

/** Shown on the campaign page only while something waits, so a person finds it without opening the flow. */
export function FollowUpReviewBar({ campaignId }: { campaignId?: string }) {
  const [open, setOpen] = useState(false);
  const { count, refresh } = useReviewCount(campaignId);
  if (!campaignId || count === 0) return null;
  return (
    <>
      <InlineNotice tone="warning" icon="none" className="items-center" role="status">
        <div className="flex flex-wrap items-center justify-between gap-3" data-testid="follow-up-review-bar">
          <span>
            <strong>{count === 1 ? "1 AI follow-up waits for your review." : `${count} AI follow-ups wait for your review.`}</strong> They are not sent until you approve them, and are skipped after 3 days.
          </span>
          <Button type="button" variant="outline" size="sm" className="h-11 sm:h-9" onClick={() => setOpen(true)}>
            Review them
          </Button>
        </div>
      </InlineNotice>
      <FollowUpReviewDialog
        campaignId={campaignId}
        open={open}
        onOpenChange={(v) => {
          setOpen(v);
          if (!v) void refresh();
        }}
      />
    </>
  );
}

const ACTION_BADGE: Record<string, { tone: "success" | "info" | "neutral" | "warning"; label: string }> = {
  approved: { tone: "success", label: "Approved" },
  edited: { tone: "success", label: "Edited and approved" },
  fallback: { tone: "info", label: "Fallback text chosen" },
  skipped: { tone: "neutral", label: "Skipped" },
  expired: { tone: "warning", label: "Skipped, not reviewed in time" },
};

export function FollowUpReviewDialog({ campaignId, open, onOpenChange }: { campaignId: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [pending, setPending] = useState<ReviewItem[] | null>(null);
  const [resolved, setResolved] = useState<ReviewItem[]>([]);
  const [loadError, setLoadError] = useState(false);
  const alive = useRef(true);

  const load = useCallback(async () => {
    setLoadError(false);
    try {
      const d = await followUpsApi.reviews(campaignId);
      if (!alive.current) return;
      setPending(d.pending);
      setResolved(d.resolved);
    } catch {
      if (alive.current) setLoadError(true);
    }
  }, [campaignId]);

  useEffect(() => {
    alive.current = true;
    if (open) void load();
    return () => {
      alive.current = false;
    };
  }, [open, load]);

  return (
    <ModalShell
      open={open}
      onOpenChange={onOpenChange}
      icon={<ClipboardCheck className="size-5" aria-hidden />}
      title="Follow-ups to review"
      description="AI written follow-ups wait here until you approve them."
      size="md"
      footer={
        <div className="flex items-center justify-between gap-2">
          <p className="hidden text-sm text-muted-foreground sm:block">{pending ? `${pending.length} waiting` : ""}</p>
          <Button className="h-11 flex-1 sm:h-9 sm:flex-none" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-5 p-4 sm:p-6">
        {loadError && (
          <InlineNotice tone="danger" role="alert">
            Could not load the follow-ups to review.{" "}
            <button type="button" className="font-medium underline underline-offset-2" onClick={() => void load()}>
              Try again
            </button>
          </InlineNotice>
        )}
        {pending === null && !loadError && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <Loader2 className="size-4 animate-spin" aria-hidden /> Loading
          </p>
        )}
        {pending && pending.length === 0 && (
          <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed p-8 text-center">
            <span className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
              <ClipboardCheck className="size-5" aria-hidden />
            </span>
            <p className="font-medium">Nothing waits for review</p>
            <p className="max-w-sm text-sm text-muted-foreground">Turn on &ldquo;Review each message before it is sent&rdquo; on an AI follow-up step, and its messages appear here before they go out.</p>
          </div>
        )}
        {pending && pending.length > 0 && (
          <>
            <p className="text-xs text-muted-foreground">
              Approve sends it at the next cycle. Use fallback sends your own text for this lead. Skip sends nothing more to this lead on that channel.
            </p>
            <ul className="flex flex-col gap-4" aria-label="Waiting for review">
              {pending.map((item) => (
                <li key={item.id}>
                  <ReviewCard
                    item={item}
                    onDone={(done) => {
                      setPending((p) => (p ?? []).filter((x) => x.id !== done.id));
                      setResolved((r) => [done, ...r]);
                    }}
                  />
                </li>
              ))}
            </ul>
          </>
        )}
        {resolved.length > 0 && (
          <section aria-label="Decided in the last 30 days" className="flex flex-col gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Decided in the last 30 days</h3>
            <ul className="flex flex-col gap-2">
              {resolved.map((r) => {
                const badge = ACTION_BADGE[r.review_action ?? ""] ?? { tone: "neutral" as const, label: "Decided" };
                return (
                  <li key={r.id} className="rounded-lg border bg-muted/30 p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium">{r.lead.name || "A lead"}</span>
                      <Tag>{r.channel === "email" ? `Email ${r.step_number}` : `LinkedIn ${r.step_number}`}</Tag>
                      <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
                    </div>
                    <p className="mt-1 line-clamp-2 break-words text-xs text-muted-foreground">{r.text}</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {r.review_action === "expired"
                        ? `Nobody reviewed it within 3 days, so nothing was sent to this lead (${fmt(r.reviewed_at)}).`
                        : r.review_action === "skipped"
                          ? `Nothing more is sent to this lead on this channel (${fmt(r.reviewed_at)}).`
                          : r.sent_at
                            ? `Sent ${fmt(r.sent_at)}.`
                            : `Decided ${fmt(r.reviewed_at)}. It goes out at the next cycle.`}
                    </p>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>
    </ModalShell>
  );
}

function ReviewCard({ item, onDone }: { item: ReviewItem; onDone: (item: ReviewItem) => void }) {
  const email = item.channel === "email";
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(item.text);
  const [subject, setSubject] = useState(item.subject ?? "");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showWhy, setShowWhy] = useState(false);

  const run = async (name: string, fn: () => Promise<ReviewItem>) => {
    setBusy(name);
    setError(null);
    try {
      onDone(await fn());
    } catch (e: any) {
      setError(e?.status === 403 ? "Your role can view these follow-ups but not decide on them." : e?.status === 409 ? "This follow-up was already decided or has expired. Close and open this list again." : e?.message || "Could not save that. Try again.");
    } finally {
      setBusy(null);
    }
  };
  const disabled = busy !== null;
  const btn = "h-11 sm:h-9";
  const labelId = `review-${item.id}`;

  return (
    <article aria-labelledby={labelId} className="rounded-xl border bg-card p-4 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 id={labelId} className="text-sm font-semibold leading-5">
            {item.lead.name || "A lead"}
          </h3>
          {(item.lead.headline || item.lead.company) && <p className="line-clamp-1 text-xs text-muted-foreground">{[item.lead.headline, item.lead.company].filter(Boolean).join(" at ").slice(0, 140)}</p>}
        </div>
        <Tag>
          {email ? <Mail className="size-3" aria-hidden /> : <MessageSquare className="size-3" aria-hidden />}
          {email ? `Email follow-up ${item.step_number}` : `LinkedIn follow-up ${item.step_number}`}
        </Tag>
      </div>

      {editing ? (
        <div className="mt-3 flex flex-col gap-2">
          {email && (
            <Input value={subject} onChange={(e) => setSubject(e.target.value)} aria-label="Subject" className="h-11 sm:h-9" maxLength={200} />
          )}
          <Textarea value={text} onChange={(e) => setText(e.target.value)} aria-label="Message text" className="min-h-40 text-base sm:text-sm" />
          <p className="text-xs text-muted-foreground">Variables are not filled in here. Type the name instead.</p>
        </div>
      ) : (
        <div className="mt-3 rounded-lg bg-muted/40 p-3">
          {item.subject && (
            <p className="break-words text-sm font-medium">
              <span className="font-normal text-muted-foreground">Subject: </span>
              {item.subject}
            </p>
          )}
          <p className="whitespace-pre-wrap break-words text-sm leading-6">{item.text}</p>
        </div>
      )}

      <button
        type="button"
        onClick={() => setShowWhy((v) => !v)}
        aria-expanded={showWhy}
        className="mt-3 inline-flex min-h-9 items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <ChevronDown className={cn("size-3.5 transition-transform", showWhy && "rotate-180")} aria-hidden />
        Facts it used
      </button>
      {showWhy && (
        <div className="mt-1 space-y-2 text-xs" data-testid="review-facts">
          {item.facts.length > 0 ? (
            <ul className="space-y-1">
              {item.facts.map((f, i) => (
                <li key={i} className="flex flex-wrap items-baseline gap-1.5">
                  <Tag>{f.source === "lead" ? "Lead's profile" : f.source === "sender" ? "Your profile" : f.source === "business" ? "Business Profile" : "SOP"}</Tag>
                  <span className="min-w-0 break-words">&ldquo;{f.quote}&rdquo;</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted-foreground">No fact was recorded for this text.</p>
          )}
          {item.extras_status && EXTRAS_NOTE[item.extras_status] && <p className="text-muted-foreground">{EXTRAS_NOTE[item.extras_status]}</p>}
          {item.docs.length > 0 && <p className="text-muted-foreground">SOP read: {item.docs.map((d) => d.title).join(", ")}.</p>}
        </div>
      )}

      <p className="mt-3 text-xs text-muted-foreground">
        Written {fmt(item.created_at)}. {item.expires_at ? `Skipped automatically on ${fmt(item.expires_at)} if nobody reviews it.` : ""}
      </p>

      {error && (
        <InlineNotice tone="danger" role="alert" className="mt-3">
          {error}
        </InlineNotice>
      )}

      <div className="mt-3 flex flex-wrap gap-2">
        {editing ? (
          <>
            <Button className={btn} disabled={disabled || !text.trim()} onClick={() => run("edit", () => followUpsApi.approve(item.id, { text, ...(email ? { subject } : {}) }))}>
              {busy === "edit" && <Loader2 className="size-4 animate-spin" aria-hidden />} Approve edited {email ? "email" : "message"}
            </Button>
            <Button
              variant="ghost"
              className={btn}
              disabled={disabled}
              onClick={() => {
                setEditing(false);
                setText(item.text);
                setSubject(item.subject ?? "");
              }}
            >
              Cancel edit
            </Button>
          </>
        ) : (
          <>
            <Button className={btn} disabled={disabled} onClick={() => run("approve", () => followUpsApi.approve(item.id))}>
              {busy === "approve" && <Loader2 className="size-4 animate-spin" aria-hidden />} Approve
            </Button>
            <Button variant="outline" className={btn} disabled={disabled} onClick={() => setEditing(true)}>
              Edit then approve
            </Button>
            <Button variant="outline" className={btn} disabled={disabled || !item.fallback_text} onClick={() => run("fallback", () => followUpsApi.useFallback(item.id))}>
              {busy === "fallback" && <Loader2 className="size-4 animate-spin" aria-hidden />} Use fallback instead
            </Button>
            <Button variant="ghost" className={btn} disabled={disabled} onClick={() => run("skip", () => followUpsApi.skip(item.id))}>
              {busy === "skip" && <Loader2 className="size-4 animate-spin" aria-hidden />} Skip
            </Button>
          </>
        )}
      </div>
    </article>
  );
}
