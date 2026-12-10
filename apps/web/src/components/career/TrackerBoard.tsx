import { CountChip } from "@/components/ds";
import { STAGES, type Application, type Stage } from "@/lib/api/career-api";
import { cn } from "@/lib/utils";
import { ApplicationCard } from "./ApplicationCard";
import { STAGE_LABEL, isClosedStage } from "./career-format";

/** The board: one column per stage, scrolled sideways on narrow screens. Rejected and Withdrawn are quieter. Cards move with their Move menu. */
export function TrackerBoard({ items, canWrite, onMove }: { items: Application[]; canWrite: boolean; onMove: (app: Application, stage: Stage) => void }) {
  const byStage = new Map<Stage, Application[]>(STAGES.map((s) => [s, []]));
  for (const a of items) byStage.get(a.stage)?.push(a);
  return (
    <div className="-mx-4 overflow-x-auto px-4 pb-2 md:mx-0 md:px-0" role="region" aria-label="Tracker board" tabIndex={0}>
      <div className="flex min-w-max gap-3">
        {STAGES.map((s) => {
          const list = byStage.get(s) ?? [];
          const quiet = isClosedStage(s);
          return (
            <section key={s} aria-label={`${STAGE_LABEL[s]}, ${list.length}`} className={cn("flex w-64 shrink-0 flex-col rounded-xl border bg-muted/30 p-2", quiet && "opacity-90")} data-testid={`col-${s}`}>
              <h2 className={cn("flex items-center justify-between px-1 pb-2 text-sm font-semibold", quiet && "text-muted-foreground")}>
                {STAGE_LABEL[s]} <CountChip>{list.length}</CountChip>
              </h2>
              {list.length === 0 ? (
                <p className="rounded-lg border border-dashed px-3 py-6 text-center text-xs text-muted-foreground">Nothing here</p>
              ) : (
                <ul className="space-y-2">{list.map((a) => <ApplicationCard key={a.id} app={a} canWrite={canWrite} onMove={onMove} quiet={quiet} />)}</ul>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
