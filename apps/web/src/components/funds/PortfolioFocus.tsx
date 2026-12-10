/** "What they really back": the sectors and stages of the deals on file, next to what the fund says it backs. Numbers are always printed; the bars are decoration. */
import { Tag } from "@/components/ds";
import type { Focus } from "@/lib/api/fundraising-portfolio-api";
import {
  SECTOR_LABELS, STAGE_LABELS, THIN_SAMPLE, compareFocus, dealsText, labelled, percent, topLine, type FocusRow,
} from "@/lib/fundraising-portfolio";

function Row({ row, hasThesis }: { row: FocusRow; hasThesis: boolean }) {
  const noDeals = row.count === 0;
  return (
    <li className="space-y-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-sm">
        <span className="flex min-w-0 flex-wrap items-center gap-1.5 font-medium">
          <span className="break-words">{row.label}</span>
          {hasThesis && row.stated && <Tag>In stated thesis</Tag>}
        </span>
        <span className="tabular-nums text-muted-foreground">
          {noDeals ? "Stated, no deals on file" : `${dealsText(row.count)}, ${percent(row.share)} of the portfolio`}
          {!noDeals && row.recentCount > 0 ? `, ${percent(row.recentShare)} of the last 3 years` : ""}
          {!noDeals && row.recentCount === 0 ? ", none in the last 3 years" : ""}
        </span>
      </div>
      <div aria-hidden className="h-2 w-full overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-primary" style={{ width: `${Math.round(row.share * 100)}%` }} />
      </div>
      <div aria-hidden className="h-1 w-full overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-primary/40" style={{ width: `${Math.round(row.recentShare * 100)}%` }} />
      </div>
    </li>
  );
}

function Block({ title, kind, focus, recent, stated, labels }: {
  title: string; kind: "sectors" | "stages"; focus: Focus; recent: Focus; stated: string[]; labels: Record<string, string>;
}) {
  const rows = compareFocus(focus[kind], recent[kind], stated, labels);
  const n = labelled(focus, kind);
  const unlabelled = kind === "sectors" ? focus.unlabelled_sector : focus.unlabelled_stage;
  const top = topLine(focus, kind, labels);
  return (
    <div className="min-w-0 space-y-3">
      <h3 className="text-sm font-semibold">{title}</h3>
      {top && <p className="text-sm text-muted-foreground">{top}</p>}
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">None of the deals on file carry this label yet.</p>
      ) : (
        <ul className="space-y-3" aria-label={title}>
          {rows.map((r) => <Row key={r.key} row={r} hasThesis={stated.length > 0} />)}
        </ul>
      )}
      {n > 0 && n < THIN_SAMPLE && <p className="text-xs text-muted-foreground">Only {dealsText(n)} on file carry this label, so treat this as a rough picture.</p>}
      {unlabelled > 0 && <p className="text-xs text-muted-foreground">{dealsText(unlabelled)} on file without this label {unlabelled === 1 ? "is" : "are"} not counted.</p>}
    </div>
  );
}

export function PortfolioFocus({ all, recent, statedSectors, statedStages, undated = 0 }: { all: Focus; recent: Focus; statedSectors: string[]; statedStages: string[]; undated?: number }) {
  return (
    <div className="space-y-4">
      <div className="grid gap-6 md:grid-cols-2">
        <Block title="Sectors" kind="sectors" focus={all} recent={recent} stated={statedSectors} labels={SECTOR_LABELS} />
        <Block title="Stages" kind="stages" focus={all} recent={recent} stated={statedStages} labels={STAGE_LABELS} />
      </div>
      <p className="text-xs text-muted-foreground">
        The thick bar is the share across all years on file. The thin bar is the share across the last 3 years{recent.deals === 0 ? " (no deals in that window)" : ""}.
        {undated > 0 ? ` ${dealsText(undated)} on file ${undated === 1 ? "has" : "have"} no stated year: ${undated === 1 ? "it counts" : "they count"} in the thick bar but cannot be placed in the last 3 years.` : ""}
        {" "}This comes from the deals we have on file, so it is only as complete as that list.
      </p>
    </div>
  );
}
