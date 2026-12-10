"use client";

import { useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { CheckIcon, Loader2Icon, PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useMutation } from "@tanstack/react-query";
import { createTask } from "@/lib/api/tasks-api";
import type { ActionItem, NoteListItem } from "@/lib/api/meeting-notes-api";
import { cn } from "@/lib/utils";

const ownerLabel = { you: "You", them: "Them", unknown: "" } as const;
const storeKey = (noteId: string) => `gp.meeting-notes.tasks.${noteId}`;
const readDone = (noteId: string): Record<string, string> => {
  try {
    return JSON.parse(localStorage.getItem(storeKey(noteId)) ?? "{}");
  } catch {
    return {};
  }
};

/** Action items from the call, each with its own Create task button (the existing Tasks API; the task links back to the meeting). */
export function ActionItems({ note, items, canWrite }: { note: NoteListItem; items: ActionItem[]; canWrite: boolean }) {
  const [done, setDone] = useState<Record<string, string>>(() => readDone(note.id));
  const [busy, setBusy] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: (item: ActionItem) =>
      createTask({
        title: item.text.slice(0, 250),
        // a task links to leads; the meeting itself is a reference in the text (a booking is mentionable but not linkable)
        description_md: `From the call ${note.booking ? `[${note.title.replace(/[\[\]()]/g, "")}](gp:booking/${note.booking.id})` : `"${note.title}"`}.${item.due_hint ? ` Due: ${item.due_hint}.` : ""}`,
        links: note.lead ? [{ type: "lead", id: note.lead.id }] : [],
      }),
    onSuccess: (res, item) => {
      const key = item.text;
      const next = { ...done, [key]: res.task.id };
      setDone(next);
      try {
        localStorage.setItem(storeKey(note.id), JSON.stringify(next));
      } catch {
        /* the button just does not remember */
      }
      toast.success(`Task ${res.task.key} created`, { action: { label: "Open", onClick: () => window.location.assign(`/tasks?task=${res.task.id}`) } });
    },
    onError: (e: Error) => toast.error(e.message || "Could not create the task"),
    onSettled: () => setBusy(null),
  });
  if (items.length === 0) return <p className="text-sm text-muted-foreground">No action items came up in this call.</p>;
  return (
    <ul className="divide-y rounded-lg border" data-testid="action-items">
      {items.map((item) => {
        const taskId = done[item.text];
        return (
          <li key={item.text} className="flex flex-wrap items-start gap-x-3 gap-y-2 px-3 py-2.5">
            <div className="min-w-0 flex-1 basis-60">
              <p className="text-sm">{item.text}</p>
              {(item.owner !== "unknown" || item.due_hint) && (
                <p className="mt-0.5 text-xs text-muted-foreground">{[item.owner !== "unknown" ? `Owner: ${ownerLabel[item.owner]}` : "", item.due_hint ? `When: ${item.due_hint}` : ""].filter(Boolean).join(" · ")}</p>
              )}
            </div>
            {taskId ? (
              <Button asChild variant="ghost" size="sm" className={cn("h-8 text-success-fg")}><Link to={`/tasks?task=${taskId}`}><CheckIcon /> Task created</Link></Button>
            ) : canWrite ? (
              <Button variant="outline" size="sm" className="h-8" disabled={create.isPending} onClick={() => { setBusy(item.text); create.mutate(item); }}>
                {busy === item.text ? <Loader2Icon className="animate-spin" /> : <PlusIcon />} Create task
              </Button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
