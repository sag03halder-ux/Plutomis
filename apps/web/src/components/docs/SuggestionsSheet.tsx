"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import { toast } from "sonner";
import { BotIcon, CheckIcon, SparklesIcon, XIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { ApiError } from "@/lib/api/http";
import { docsApi, type DocSuggestion } from "@/lib/api/docs-api";
import { queryKeys } from "@/lib/query";
import { diffLines, plainRefs } from "@/lib/docs/diff";
import { cn } from "@/lib/utils";

function Diff({ before, after }: { before: string; after: string }) {
  const lines = diffLines(plainRefs(before), plainRefs(after));
  return (
    <div className="overflow-hidden rounded-md border text-sm" role="group" aria-label="Changes">
      {lines.length === 0 ? (
        <p className="p-3 text-muted-foreground">No changes</p>
      ) : (
        lines.map((l, i) => (
          <div
            key={i}
            className={cn(
              "flex gap-2 whitespace-pre-wrap break-words px-3 py-0.5 leading-6",
              l.kind === "add" && "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
              l.kind === "remove" && "bg-destructive/10 text-destructive",
              l.kind === "same" && "text-muted-foreground",
            )}
          >
            <span aria-hidden className="w-3 shrink-0 select-none">{l.kind === "add" ? "+" : l.kind === "remove" ? "-" : ""}</span>
            <span className="sr-only">{l.kind === "add" ? "Added: " : l.kind === "remove" ? "Removed: " : ""}</span>
            <span className="min-w-0 flex-1">{l.text || " "}</span>
          </div>
        ))
      )}
    </div>
  );
}

interface Props {
  docId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  canEdit: boolean;
  flush: () => Promise<boolean>;
  /** Called after a suggestion was applied so the page loads the new content. */
  onApplied: () => void;
}

export function SuggestionsSheet({ docId, open, onOpenChange, canEdit, flush, onApplied }: Props) {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const key = queryKeys.docs.suggestions(workspaceId, docId);
  const list = useQuery({ queryKey: key, queryFn: () => docsApi.suggestions(docId).then((r) => r.suggestions), enabled: open, gcTime: 0 });
  const refresh = () => void qc.invalidateQueries({ queryKey: key });

  const accept = useMutation({
    mutationFn: async (s: DocSuggestion) => {
      if (!(await flush())) throw new Error("Could not save your latest changes first");
      return docsApi.acceptSuggestion(docId, s.id);
    },
    onSuccess: () => {
      toast.success("Suggestion applied. The text before it is saved in the history.");
      refresh();
      onApplied();
    },
    onError: (e: Error) => {
      toast.error(e instanceof ApiError && e.status === 409 ? "This suggestion is out of date because the doc changed after it was written." : e.message || "Could not apply the suggestion");
      refresh();
    },
  });
  const reject = useMutation({
    mutationFn: (s: DocSuggestion) => docsApi.rejectSuggestion(docId, s.id),
    onSuccess: refresh,
    onError: (e: Error) => toast.error(e.message || "Could not dismiss the suggestion"),
  });

  const rows = (list.data ?? []).filter((s) => s.status === "open" || s.status === "stale");

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-xl">
        <SheetHeader className="space-y-1 border-b p-5 text-left">
          <SheetTitle>Suggestions</SheetTitle>
          <SheetDescription>Changes Pluto or a teammate proposed. Nothing changes in the doc until you accept it.</SheetDescription>
        </SheetHeader>
        <ScrollArea className="min-h-0 flex-1">
          <div className="space-y-3 p-4">
            {list.isLoading ? (
              Array.from({ length: 2 }).map((_, i) => <Skeleton key={i} className="h-40 w-full" />)
            ) : list.isError ? (
              <p className="text-sm text-destructive">Could not load suggestions. Close and open this panel to try again.</p>
            ) : rows.length === 0 ? (
              <Empty className="rounded-xl border border-dashed py-12">
                <EmptyHeader>
                  <EmptyMedia variant="icon"><SparklesIcon /></EmptyMedia>
                  <EmptyTitle>No suggestions</EmptyTitle>
                  <EmptyDescription>When Pluto proposes a change to this doc, it shows up here for you to review.</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              rows.map((s) => {
                const stale = s.status === "stale";
                return (
                  <article key={s.id} className={cn("space-y-3 rounded-lg border bg-card p-4", stale && "opacity-80")}>
                    <header className="flex items-start gap-2">
                      {s.proposed_by_type === "agent" && <BotIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />}
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium">{s.summary || "Suggested change"}</p>
                        <p className="text-xs text-muted-foreground">
                          {s.proposed_by_name} {formatDistanceToNow(new Date(s.created_at), { addSuffix: true })}
                          {s.mode === "replace_all" ? " . Rewrites the whole doc" : s.from_block === s.to_block ? " . Adds text" : ""}
                        </p>
                      </div>
                      {stale && <Badge variant="secondary">Out of date</Badge>}
                    </header>
                    {stale ? (
                      <p className="text-sm text-muted-foreground">The doc changed after this was written, so it can no longer be applied. Dismiss it, or ask Pluto to look at the doc again.</p>
                    ) : (
                      <Diff before={s.original_md ?? ""} after={s.proposed_md} />
                    )}
                    {canEdit && (
                      <footer className="flex justify-end gap-2">
                        <Button variant="outline" size="sm" disabled={reject.isPending} onClick={() => reject.mutate(s)}>
                          <XIcon /> {stale ? "Dismiss" : "Reject"}
                        </Button>
                        {!stale && (
                          <Button size="sm" disabled={accept.isPending} onClick={() => accept.mutate(s)}>
                            <CheckIcon /> Accept
                          </Button>
                        )}
                      </footer>
                    )}
                  </article>
                );
              })
            )}
          </div>
        </ScrollArea>
      </SheetContent>
    </Sheet>
  );
}
