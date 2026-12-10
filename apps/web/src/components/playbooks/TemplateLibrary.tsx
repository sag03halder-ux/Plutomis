"use client";

import { Loader2Icon, PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, StatusBadge } from "@/components/ds";
import { useEnableTemplate, usePlaybookTemplates } from "@/hooks/usePlaybooks";

/** Six ready made playbooks for the stages after a meeting. Adding one makes a DRAFT you can edit; nothing runs until you switch it on. */
export function TemplateLibrary({ canEdit, onOpen }: { canEdit: boolean; onOpen: (id: string) => void }) {
  const q = usePlaybookTemplates();
  const add = useEnableTemplate();
  if (q.isPending) return <div className="grid gap-4 md:grid-cols-2"><Skeleton className="h-48" /><Skeleton className="h-48" /><Skeleton className="h-48" /><Skeleton className="h-48" /></div>;
  if (q.isError) return <EmptyState variant="error" title="The library could not be loaded" action={{ label: "Try again", onClick: () => void q.refetch() }} />;
  return (
    <ul className="grid gap-4 md:grid-cols-2" data-testid="template-library">
      {q.data.templates.map((t) => (
        <li key={t.key} className="flex flex-col gap-3 rounded-lg border bg-card p-5" data-testid="template-card">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2"><h3 className="text-base font-semibold">{t.name}</h3>{t.enabled_count > 0 && <StatusBadge tone="info" dot={false}>Added {t.enabled_count > 1 ? `${t.enabled_count} times` : "once"}</StatusBadge>}</div>
            <p className="text-sm text-muted-foreground">{t.summary}</p>
            <p className="text-xs text-muted-foreground">{t.when}</p>
          </div>
          <ul className="space-y-2 text-sm">
            {t.rules.map((r, i) => (
              <li key={i} className="rounded-md bg-muted/30 px-3 py-2">
                <p className="font-medium">{r.title} <span className="font-normal text-muted-foreground">· {r.timing}</span></p>
                <p className="line-clamp-2 text-xs text-muted-foreground">{r.actions.join("; ")}</p>
              </li>
            ))}
          </ul>
          <div className="mt-auto flex items-center gap-2 pt-1">
            {canEdit ? (
              <Button size="sm" disabled={add.isPending} onClick={() => add.mutate({ key: t.key }, { onSuccess: (r) => onOpen(r.playbook.id) })} data-testid="add-template">
                {add.isPending && add.variables?.key === t.key ? <Loader2Icon className="animate-spin" /> : <PlusIcon />} Add to my playbooks
              </Button>
            ) : <p className="text-xs text-muted-foreground">Only admins and owners can add playbooks.</p>}
          </div>
        </li>
      ))}
    </ul>
  );
}
