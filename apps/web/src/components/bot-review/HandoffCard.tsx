/** One conversation the bot handed to a person: why, a summary, an honest suggested reply when there is one, and how to close it. */
import { safeLinkedInUrl } from "@/lib/safe-link";
import { useState } from "react";
import { ExternalLinkIcon, UserRoundIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import type { HandoffView } from "@/lib/api/bot-api";
import { timeAgo } from "@/lib/bot-queue";

export function HandoffCard({ handoff, busy, canDecide, onResolve }: { handoff: HandoffView; busy: boolean; canDecide: boolean; onResolve: (id: string, note: string | null, release: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [release, setRelease] = useState(false);
  const who = handoff.lead.name || "A lead";
  const sub = [handoff.lead.headline, handoff.lead.company].filter(Boolean).join(", ");
  const isOpen = handoff.status === "open";

  return (
    <article className="rounded-xl border bg-card" aria-label={`Handoff for ${who}`}>
      <header className="flex flex-wrap items-start gap-3 border-b px-4 py-3">
        <UserRoundIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0 flex-1 basis-56">
          <p className="flex flex-wrap items-center gap-x-2 text-sm font-semibold">
            {who}
            {safeLinkedInUrl(handoff.lead.profile_url) && (
              <a href={safeLinkedInUrl(handoff.lead.profile_url) ?? undefined} target="_blank" rel="noreferrer" className="inline-flex items-center text-muted-foreground hover:text-foreground" aria-label={`Open ${who} on LinkedIn`}>
                <ExternalLinkIcon className="size-3.5" aria-hidden />
              </a>
            )}
          </p>
          {sub && <p className="truncate text-sm text-muted-foreground">{sub}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {handoff.priority === "high" && <Badge variant="destructive">High priority</Badge>}
          {handoff.campaign && <Badge variant="secondary" className="max-w-[12rem] truncate font-normal">{handoff.campaign.name}</Badge>}
          <span className="text-xs text-muted-foreground">{timeAgo(handoff.created_at)}</span>
        </div>
      </header>
      <div className="space-y-3 px-4 py-4">
        <p className="text-sm font-medium">{handoff.reason_label}</p>
        <p className="max-w-prose whitespace-pre-wrap text-sm text-muted-foreground">{handoff.summary}</p>
        {handoff.suggested_reply && (
          <div className="space-y-1.5">
            <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Suggested reply</h3>
            <p className="max-w-prose whitespace-pre-wrap rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-sm">{handoff.suggested_reply}</p>
            {isOpen && handoff.reason === "asked_if_ai" && <p className="text-xs text-muted-foreground">The same honest line is waiting in Drafts, where you can edit it and send it.</p>}
          </div>
        )}
        {!isOpen && (
          <p className="text-sm text-muted-foreground">
            Resolved{handoff.resolution ? `: ${handoff.resolution}` : "."} {handoff.released_to_bot ? "Handed back to the bot." : "The bot stays silent on this chat."}
          </p>
        )}
      </div>
      {isOpen && canDecide && (
        <footer className="space-y-3 border-t px-4 py-3">
          {open ? (
            <div className="space-y-3">
              <Input aria-label="Note (optional)" placeholder="What did you do? (optional)" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={release} onCheckedChange={(v) => setRelease(v === true)} aria-label="Hand the chat back to the bot" />
                Hand the chat back to the bot
              </label>
              <div className="flex flex-wrap gap-2">
                <Button disabled={busy} onClick={() => onResolve(handoff.id, note.trim() || null, release)}>Done</Button>
                <Button variant="ghost" disabled={busy} onClick={() => setOpen(false)}>Cancel</Button>
              </div>
            </div>
          ) : (
            <Button variant="outline" onClick={() => setOpen(true)}>Mark as handled</Button>
          )}
        </footer>
      )}
    </article>
  );
}
