"use client";

/**
 * Docs: the team's written knowledge (ICP notes, playbooks, SOPs, briefs). Tree on the left, one doc on the right.
 * Routes: /docs (nothing open) and /docs/:id. On a phone one pane shows at a time.
 */

import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { FilePlusIcon, FileTextIcon, FileUpIcon } from "lucide-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { DocView } from "@/components/docs/DocView";
import { DocsTree } from "@/components/docs/DocsTree";
import { ImportSopDialog } from "@/components/docs/ImportSopDialog";
import { ScrollFrame } from "@/components/ds/ScrollFrame";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { docsApi } from "@/lib/api/docs-api";
import { queryKeys } from "@/lib/query";
import { cn } from "@/lib/utils";

export default function DocsPage() {
  const { id } = useParams<{ id: string }>();
  const { workspaceId } = useWorkspace();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [importOpen, setImportOpen] = useState(false);

  const create = useMutation({
    mutationFn: () => docsApi.create({}),
    onSuccess: ({ doc }) => {
      void qc.invalidateQueries({ queryKey: queryKeys.docs.tree(workspaceId) });
      navigate(`/docs/${doc.id}`);
    },
    onError: (e: Error) => toast.error(e.message || "Could not create the doc"),
  });

  return (
    // The frame is as tall as the screen under the header, so the tree stays in view with its own scrollbar while the doc scrolls in its own pane.
    <ScrollFrame>
      <DocsTree onImport={() => setImportOpen(true)} className={cn("h-full w-full shrink-0 border-r bg-background md:w-72", id && "hidden md:flex")} />
      <div className={cn("min-h-0 min-w-0 flex-1 flex-col overflow-y-auto", id ? "flex" : "hidden md:flex")}>
        {id ? (
          <DocView id={id} />
        ) : (
          <div className="flex flex-1 items-center justify-center p-6">
            <Empty className="max-w-md rounded-xl border border-dashed py-16">
              <EmptyHeader>
                <EmptyMedia variant="icon"><FileTextIcon /></EmptyMedia>
                <EmptyTitle>Write it down once</EmptyTitle>
                <EmptyDescription>Pick a doc on the left, or start a new one. Mention people, leads and campaigns with @, and Pluto can read what you write.</EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button onClick={() => create.mutate()} disabled={create.isPending}><FilePlusIcon /> New doc</Button>
                <Button variant="outline" onClick={() => setImportOpen(true)}><FileUpIcon /> Import SOP</Button>
              </EmptyContent>
            </Empty>
          </div>
        )}
      </div>
      <ImportSopDialog open={importOpen} onOpenChange={setImportOpen} />
    </ScrollFrame>
  );
}
