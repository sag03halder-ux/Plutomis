"use client";

import { PictureOrFallback } from "@/components/ds/PictureOrFallback";
import { FileText } from "lucide-react";
import type { FollowUpMessage } from "./FollowUpMessagesModal";

interface LinkedInMessagePreviewProps {
  message: FollowUpMessage;
  account?: {
    account_name?: string;
    profile_picture_url?: string;
    first_name?: string;
    last_name?: string;
    occupation?: string;
    location?: string;
    current_company?: string;
  };
}

/** Strips HTML tags */
function stripHtml(html: string): string {
  return html.replace(/<[^>]*>/g, "");
}

/** Replaces {{variable}} tags with interpolated sample values */
function interpolate(text: string): string {
  const replacements: Record<string, string> = {
    "{{Lead First Name}}": "John",
    "{{Lead Last Name}}": "Doe",
    "{{Lead Full Name}}": "John Doe",
    "{{Lead Job Title}}": "VP of Marketing",
    "{{Lead Headline}}": "VP of Marketing at Innovate Inc.",
    "{{Lead Location}}": "San Francisco",
    "{{Lead Company Name}}": "Innovate Inc.",
    "{{Lead Time at Company}}": "2 years",
    "{{Sender First Name}}": "Alex",
    "{{Sender Last Name}}": "Morgan",
    "{{Sender Full Name}}": "Alex Morgan",
    "{{Sender Occupation}}": "Founder",
    "{{Sender Location}}": "New York",
    "{{Sender Current Company}}": "Your company",
    "{{name}}": "John Doe",
    "{{first_name}}": "John",
    "{{company}}": "Innovate Inc.",
    "{{job_title}}": "VP of Marketing",
    "{{location}}": "San Francisco",
    "{{headline}}": "VP of Marketing at Innovate Inc.",
  };
  let result = text;
  Object.entries(replacements).forEach(([key, value]) => {
    result = result.replace(
      new RegExp(key.replace(/[{}]/g, "\\$&"), "g"),
      value,
    );
  });
  return result;
}

/** Renders text with {{variable}} tags highlighted in blue */
function renderWithVariables(text: string): React.ReactNode {
  if (!text) return null;
  const parts = text.split(/(\{\{[^}]+\}\})/g);
  return parts.map((part, i) => {
    if (part.match(/^\{\{[^}]+\}\}$/)) {
      return (
        <span
          key={i}
          className="inline-block bg-info-bg text-info-fg px-1 py-0.5 rounded text-[11px] font-mono align-baseline leading-none"
        >
          {part}
        </span>
      );
    }
    return <span key={i}>{part}</span>;
  });
}

/** Fallback initials from name */
function getInitials(name?: string): string {
  if (!name) return "?";
  return name
    .split(" ")
    .map((n) => n[0])
    .join("")
    .toUpperCase()
    .slice(0, 2);
}

export default function LinkedInMessagePreview({
  message,
  account,
}: LinkedInMessagePreviewProps) {
  const rawText = stripHtml(message.message || "");
  const previewText = rawText ? interpolate(rawText) : "";
  const hasAttachments =
    message.attachments && message.attachments.length > 0;
  const senderName =
    account?.account_name ||
    (account?.first_name && account?.last_name
      ? `${account.first_name} ${account.last_name}`
      : "Your Name");
  const initials = getInitials(senderName);

  return (
    <div className="w-full max-w-[420px] shrink-0 flex flex-col overflow-hidden">
      {/* Panel header */}
      <div className="px-4 py-3 border-b border-border/60 shrink-0">
        <p className="text-[11px] font-medium text-muted-foreground uppercase tracking-widest">
          Live Preview
        </p>
      </div>

      {/* Scrollable preview area */}
      <div className="flex-1 overflow-y-auto p-4">
        {/* LinkedIn-style message card */}
        <div className="rounded-xl overflow-hidden">
          {/* Header */}
          <div className="flex items-center gap-3 px-4 py-3">
            <PictureOrFallback
              src={account?.profile_picture_url}
              alt={senderName}
              className="w-9 h-9 rounded-full border border-border/40 object-cover shrink-0"
              fallback={
                <div className="w-9 h-9 rounded-full bg-primary/10 border border-primary/20 flex items-center justify-center shrink-0">
                  <span className="text-[11px] font-bold text-primary">
                    {initials}
                  </span>
                </div>
              }
            />
            <div className="flex-1 min-w-0">
              <p className="text-[13px] font-semibold text-foreground truncate leading-none mb-1">
                {senderName}
              </p>
              <p className="text-[10px] text-muted-foreground/70 flex items-center gap-1">
                <span>You</span>
                <span className="text-muted-foreground/40">·</span>
                <span>Now</span>
              </p>
            </div>
          </div>

          {/* Message body */}
          <div className="p-4">
            <div className="text-[13px] text-foreground leading-relaxed whitespace-pre-wrap">
              {previewText ? (
                renderWithVariables(previewText)
              ) : (
                <span className="text-muted-foreground/50 italic">
                  Your message will appear here...
                </span>
              )}
            </div>

            {/* Attachments */}
            {hasAttachments && (
              <div className="mt-4 pt-4 border-t border-border/60 space-y-2">
                {message.attachments!.map((file, idx) => {
                  const isImage = file.mimeType?.startsWith("image/");
                  return (
                    <div
                      key={idx}
                      className="rounded-lg border border-border/60 overflow-hidden"
                    >
                      {isImage ? (
                        <div className="flex items-center gap-3 px-3 py-2.5">
                          <div className="w-8 h-8 rounded-md bg-muted flex items-center justify-center shrink-0">
                            <FileText className="w-4 h-4 text-muted-foreground/60" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className="text-[12px] font-medium text-foreground truncate">{file.name}</p>
                            <p className="text-[10px] text-muted-foreground/60 uppercase">image</p>
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-center gap-3 px-3 py-2.5">
                          <div className="w-8 h-8 rounded-md bg-muted flex items-center justify-center shrink-0">
                            <FileText className="w-4 h-4 text-muted-foreground/60" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className="text-[12px] font-medium text-foreground truncate">
                              {file.name}
                            </p>
                            <p className="text-[10px] text-muted-foreground/60 uppercase">
                              {file.mimeType?.split("/")[1] || "file"}
                            </p>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

      </div>
    </div>
  );
}
