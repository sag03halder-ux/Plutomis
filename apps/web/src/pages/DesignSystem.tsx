"use client";

/**
 * Review page for the components/ds primitives: every primitive in its states, in light and dark.
 * Registered at /dev/design-system only in dev builds (or when VITE_ENABLE_DS_SHOWCASE=true).
 */
import { useMemo, useState } from "react";
import { InboxIcon, PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  BulkBar,
  ConfirmDialog,
  CountChip,
  DataTable,
  DensityToggle,
  EmptyState,
  FilterBar,
  KeyValueList,
  MetricTile,
  PageContainer,
  PageHeader,
  RateTile,
  RouteTabs,
  SavedViewTabs,
  SaveBar,
  SectionCard,
  SegmentedFilter,
  StatusBadge,
  Stepper,
  Tag,
  TONES,
  type DataTableColumn,
  type FilterValues,
} from "@/components/ds";
import { PersonAvatar } from "@/components/ds/PersonAvatar";
import { countDelta, rateStat } from "@/lib/metrics";

interface Row {
  id: string;
  name: string;
  company: string;
  status: "replied" | "waiting" | "failed" | "paused";
  sent: number;
}
const ROWS: Row[] = [
  { id: "1", name: "Gita Das", company: "Northwind", status: "replied", sent: 4 },
  { id: "2", name: "Marco Bell", company: "Acme", status: "waiting", sent: 2 },
  { id: "3", name: "Lena Fox", company: "Globex", status: "failed", sent: 1 },
  { id: "4", name: "Ravi Rao", company: "Initech", status: "paused", sent: 0 },
];
const TONE_OF = { replied: "success", waiting: "info", failed: "danger", paused: "neutral" } as const;
const LABEL_OF = { replied: "Replied", waiting: "Waiting", failed: "Failed", paused: "Paused" } as const;

export default function DesignSystemPage() {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [filters, setFilters] = useState<FilterValues>({});
  const [search, setSearch] = useState("");
  const [range, setRange] = useState("7d");
  const [view, setView] = useState("all");
  const [confirm, setConfirm] = useState(false);
  const [dirty, setDirty] = useState(true);
  const [empty, setEmpty] = useState(false);

  const columns = useMemo<DataTableColumn<Row>[]>(
    () => [
      { id: "name", header: "Name", cell: (r) => <span className="inline-flex items-center gap-2"><PersonAvatar name={r.name} className="size-6" />{r.name}</span> },
      { id: "company", header: "Company", cell: (r) => r.company },
      { id: "status", header: "Status", cell: (r) => <StatusBadge tone={TONE_OF[r.status]}>{LABEL_OF[r.status]}</StatusBadge> },
      { id: "sent", header: "Messages sent", numeric: true, cell: (r) => r.sent },
    ],
    [],
  );

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Design system"
        description="Primitives under components/ds. Toggle dark mode in the header and the density here."
        status={<StatusBadge tone="info">Dev only</StatusBadge>}
        breadcrumb={[{ label: "Dev" }, { label: "Design system" }]}
        actions={
          <>
            <DensityToggle />
            <Button variant="outline">Secondary</Button>
            <Button><PlusIcon /> Primary</Button>
          </>
        }
        tabs={<RouteTabs label="Showcase sections" tabs={[{ label: "Primitives", to: "/dev/design-system", active: true }, { label: "Tokens", to: "/dev/design-system#tokens", active: false, count: 5 }]} />}
      />

      <SectionCard title="Status tones" description="One meaning per colour. Always a word next to the colour.">
        <div className="flex flex-wrap items-center gap-2">
          {TONES.map((t) => <StatusBadge key={t} tone={t}>{t}</StatusBadge>)}
          <StatusBadge tone="success" pulse>Sending now</StatusBadge>
          <Tag>LinkedIn search</Tag>
          <CountChip>12</CountChip>
        </div>
      </SectionCard>

      <section aria-label="Metric tiles" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <MetricTile label="Invites sent" value="124" detail="in the last 7 days" delta={countDelta(124, 98)} definition="Connection requests sent in the range." />
        <RateTile label="Acceptance rate" rate={rateStat(41, 120)} definition="Accepted in range divided by invites sent in range." />
        <RateTile label="Reply rate" rate={rateStat(3, 9)} />
        <MetricTile label="Active campaigns" state="unavailable" unavailableText="No campaigns yet" />
        <MetricTile label="Loading" state="loading" />
        <MetricTile label="Failed to load" state="error" onRetry={() => undefined} />
      </section>

      <SectionCard title="Filters, views and table" flush actions={<Button size="sm" variant="outline" onClick={() => setEmpty((e) => !e)}>{empty ? "Show rows" : "Show empty"}</Button>}>
        <div className="space-y-3 px-4 pb-4 md:px-5">
          <SavedViewTabs views={[{ id: "all", label: "All people", count: 4 }, { id: "replied", label: "Replied", count: 1 }]} activeId={view} onSelect={setView} />
          <FilterBar
            search={search}
            onSearchChange={setSearch}
            searchPlaceholder="Search people"
            filters={[{ key: "status", label: "Status", options: [{ value: "replied", label: "Replied", count: 1 }, { value: "failed", label: "Failed", count: 1 }] }]}
            values={filters}
            onChange={setFilters}
            trailing={<SegmentedFilter label="Range" value={range} onChange={setRange} options={[{ value: "7d", label: "7 days" }, { value: "30d", label: "30 days" }]} />}
          />
          <BulkBar count={selected.size} totalMatching={412} onSelectAllMatching={() => undefined} onClear={() => setSelected(new Set())}>
            <Button variant="ghost" size="sm">Add to list</Button>
            <Button variant="ghost" size="sm" onClick={() => setConfirm(true)}>Delete</Button>
          </BulkBar>
          <DataTable
            caption="Example people"
            columns={columns}
            rows={empty ? [] : ROWS}
            getRowId={(r) => r.id}
            selection={{ selected, onChange: setSelected, rowLabel: (r) => r.name }}
            onRowClick={() => undefined}
            empty={<EmptyState icon={InboxIcon} title="No people yet" description="Import a list or connect a LinkedIn account." action={{ label: "Import people", onClick: () => undefined }} />}
            footer="Showing 1 to 4 of 4"
          />
        </div>
      </SectionCard>

      <div className="grid gap-4 lg:grid-cols-2">
        <SectionCard title="Key values">
          <KeyValueList items={[{ label: "Owner", value: "Alex" }, { label: "Source", value: <Tag>CSV</Tag> }, { label: "Email", value: null, hint: "No email on this profile" }]} />
        </SectionCard>
        <SectionCard title="Stepper">
          <Stepper current={1} steps={[{ id: "a", label: "Connect LinkedIn" }, { id: "b", label: "Create a list" }, { id: "c", label: "Start a campaign" }]} />
        </SectionCard>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <EmptyState variant="no-results" title="No results" description="Try a different search or clear the filters." action={{ label: "Clear filters", onClick: () => undefined }} />
        <EmptyState variant="error" title="Could not load" description="The server did not answer." action={{ label: "Retry", onClick: () => undefined }} />
      </div>

      <SaveBar dirty={dirty} onSave={() => setDirty(false)} onDiscard={() => setDirty(false)} />
      <ConfirmDialog open={confirm} onOpenChange={setConfirm} title={`Delete ${selected.size} people?`} description="They are removed from every list. This cannot be undone." confirmLabel="Delete" destructive onConfirm={() => setSelected(new Set())} />
    </PageContainer>
  );
}
