/**
 * The retrieval half of the sandbox: ask a question and see which passages the bot would use, from which source, with
 * how strong a match. No model is called and nothing is sent. Also the knowledge health card.
 */
import { useState } from "react";
import { AlertTriangleIcon, SearchIcon } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useKnowledgeHealth, type useBotActions } from "@/hooks/useBot";
import { SOURCE_TYPE_LABEL, matchLabel, warningText } from "@/lib/bot";
import type { PreviewResult } from "@/lib/api/bot-api";
import { ClassBadge } from "./BotBits";

export function RetrievalPreview({ actions, canRun }: { actions: ReturnType<typeof useBotActions>; canRun: boolean }) {
  const [question, setQuestion] = useState("");
  const run = () => question.trim() && actions.preview.mutate(question.trim());
  const result: PreviewResult | undefined = actions.preview.data;
  return (
    <div className="space-y-3">
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          run();
        }}
      >
        <div className="relative min-w-0 flex-1 basis-64">
          <SearchIcon className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input aria-label="Question to preview" className="pl-9" maxLength={1000} placeholder="How long does onboarding take?" value={question} onChange={(e) => setQuestion(e.target.value)} disabled={!canRun} />
        </div>
        <Button type="submit" disabled={!canRun || !question.trim() || actions.preview.isPending}>
          {actions.preview.isPending ? "Looking" : "Preview"}
        </Button>
      </form>
      {!canRun && <p className="text-sm text-muted-foreground">Viewers cannot run previews.</p>}
      <div aria-live="polite" className="space-y-3">
        {actions.preview.isPending && <Skeleton className="h-24 w-full" />}
        {actions.preview.isError && <p role="alert" className="text-sm text-destructive">The preview could not run. Nothing was sent. Try again.</p>}
        {result && !actions.preview.isPending && (
          <>
            {result.warnings.map((w) => (
              <Alert key={w}>
                <AlertTriangleIcon className="size-4" />
                <AlertDescription>{warningText(w)}</AlertDescription>
              </Alert>
            ))}
            {result.unknown ? (
              <div className="rounded-lg border border-dashed px-4 py-5 text-sm">
                <p className="font-medium">Nothing in your knowledge matches this question.</p>
                <p className="text-muted-foreground">The bot would say it will check with the team and hand the conversation to a person. Add a FAQ answer or a document to cover it.</p>
              </div>
            ) : (
              <ul className="space-y-2">
                {result.chunks.map((c) => (
                  <li key={`${c.source_type}:${c.source_id}:${c.ref}`} className="rounded-lg border p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="min-w-0 flex-1 truncate text-sm font-medium">{c.title}</p>
                      <Badge variant="outline">{SOURCE_TYPE_LABEL[c.source_type]}</Badge>
                      <ClassBadge classification={c.classification} />
                      <span className="text-xs text-muted-foreground" title={`Score ${c.score.toFixed(2)}`}>{matchLabel(c.score)} ({c.score.toFixed(2)})</span>
                    </div>
                    <p className="mt-2 whitespace-pre-wrap text-sm text-muted-foreground">{c.text}</p>
                    {!c.quotable && <p className="mt-2 text-xs font-medium text-muted-foreground">Internal: guides the bot, never quoted to a lead.</p>}
                  </li>
                ))}
              </ul>
            )}
            <p className="text-xs text-muted-foreground">
              Mode: {result.diagnostics.knowledge_mode}. Sources considered: {result.diagnostics.sources_considered}. This reads your draft settings.
            </p>
          </>
        )}
      </div>
    </div>
  );
}

export function KnowledgeHealthCard({ canProbe }: { canProbe: boolean }) {
  const [probe, setProbe] = useState(false);
  const q = useKnowledgeHealth(probe);
  if (q.isPending) return <Skeleton className="h-24 w-full" />;
  if (q.isError) return <p role="alert" className="text-sm text-destructive">We could not read the knowledge health. <button className="underline" onClick={() => q.refetch()}>Try again</button></p>;
  const h = q.data.health;
  const v = q.data.vectorize;
  const stat = (n: number, label: string) => (
    <div className="rounded-lg border px-3 py-2">
      <p className="text-lg font-semibold tabular-nums">{n}</p>
      <p className="text-xs text-muted-foreground">{label}</p>
    </div>
  );
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {stat(h.sources.total, "Sources attached")}
        {stat(h.sop_documents.indexed, `of ${h.sop_documents.attached} SOP documents indexed`)}
        {stat(h.items.total, "Written items")}
        {stat(h.sources.unclassified, "Without a class")}
      </div>
      {h.sop_documents.not_indexed.length > 0 && (
        <p className="text-sm text-muted-foreground">Not indexed yet: {h.sop_documents.not_indexed.map((d) => d.title).join(", ")}.</p>
      )}
      {h.notes.map((n) => <p key={n} className="text-sm text-muted-foreground">{n}.</p>)}
      <div className="flex flex-wrap items-center gap-3">
        {canProbe && (
          <Button type="button" variant="outline" size="sm" disabled={q.isFetching} onClick={() => (probe ? q.refetch() : setProbe(true))}>
            {q.isFetching && probe ? "Checking" : "Check retrieval index"}
          </Button>
        )}
        {v && (
          <p role="status" className={`text-sm ${v.ok ? "text-emerald-700 dark:text-emerald-300" : "text-destructive"}`}>
            {!v.configured
              ? "The SOP search service is not configured on this server."
              : v.ok
                ? "The retrieval index filter works."
                : v.missing_required.length > 0
                  ? `Missing indexes: ${v.missing_required.join(", ")}. SOP search will not filter by workspace until they exist.`
                  : v.errors[0] ?? "The retrieval index filter is not working as expected."}
          </p>
        )}
      </div>
      {v?.ok === false && v.configured && <p className="text-xs text-muted-foreground">{v.note}</p>}
    </div>
  );
}
