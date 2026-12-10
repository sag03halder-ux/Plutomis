"use client";

import { postDisplayText } from "@/components/posts/post-model";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Link as LinkIcon, Image as ImageIcon, Clock } from "lucide-react";
import { cn } from "@/lib/utils";
import { PersonAvatar } from "@/components/ds/PersonAvatar";

function formatLocal(date: Date, pattern: string): string {
  const y = date.getFullYear();
  const M = date.getMonth();
  const d = date.getDate();
  const h = date.getHours();
  const m = date.getMinutes();
  const ampm = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 || 12;
  const pad = (n: number) => (n < 10 ? "0" + n : "" + n);
  const months = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  return pattern.replace(/MMMM|MMM|yyyy|h:mm a|d/g, (token) => {
    switch (token) {
      case "MMMM":
      case "MMM": return months[M];
      case "yyyy": return String(y);
      case "h:mm a": return `${h12}:${pad(m)} ${ampm}`;
      default: return String(d);
    }
  });
}

interface PostPreviewProps {
  post: {
    text: string;
    external_link?: string | null;
    attachments?: Array<{ id?: string; preview?: string; name?: string }> | null;
    status?: string;
  };
  account?: {
    account_name?: string;
    first_name?: string;
    last_name?: string;
    headline?: string;
    profile_picture_url?: string;
  };
  scheduledTime?: string | null;
  timezone?: string;
}

export default function PostPreview({ post, account, scheduledTime, timezone, className }: PostPreviewProps & { className?: string }) {
  const attachments = post.attachments || [];
  const displayName =
    account?.account_name ||
    `${account?.first_name || ""} ${account?.last_name || ""}`.trim() ||
    "LinkedIn User";
  const handleAttachmentError = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const target = e.currentTarget;
    target.style.display = "none";
  };

  return (
    <Card className={cn("bg-card border-border h-full overflow-hidden flex flex-col", className)}>
      <CardContent className="p-4 flex flex-col gap-4 min-h-0 flex-1 overflow-hidden">
        {/* LinkedIn-style header — sticky-feel, doesn't scroll away */}
        <div className="flex items-start gap-3 shrink-0">
          <PersonAvatar name={displayName} src={account?.profile_picture_url} className="size-12" />
          <div className="flex-1 min-w-0">
            <div className="font-semibold text-foreground text-sm">
              {displayName}
            </div>
            {account?.headline && (
              <div className="text-xs text-muted-foreground truncate">
                {account.headline}
              </div>
            )}
            {scheduledTime ? (
              <div className="text-[11px] text-muted-foreground mt-0.5 flex items-center gap-1">
                <Clock className="w-3 h-3" />
                Scheduled for {formatLocal(new Date(scheduledTime), "MMM d, yyyy h:mm a")}
                {timezone && timezone !== "UTC" && ` (${timezone})`}
              </div>
            ) : (
              post.status === "draft" && (
                <div className="text-[11px] text-muted-foreground mt-0.5 flex items-center gap-1">
                  <Clock className="w-3 h-3" />
                  Not scheduled (Draft)
                </div>
              )
            )}
          </div>
        </div>

        {/* Scrollable body — the post text, link preview, and attachments grow
            and scroll INSIDE the visible card. The header above stays pinned
            and the status badge below stays pinned at the bottom. */}
        <div className="flex-1 min-h-0 overflow-y-auto pr-1 -mr-1 space-y-4">
          {/* Post content */}
          <div className="text-sm text-foreground whitespace-pre-wrap leading-relaxed break-words [overflow-wrap:anywhere]">
            {postDisplayText(post.text)}
          </div>

          {/* External link preview */}
          {post.external_link && (
            <div className="p-3 bg-muted/40 dark:bg-muted/30 rounded-lg border border-border flex items-start gap-3">
              <LinkIcon className="w-4 h-4 text-primary mt-0.5 shrink-0" />
              <div className="flex-1 min-w-0">
                <div className="text-xs font-medium text-foreground truncate">
                  {(() => { try { return new URL(post.external_link).hostname; } catch { return post.external_link; } })()}
                </div>
                <div className="text-[10px] text-muted-foreground truncate mt-0.5">
                  {post.external_link}
                </div>
              </div>
            </div>
          )}

          {/* Image attachments */}
          {attachments.length > 0 && (
            <div>
              <div className="flex items-center gap-1.5 mb-2">
                <ImageIcon className="w-3.5 h-3.5 text-muted-foreground" />
                <span className="text-[11px] text-muted-foreground">
                  {attachments.length} {attachments.length === 1 ? "image" : "images"} attached
                </span>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {attachments.slice(0, 4).map((file, i: number) => (
                  <div
                    key={file?.id ?? i}
                    className="relative aspect-video bg-muted/30 dark:bg-muted/20 rounded-lg border border-border overflow-hidden"
                  >
                    {/* Shows through when there is no preview or it fails to load. Never a stand-in photo. */}
                    <ImageIcon className="absolute inset-0 z-0 m-auto size-5 text-muted-foreground/60" aria-hidden />
                    {file?.preview && (
                      <img
                        src={file.preview}
                        alt={file.name ?? `Attachment ${i + 1}`}
                        className="relative z-10 w-full h-full object-cover"
                        onError={handleAttachmentError}
                      />
                    )}
                  </div>
                ))}
              </div>
              {attachments.length > 4 && (
                <div className="text-[10px] text-muted-foreground mt-1 text-center">
                  +{attachments.length - 4} more images
                </div>
              )}
            </div>
          )}
        </div>

        {/* Status badge — pinned to the bottom of the card */}
        {post.status && (
          <div className="pt-3 border-t border-border shrink-0">
            <Badge
              variant={
                post.status === "published"
                  ? "default"
                  : post.status === "scheduled"
                    ? "secondary"
                    : post.status === "failed"
                      ? "destructive"
                      : "outline"
              }
              className="text-xs"
            >
              {post.status.charAt(0).toUpperCase() + post.status.slice(1)}
            </Badge>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
