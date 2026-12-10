import { formatDay } from "@/components/crm/crm-format";
import { InfiniteListFooter } from "@/components/ds";
import { Badge } from "@/components/ui/badge";
import type { Target } from "@/lib/api/funding-raise-api";
import { fundTypeLabel } from "@/lib/fundraising";
import { PASS_REASON_LABEL, TARGET_STAGE_LABEL } from "@/lib/funding-raise";
import { TierBadge } from "./TierBadge";
import type { useRaiseTargetList } from "./raise-hooks";

/** The same investors as a plain list, in the server's order (stage, then score), 50 at a time. Each row opens the drawer. */
export function TargetsTable({ list, onOpen }: { list: ReturnType<typeof useRaiseTargetList>; onOpen: (t: Target) => void }) {
  const rows = list.items;
  if (rows.length === 0) return <p className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground" data-testid="list-empty">No investors in your pipeline yet. Add some from Matches.</p>;
  return (
    <>
    <ul className="divide-y rounded-xl border bg-card" aria-label="Investors in your pipeline" data-testid="targets-list">
      {rows.map((t) => (
        <li key={t.id}>
          <button type="button" onClick={() => onOpen(t)} className="flex w-full flex-wrap items-center gap-x-4 gap-y-1.5 p-3 text-left hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring max-sm:min-h-11" aria-label={`Open ${t.fund.name}`}>
            <span className="min-w-0 flex-1 basis-48">
              <span className="block truncate text-sm font-medium">{t.fund.name}</span>
              <span className="block truncate text-xs text-muted-foreground">{fundTypeLabel(t.fund.fund_type)}{t.notes ? `. ${t.notes}` : ""}</span>
            </span>
            {t.snapshot?.tier && t.snapshot.score !== null ? <TierBadge tier={t.snapshot.tier} score={t.snapshot.score} /> : <span className="text-xs text-muted-foreground">No match saved</span>}
            <Badge variant="secondary" className="font-normal">{TARGET_STAGE_LABEL[t.stage]}{t.pass_reason ? `: ${PASS_REASON_LABEL[t.pass_reason]}` : ""}</Badge>
            {t.warm_intro_asked && <Badge variant="outline" className="font-normal">Warm intro asked</Badge>}
            <span className="w-24 text-xs text-muted-foreground">{formatDay(t.stage_at ?? t.created_at)}</span>
          </button>
        </li>
      ))}
    </ul>
      <InfiniteListFooter loaded={rows.length} total={list.total} hasMore={list.hasMore} isLoadingMore={list.isLoadingMore} failed={list.loadMoreFailed} errorMessage={(list.query.error as Error | null)?.message} onLoadMore={list.loadMore} onRetry={() => list.query.fetchNextPage()} noun="investors" />
    </>
  );
}
