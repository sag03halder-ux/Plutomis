import { Link } from "react-router-dom";
import { SectionCard } from "@/components/ds";
import type { FunnelCuts as Cuts } from "@/lib/api/funding-raise-api";
import { THIN_CUT_TOTAL, cutRows, type CutRow } from "@/lib/funding-raise";

const reached = (r: CutRow) => {
  if (r.contacted === undefined) return null;
  const parts = [`${r.contacted} contacted`, `${r.replied ?? 0} replied`, `${r.meeting ?? 0} ${r.meeting === 1 ? "meeting" : "meetings"}`, `${r.term_sheet ?? 0} term ${r.term_sheet === 1 ? "sheet" : "sheets"}`, `${r.passed ?? 0} passed`];
  return parts.join(", ");
};

function CutCard({ title, description, rows }: { title: string; description: string; rows: CutRow[] }) {
  return (
    <SectionCard title={title} description={description} as="h3">
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing to show yet.</p>
      ) : (
        <ul className="space-y-3" aria-label={title}>
          {rows.map((r) => (
            <li key={r.key} data-testid={`cut-${r.key}`}>
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <span className="min-w-0 truncate font-medium">{r.label}</span>
                <span className="shrink-0 tabular-nums text-muted-foreground"><span className="font-medium text-foreground">{r.total}</span> ({Math.round(r.share * 100)}%)</span>
              </div>
              <div className="mt-1 h-2 rounded-full bg-muted" role="img" aria-label={`${r.label}: ${Math.round(r.share * 100)} percent of the total`}>
                <div className="h-full rounded-full bg-primary" style={{ width: `${Math.max(r.share * 100, 2)}%` }} />
              </div>
              {reached(r) && <p className="mt-1 text-xs text-muted-foreground">{reached(r)}</p>}
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
}

/**
 * Where investors drop off, cut four ways: by match tier, fund type, cold or warm, and why they passed. Small counts are labelled as hints.
 * "Reached" counts are cumulative: a target that had a meeting also counts as contacted and replied; a pass keeps what was reached before it.
 */
export function FunnelCuts({ cuts }: { cuts: Cuts }) {
  const t = cuts.total;
  if (t === 0) {
    return <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground" data-testid="cuts-empty">Add investors to your pipeline and the cuts appear here: by match tier, fund type, cold or warm, and why investors passed.</p>;
  }
  const passedTotal = cuts.by_pass_reason.reduce((n, c) => n + c.total, 0);
  return (
    <div className="space-y-4" data-testid="funnel-cuts">
      {t < THIN_CUT_TOTAL && <p className="text-sm text-muted-foreground" role="note">Only {t} {t === 1 ? "investor" : "investors"} so far. Read these as hints, not findings.</p>}
      <div className="grid gap-4 md:grid-cols-2">
        <CutCard title="By match tier" description="Do stronger matches reply more?" rows={cutRows(cuts.by_tier, t, ["strong", "good", "stretch", "none"])} />
        <CutCard title="By type of investor" description="Venture funds, angels, accelerators and so on." rows={cutRows(cuts.by_fund_type, t)} />
        <CutCard title="Cold or warm" description="Warm means you asked for an introduction." rows={cutRows(cuts.by_approach, t, ["cold", "warm"])} />
        <CutCard title="Why they passed" description="The reason you picked when you marked them passed." rows={cutRows(cuts.by_pass_reason, passedTotal)} />
      </div>
      <SectionCard title="Where they are now" description="Each investor counted once, at the furthest stage reached." as="h3">
        <ol className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7" aria-label="Investors by stage">
          {cuts.by_stage.map((s) => (
            <li key={s.key} data-testid={`stage-${s.key}`}>
              <p className="text-xs text-muted-foreground">{s.label}</p>
              <p className="text-2xl font-semibold tabular-nums">{s.total}</p>
            </li>
          ))}
        </ol>
      </SectionCard>
      <p className="text-xs text-muted-foreground">People you saved from funds and reached by outreach are counted in the <Link to="/funnels?tab=fundraising" className="text-primary hover:underline">Fundraising tab of Funnels</Link>. They also move the stage of their fund here.</p>
    </div>
  );
}
