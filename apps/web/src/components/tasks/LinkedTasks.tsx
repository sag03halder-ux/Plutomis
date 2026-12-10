"use client";

import { useState } from "react";
import { Link } from "react-router-dom";
import { CheckSquareIcon, PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { MemberAvatar } from "@/components/members/MemberAvatar";
import { TaskStatusBadge } from "@/components/tasks/icons";
import { QuickCreateTaskDialog } from "@/components/tasks/QuickCreateTaskDialog";
import { DueText } from "@/components/tasks/TaskList";
import { useTasks } from "@/hooks/useTasks";
import { isOpenStatus } from "@/lib/tasks";

interface LinkedTasksProps {
  entityType: string;
  entityId: string;
  /** Name of the record, used in the create dialog ("Linked to ..."). */
  entityLabel?: string;
  className?: string;
}

/** Tasks linked to one record, with a button to create another one already linked to it. */
export function LinkedTasks({ entityType, entityId, entityLabel, className }: LinkedTasksProps) {
  const [creating, setCreating] = useState(false);
  const { data, isPending: isLoading, isError, refetch } = useTasks({ linked_type: entityType, linked_id: entityId, limit: 50 }, { enabled: !!entityId });
  const tasks = data?.tasks ?? [];
  const open = tasks.filter((t) => isOpenStatus(t.status)).length;

  return (
    <Card className={className ?? "bg-card border-border"}>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-4">
        <CardTitle className="flex items-center gap-2 text-base">
          <CheckSquareIcon className="size-4 text-muted-foreground" />
          Tasks
          {tasks.length > 0 && <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-normal tabular-nums text-muted-foreground">{open} open</span>}
        </CardTitle>
        <Button variant="outline" size="sm" onClick={() => setCreating(true)}>
          <PlusIcon /> Add task
        </Button>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="space-y-2" aria-busy="true" aria-label="Loading tasks">
            <Skeleton className="h-10 w-full rounded-xl" />
            <Skeleton className="h-10 w-full rounded-xl" />
          </div>
        ) : isError ? (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-dashed p-4 text-sm text-muted-foreground">
            Could not load tasks.
            <Button variant="outline" size="sm" onClick={() => void refetch()}>
              Try again
            </Button>
          </div>
        ) : tasks.length === 0 ? (
          <div className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
            No tasks linked here yet. Add one to keep follow-ups attached to this record.
          </div>
        ) : (
          <ul className="space-y-2">
            {tasks.map((t) => (
              <li key={t.id}>
                <Link
                  to={`/tasks?task=${encodeURIComponent(t.id)}`}
                  className="flex items-center gap-3 rounded-xl border px-3 py-2.5 text-sm transition-colors hover:border-foreground/20 hover:bg-muted/30"
                >
                  <span className="w-14 shrink-0 font-mono text-xs text-muted-foreground">{t.key}</span>
                  <span className="min-w-0 flex-1 truncate font-medium">{t.title}</span>
                  <DueText task={t} className="hidden sm:inline" />
                  <TaskStatusBadge status={t.status} />
                  {t.assignee && <MemberAvatar member={t.assignee} />}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
      <QuickCreateTaskDialog open={creating} onOpenChange={setCreating} links={[{ type: entityType, id: entityId }]} linkLabel={entityLabel} />
    </Card>
  );
}
