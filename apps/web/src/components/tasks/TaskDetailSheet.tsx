"use client";

import { useEffect, useState } from "react";
import { AlertCircleIcon, Trash2Icon } from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { MemberPicker } from "@/components/members/MemberPicker";
import { DueDatePicker } from "@/components/tasks/DueDatePicker";
import { PriorityIcon, TaskStatusBadge } from "@/components/tasks/icons";
import { MentionTextarea } from "@/components/tasks/MentionTextarea";
import { PriorityOptions, ProjectOptions, PropertyPopover, StatusOptions } from "@/components/tasks/pickers";
import { RefText } from "@/components/tasks/RefText";
import { TaskActivity } from "@/components/tasks/TaskActivity";
import { TaskComments, timeAgo } from "@/components/tasks/TaskComments";
import { TaskLinks } from "@/components/tasks/TaskLinks";
import { useDeleteTask, useTask, useTaskActions } from "@/hooks/useTasks";
import { ApiError } from "@/lib/api/http";
import type { Task } from "@/lib/api/tasks-api";
import { isOverdue, priorityLabel } from "@/lib/tasks";
import { cn } from "@/lib/utils";

const DESCRIPTION_MAX = 20000;

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 px-3.5 py-2">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="flex min-w-0 justify-end">{children}</dd>
    </div>
  );
}

function TitleField({ task, onSave }: { task: Task; onSave: (title: string) => void }) {
  const [value, setValue] = useState(task.title);
  useEffect(() => setValue(task.title), [task.title]);
  const commit = () => {
    const next = value.trim();
    if (!next) return setValue(task.title);
    if (next !== task.title) onSave(next);
  };
  return (
    <Input
      value={value}
      maxLength={300}
      aria-label="Task title"
      onChange={(e) => setValue(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          setValue(task.title);
          e.currentTarget.blur();
        }
      }}
      className="h-auto border-transparent px-2 py-1.5 text-lg font-semibold shadow-none hover:border-input focus-visible:border-input"
    />
  );
}

function DescriptionField({ task, onSave }: { task: Task; onSave: (text: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(task.description_md);

  const save = () => {
    if (draft !== task.description_md) onSave(draft);
    setEditing(false);
  };

  if (editing) {
    return (
      <div className="space-y-2">
        <MentionTextarea
          value={draft}
          onChange={setDraft}
          onSubmit={save}
          onCancel={() => setEditing(false)}
          rows={6}
          maxLength={DESCRIPTION_MAX}
          autoFocus
          placeholder="Add details. Type @ to mention someone."
          aria-label="Description"
        />
        <div className="flex items-center justify-end gap-2">
          <span className="mr-auto text-xs text-muted-foreground">Cmd+Enter to save, Esc to cancel</span>
          <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
            Cancel
          </Button>
          <Button size="sm" onClick={save}>
            Save
          </Button>
        </div>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => {
        setDraft(task.description_md);
        setEditing(true);
      }}
      className="block w-full rounded-xl border border-transparent p-2 text-left transition-colors hover:border-input hover:bg-muted/30"
      aria-label="Edit description"
    >
      {task.description_md.trim() ? <RefText text={task.description_md} /> : <span className="text-sm text-muted-foreground">Add a description...</span>}
    </button>
  );
}

function DetailSkeleton() {
  return (
    <div className="flex-1 space-y-6 px-6 py-5" aria-busy="true" aria-label="Loading task">
      <Skeleton className="h-9 w-3/4" />
      <Skeleton className="h-40 w-full rounded-xl" />
      <Skeleton className="h-20 w-full rounded-xl" />
    </div>
  );
}

interface TaskDetailSheetProps {
  taskId: string | null;
  onClose: () => void;
}

export function TaskDetailSheet({ taskId, onClose }: TaskDetailSheetProps) {
  const { data, isPending: isLoading, isError, error, refetch } = useTask(taskId);
  const actions = useTaskActions();
  const del = useDeleteTask();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const task = data?.task;
  const notFound = error instanceof ApiError && error.status === 404;

  return (
    <Sheet open={!!taskId} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        className="flex w-full flex-col gap-0 p-0 sm:max-w-xl"
        // Escape belongs to a field being edited first (cancel the edit), and closes the panel on the next press.
        onEscapeKeyDown={(e) => {
          const t = e.target;
          if (t instanceof HTMLElement && (t.tagName === "TEXTAREA" || t.tagName === "INPUT")) e.preventDefault();
        }}
      >
        <SheetHeader className="space-y-1 border-b px-6 py-4 pr-12 text-left">
          <div className="flex items-center gap-2.5">
            <SheetTitle className="font-mono text-base">{task?.key ?? "Task"}</SheetTitle>
            {task && <TaskStatusBadge status={task.status} />}
          </div>
          <SheetDescription className="text-xs">
            {task ? `Created by ${task.created_by.name} ${timeAgo(task.created_at)}` : "Task details"}
          </SheetDescription>
        </SheetHeader>

        {isLoading ? (
          <DetailSkeleton />
        ) : isError || !data || !task ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
            <AlertCircleIcon className="size-8 text-muted-foreground" />
            <p className="text-sm font-medium">{notFound ? "This task does not exist" : "Could not load this task"}</p>
            <p className="max-w-xs text-sm text-muted-foreground">
              {notFound ? "It may have been deleted, or it belongs to another workspace." : "Check your connection and try again."}
            </p>
            {!notFound && (
              <Button variant="outline" onClick={() => void refetch()}>
                Try again
              </Button>
            )}
          </div>
        ) : (
          <>
            <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
              <TitleField task={task} onSave={(t) => actions.setTitle(task.id, t)} />

              <dl className="divide-y rounded-xl border text-sm">
                <Row label="Status">
                  <PropertyPopover
                    align="end"
                    trigger={
                      <button type="button" className="rounded-full" aria-label="Change status">
                        <TaskStatusBadge status={task.status} className="cursor-pointer" />
                      </button>
                    }
                  >
                    {(close) => (
                      <StatusOptions
                        value={task.status}
                        onPick={(s) => {
                          actions.setStatus(task.id, s);
                          close();
                        }}
                      />
                    )}
                  </PropertyPopover>
                </Row>
                <Row label="Priority">
                  <PropertyPopover
                    align="end"
                    trigger={
                      <Button variant="ghost" size="sm" className="-mr-2 gap-2 font-normal">
                        <PriorityIcon priority={task.priority} />
                        {priorityLabel(task.priority)}
                      </Button>
                    }
                  >
                    {(close) => (
                      <PriorityOptions
                        value={task.priority}
                        onPick={(p) => {
                          actions.setPriority(task.id, p);
                          close();
                        }}
                      />
                    )}
                  </PropertyPopover>
                </Row>
                <Row label="Assignee">
                  <MemberPicker
                    className="h-8 w-52"
                    placeholder="Unassigned"
                    value={task.assignee ? [task.assignee.user_id] : []}
                    onChange={(ids) => actions.setAssignee(task.id, ids[0] ?? null)}
                  />
                </Row>
                <Row label="Project">
                  <PropertyPopover
                    align="end"
                    trigger={
                      <Button variant="ghost" size="sm" className={cn("-mr-2 font-normal", !task.project && "text-muted-foreground")}>
                        {task.project?.name ?? "No project"}
                      </Button>
                    }
                  >
                    {(close) => (
                      <ProjectOptions
                        value={task.project?.id ?? null}
                        onPick={(p) => {
                          actions.setProject(task.id, p);
                          close();
                        }}
                      />
                    )}
                  </PropertyPopover>
                </Row>
                <Row label="Due date">
                  <DueDatePicker className="h-8 w-44" value={task.due_at} overdue={isOverdue(task)} onChange={(iso) => actions.setDue(task.id, iso)} />
                </Row>
              </dl>

              <section className="space-y-2">
                <h3 className="text-sm font-medium text-muted-foreground">Description</h3>
                <DescriptionField key={task.id} task={task} onSave={(text) => actions.setDescription(task.id, text)} />
              </section>

              <section className="space-y-2">
                <h3 className="text-sm font-medium text-muted-foreground">Linked records</h3>
                <TaskLinks taskId={task.id} links={data.links} />
              </section>

              <Tabs defaultValue="comments">
                <TabsList>
                  <TabsTrigger value="comments">Comments{data.comments.length > 0 ? ` (${data.comments.length})` : ""}</TabsTrigger>
                  <TabsTrigger value="activity">Activity</TabsTrigger>
                </TabsList>
                <TabsContent value="comments" className="pt-3">
                  <TaskComments taskId={task.id} comments={data.comments} />
                </TabsContent>
                <TabsContent value="activity" className="pt-3">
                  <TaskActivity items={data.activity} />
                </TabsContent>
              </Tabs>
            </div>

            <div className="flex items-center justify-between gap-2 border-t bg-background px-6 py-3.5">
              <Button variant="dangerGhost" size="sm" onClick={() => setConfirmDelete(true)}>
                <Trash2Icon /> Delete
              </Button>
              <Button variant="outline" size="sm" onClick={onClose}>
                Close
              </Button>
            </div>

            <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Delete {task.key}?</AlertDialogTitle>
                  <AlertDialogDescription>This removes the task and its comments from the workspace. It cannot be undone from here.</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction
                    onClick={() => {
                      del.mutate(task.id, { onSuccess: () => toast.success(`${task.key} deleted`) });
                      onClose();
                    }}
                  >
                    Delete task
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
