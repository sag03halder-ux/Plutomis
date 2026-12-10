"use client";

/** The files attached to a follow-up, with a type icon and a named remove button each. */
import { File as FileIcon, FileAudio, FileImage, FileText, FileVideo, X } from "lucide-react";
import { Button } from "@/components/ui/button";

export interface AttachmentLike {
  name: string;
  mimeType: string;
}

function iconFor(mime: string) {
  if (mime.startsWith("image/")) return FileImage;
  if (mime.startsWith("video/")) return FileVideo;
  if (mime.startsWith("audio/")) return FileAudio;
  if (mime === "application/pdf") return FileText;
  return FileIcon;
}

function kindOf(mime: string): string {
  if (mime.startsWith("image/")) return "Image";
  if (mime.startsWith("video/")) return "Video";
  if (mime.startsWith("audio/")) return "Audio";
  if (mime === "application/pdf") return "PDF";
  return "File";
}

export function AttachmentList({ attachments, onRemove }: { attachments: AttachmentLike[]; onRemove: (index: number) => void }) {
  if (attachments.length === 0) return null;
  return (
    <div className="space-y-2" data-testid="attachment-list">
      <p className="text-xs font-medium text-muted-foreground">Attached ({attachments.length})</p>
      <ul className="m-0 grid list-none gap-2 p-0 sm:grid-cols-2">
        {attachments.map((file, idx) => {
          const Icon = iconFor(file.mimeType);
          return (
            <li key={idx} data-attachment-chip className="flex min-w-0 items-center gap-3 rounded-lg border bg-background p-2.5">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                <Icon className="size-4" aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{file.name}</span>
                <span className="block text-xs text-muted-foreground">{kindOf(file.mimeType)}</span>
              </span>
              <Button type="button" variant="ghost" size="icon" className="size-9 shrink-0 text-muted-foreground hover:text-danger-fg" onClick={() => onRemove(idx)} aria-label={`Remove attachment ${file.name}`}>
                <X className="size-4" aria-hidden />
              </Button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
