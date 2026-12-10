"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2Icon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { MemberPicker } from "@/components/members/MemberPicker";
import { DueDatePicker } from "@/components/tasks/DueDatePicker";
import { PriorityIcon, StatusIcon } from "@/components/tasks/icons";
import { mentionListOpen } from "@/components/tasks/MentionTextarea";
import { useCreateTask } from "@/hooks/useTasks";
import type { Task, TaskPriority, TaskStatus } from "@/lib/api/tasks-api";
import { TASK_PRIORITIES, TASK_STATUSES } from "@/lib/tasks";
import { isMac } from "@/lib/shortcuts";

interface QuickCreateTaskDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultStatus?: TaskStatus;
  /** Records the new task is linked to from the start. */
  links?: { type: string; id: string }[];
  /** Shown under the title so people know where the task will be attached. */
  linkLabel?: string;
  onCreated?: (task: Task) => void;
}

export function QuickCreateTaskDialog({ open, onOpenChange, defaultStatus = "todo", links, linkLabel, onCreated }: QuickCreateTaskDialogProps) {
  const create = useCreateTask();
  const titleRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState("");
  const [status, setStatus] = useState<TaskStatus>(defaultStatus);
  const [priority, setPriority] = useState<TaskPriority>(0);
  const [assignee, setAssignee] = useState<string | null>(null);
  const [dueAt, setDueAt] = useState<string | null>(null);

  // Start fresh each time the dialog opens.
  useEffect(() => {
    if (!open) return;
    setTitle("");
    setStatus(defaultStatus);
    setPriority(0);
    setAssignee(null);
    setDueAt(null);
  }, [open, defaultStatus]);

  const trimmed = title.trim();
  const canSubmit = trimmed.length > 0 && trimmed.length <= 300 && !create.isPending;

  const submit = () => {
    if (!canSubmit) return;
    create.mutate(
      {
        title: trimmed,
        status,
        priority,
        ...(assignee ? { assignee_user_id: assignee } : {}),
        ...(dueAt ? { due_at: dueAt } : {}),
        ...(links?.length ? { links } : {}),
      },
      {
        onSuccess: ({ task }) => {
          onOpenChange(false);
          toast.success(`${task.key} created`);
          onCreated?.(task);
        },
        onError: (e) => toast.error("Could not create the task", { description: e instanceof Error ? e.message : undefined }),
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-lg"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          titleRef.current?.focus();
        }}
        onEscapeKeyDown={(e) => {
          if (mentionListOpen(e.target)) e.preventDefault();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            submit();
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>New task</DialogTitle>
          <DialogDescription>{linkLabel ? `Linked to ${linkLabel}.` : "Capture it now, add details later."}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="new-task-title">Title</Label>
            <Input
              id="new-task-title"
              ref={titleRef}
              value={title}
              maxLength={300}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="What needs to happen?"
              autoComplete="off"
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.metaKey && !e.ctrlKey) {
                  e.preventDefault();
                  submit();
                }
              }}
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>Status</Label>
              <Select value={status} onValueChange={(v) => setStatus(v as TaskStatus)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TASK_STATUSES.map((s) => (
                    <SelectItem key={s.value} value={s.value}>
                      <span className="flex items-center gap-2">
                        <StatusIcon status={s.value} />
                        {s.label}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Priority</Label>
              <Select value={String(priority)} onValueChange={(v) => setPriority(Number(v) as TaskPriority)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TASK_PRIORITIES.map((p) => (
                    <SelectItem key={p.value} value={String(p.value)}>
                      <span className="flex items-center gap-2">
                        <PriorityIcon priority={p.value} />
                        {p.label}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Assignee</Label>
              <MemberPicker placeholder="Unassigned" value={assignee ? [assignee] : []} onChange={(ids) => setAssignee(ids[0] ?? null)} />
            </div>
            <div className="space-y-1.5">
              <Label>Due date</Label>
              <DueDatePicker value={dueAt} onChange={setDueAt} />
            </div>
          </div>
        </div>

        <DialogFooter className="items-center gap-2 sm:gap-0">
          <span className="mr-auto hidden items-center gap-1 text-xs text-muted-foreground sm:inline-flex">
            <Kbd>{isMac() ? "⌘" : "Ctrl"}</Kbd>
            <Kbd>Enter</Kbd> to create
          </span>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!canSubmit}>
            {create.isPending && <Loader2Icon className="animate-spin" />} Create task
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
