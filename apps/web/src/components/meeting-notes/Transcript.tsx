"use client";

import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { CopyIcon, FileTextIcon, SearchIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useMeetingNote } from "@/hooks/useMeetingNotes";
import type { Segment } from "@/lib/api/meeting-notes-api";
import { cn } from "@/lib/utils";
import { formatMinutes } from "./notes-ui";

export const clock = (ms: number) => {
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}` : `${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
};

const speaker = (c: Segment["channel"]) => (c === "you" ? "You" : c === "them" ? "Them" : "Speaker");

export function transcriptText(segments: Segment[], _hasChannels = false) {
  return segments.map((s) => `[${clock(s.start_ms)}] ${speaker(s.channel)}: ${s.text}`).join("\n");
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function Highlight({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>;
  const parts = text.split(new RegExp(`(${escapeRe(query)})`, "ig"));
  return (
    <>
      {parts.map((p, i) => (i % 2 === 1 ? <mark key={i} className="rounded-sm bg-warning-bg px-0.5 text-warning-fg">{p}</mark> : <span key={i}>{p}</span>))}
    </>
  );
}

/** The segment a moment of the call falls in: the last line that started at or before it. */
export function segmentAt(segments: Segment[], ms: number | null | undefined): number | null {
  if (ms == null || segments.length === 0) return null;
  let found = segments[0].seq;
  for (const s of segments) {
    if (s.start_ms <= ms + 500) found = s.seq;
    else break;
  }
  return found;
}

/** The "Show transcript" button. The transcript is never printed inside a page or a drawer: it opens in its own window. */
export function ShowTranscriptButton({ onClick, className, lines }: { onClick: () => void; className?: string; lines?: number }) {
  return (
    <Button variant="outline" size="sm" onClick={onClick} className={className} data-testid="show-transcript">
      <FileTextIcon /> Show transcript{lines ? <span className="text-muted-foreground tabular-nums">({lines})</span> : null}
    </Button>
  );
}

/** Small timestamps under an item of the brief: each one opens the transcript at that line. */
export function EvidenceChips({ ms, onOpen, className }: { ms: number[] | undefined; onOpen: (ms: number) => void; className?: string }) {
  if (!ms || ms.length === 0) return null;
  return (
    <span className={cn("inline-flex flex-wrap items-center gap-1 align-middle", className)} data-testid="evidence">
      {ms.slice(0, 3).map((m) => (
        <button
          key={m}
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onOpen(m);
          }}
          aria-label={`Show the transcript at ${clock(m)}`}
          title="Show this moment in the transcript"
          className="inline-flex h-5 items-center rounded-md border bg-muted/40 px-1.5 text-[11px] font-medium tabular-nums text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {clock(m)}
        </button>
      ))}
    </span>
  );
}

/**
 * The transcript in its own large window: timestamps, You or Them, search that narrows to the matching lines and marks the words, copy, and the
 * line a chip pointed at (scrolled into view and marked). Loads the note when it opens, so the transcript costs nothing on the pages that show the brief.
 */
export function TranscriptWindow({ noteId, open, onOpenChange, atMs = null }: { noteId: string; open: boolean; onOpenChange: (open: boolean) => void; atMs?: number | null }) {
  const q = useMeetingNote(open ? noteId : undefined);
  const segments = q.data?.transcript ?? [];
  const hasChannels = q.data?.note.has_channels ?? false;
  const [query, setQuery] = useState("");
  const term = useDeferredValue(query.trim());
  const listRef = useRef<HTMLOListElement>(null);
  const matches = useMemo(() => (term ? segments.filter((s) => s.text.toLowerCase().includes(term.toLowerCase())) : segments), [segments, term]);
  const target = useMemo(() => segmentAt(segments, atMs), [segments, atMs]);

  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);
  useEffect(() => {
    if (!open || target === null || term) return;
    const t = setTimeout(() => listRef.current?.querySelector(`[data-seq="${target}"]`)?.scrollIntoView({ block: "center" }), 60);
    return () => clearTimeout(t);
  }, [open, target, term, segments.length]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(transcriptText(segments, hasChannels));
      toast.success("Transcript copied");
    } catch {
      toast.error("Could not copy. Select the text and copy it by hand.");
    }
  };
  const note = q.data?.note;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(52rem,calc(100dvh-1.5rem))] w-[calc(100vw-1rem)] max-w-4xl flex-col gap-0 overflow-hidden p-0 sm:w-[calc(100vw-3rem)]" data-testid="transcript-window">
        <div className="space-y-3 border-b px-4 py-4 pr-12 sm:px-6">
          <div>
            <DialogTitle className="text-base">Transcript</DialogTitle>
            <DialogDescription className="mt-0.5 text-sm">
              {note ? `${note.title}${note.duration_ms ? ` · ${formatMinutes(note.duration_ms)}` : ""}. ` : ""}
              {hasChannels ? "You is the person who recorded the call. Them is everyone else." : "The words, in time order."}
            </DialogDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-0 flex-1 basis-56">
              <SearchIcon aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search the transcript" aria-label="Search the transcript" className="pl-8 pr-8" />
              {query && (
                <button type="button" aria-label="Clear search" onClick={() => setQuery("")} className="absolute right-2 top-1/2 -translate-y-1/2 rounded-sm p-0.5 text-muted-foreground hover:text-foreground">
                  <XIcon className="size-4" />
                </button>
              )}
            </div>
            <Button variant="outline" size="sm" onClick={copy} disabled={segments.length === 0}><CopyIcon /> Copy</Button>
          </div>
          {term && <p className="text-sm text-muted-foreground" role="status">{matches.length === 0 ? `Nothing says "${term}".` : `${matches.length} ${matches.length === 1 ? "line" : "lines"} with "${term}"`}</p>}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2 sm:px-4" data-testid="transcript">
          {q.isPending ? (
            <div className="space-y-2 p-2"><Skeleton className="h-6 w-full" /><Skeleton className="h-6 w-5/6" /><Skeleton className="h-6 w-full" /><Skeleton className="h-6 w-2/3" /></div>
          ) : q.isError ? (
            <p className="p-3 text-sm text-muted-foreground">The transcript could not be loaded. <button className="underline" onClick={() => void q.refetch()}>Try again</button></p>
          ) : segments.length === 0 ? (
            <p className="p-3 text-sm text-muted-foreground">There is no transcript for this note.</p>
          ) : (
            <ol ref={listRef} aria-label="Transcript" className="divide-y">
              {matches.map((s) => {
                const here = !term && target === s.seq;
                return (
                  <li
                    key={s.seq}
                    data-seq={s.seq}
                    aria-current={here ? "true" : undefined}
                    className={cn("grid grid-cols-[3.25rem_3rem_1fr] gap-x-3 rounded-md px-3 py-2 text-sm sm:grid-cols-[4rem_3.5rem_1fr]", here && "bg-primary/10 ring-1 ring-primary/40")}
                  >
                    <time className="tabular-nums text-xs leading-5 text-muted-foreground">{clock(s.start_ms)}</time>
                    <span className={cn("text-xs font-semibold leading-5", s.channel === "you" ? "text-primary" : "text-muted-foreground")}>{speaker(s.channel)}</span>
                    <p className="min-w-0 whitespace-pre-wrap break-words leading-5"><Highlight text={s.text} query={term} /></p>
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
