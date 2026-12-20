"use client";

/**
 * THE keyword list of the workspace, editable from Trends and Auto comments (and Content settings). It is one list: Auto comments reply on posts that mention
 * it, Trend monitors watch for it, Pluto reads it. Saving here changes it for all of them, so the card says so and says who uses it.
 * Own save button (not part of a page's draft): keywords are not a setting of one account or one monitor.
 */

import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { SectionCard } from "@/components/ds";
import { ChipInput } from "@/components/setup-kit";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { ContentAutomationApiError, getSharedKeywords, saveSharedKeywords, type KeywordSource, type SharedKeywordsView } from "@/lib/api/content-automation-api";
import { sameKeywordList, usedByLine } from "@/lib/shared-keywords";

export const sharedKeywordsKey = (workspaceId: string | null | undefined) => ["shared-keywords", workspaceId] as const;

export function SharedKeywordsCard({
  source,
  title = "Keywords",
  description,
  onSaved,
  className,
}: {
  /** which page the edit comes from (shown in the profile history) */
  source: KeywordSource;
  title?: string;
  description?: string;
  /** called after a successful save, so a page can reload what it shows */
  onSaved?: () => void;
  className?: string;
}) {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const q = useQuery<SharedKeywordsView, ContentAutomationApiError>({
    queryKey: sharedKeywordsKey(workspaceId),
    queryFn: () => getSharedKeywords(workspaceId!),
    enabled: !!workspaceId,
  });
  const saved = q.data?.keywords;
  const [draft, setDraft] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  // follow the server while nothing is being edited
  useEffect(() => {
    if (saved) setDraft((d) => (sameKeywordList(d, saved) || d.length === 0 ? saved : d));
  }, [saved]); // eslint-disable-line react-hooks/exhaustive-deps
  const dirty = !!saved && !sameKeywordList(draft, saved);
  const usedBy = useMemo(() => (q.data ? usedByLine(q.data.used_by) : ""), [q.data]);

  const save = async () => {
    if (!workspaceId) return;
    setSaving(true);
    try {
      const next = await saveSharedKeywords(workspaceId, draft, source);
      qc.setQueryData(sharedKeywordsKey(workspaceId), next);
      setDraft(next.keywords);
      // every page that shows the list or a row that follows it
      void qc.invalidateQueries({ queryKey: ["engagement", workspaceId, "settings"] });
      toast.success("Keywords saved", { description: "Auto comments and Trends use this list from their next run." });
      onSaved?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save the keywords");
    } finally {
      setSaving(false);
    }
  };

  const denied = q.error?.code === "http_403" || q.error?.code === "forbidden";

  return (
    <SectionCard
      className={className}
      title={
        <span className="flex items-center gap-2">
          {title}
          <Badge variant="secondary" className="font-normal">One shared list</Badge>
        </span>
      }
      description={description ?? "Auto comments, Trends and your posts all use this list. Change it here and it changes everywhere."}
      footer={
        <span>
          Same list as in <Link to="/content-automation" className="font-medium text-foreground underline-offset-4 hover:underline">Settings</Link>
          {usedBy && <> · {usedBy}</>}
        </span>
      }
    >
      {q.isLoading ? (
        <div className="space-y-2" aria-busy="true" aria-label="Loading keywords">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-4 w-40" />
        </div>
      ) : q.error ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
          <AlertTriangle className="size-4 shrink-0 text-destructive" aria-hidden />
          <span className="min-w-0 flex-1 break-words text-muted-foreground">
            {denied ? "You do not have access to this workspace's keywords." : `Could not load the keywords: ${q.error.message}`}
          </span>
          {!denied && <Button size="sm" variant="outline" onClick={() => void q.refetch()}>Try again</Button>}
        </div>
      ) : (
        <div className="space-y-3">
          <ChipInput
            values={draft}
            onChange={setDraft}
            ariaLabel="Keywords"
            placeholder="Type a keyword and press Enter, e.g. AI SDR, outbound sales"
            max={q.data?.max ?? 300}
            maxLength={q.data?.max_length ?? 200}
            disabled={saving}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground" aria-live="polite">
              {draft.length} keyword{draft.length === 1 ? "" : "s"}
              {dirty ? ". Not saved yet." : ". Paste a comma separated list to add several."}
            </p>
            {dirty && (
              <div className="flex items-center gap-2">
                <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => setDraft(saved ?? [])}>Discard</Button>
                <Button type="button" size="sm" disabled={saving} onClick={save}>
                  {saving && <Loader2 className="mr-2 size-4 animate-spin" aria-hidden />}
                  Save keywords
                </Button>
              </div>
            )}
          </div>
        </div>
      )}
    </SectionCard>
  );
}
