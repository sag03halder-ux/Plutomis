"use client";

import { useState } from "react";
import { PlusIcon, StarIcon, Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { ChipInput, Field, Section } from "@/components/setup-kit";
import { ConfirmDialog } from "@/components/ds";
import { blankSegment, removeSegment, segmentLine, setPrimary, type SegmentDraft } from "./draft";

const MAX_SEGMENTS = 12;

/**
 * Who you want to reach: a primary audience and named segments (enterprise, mid market, agency). Each has a summary, titles, industries, company
 * sizes, regions, pains, exclusions and an angle (what to lead with). The reply bot checks how well a lead fits, the booking bot picks the meeting
 * type that suits the segment, and content automation reads the primary one.
 */
export function SegmentsSection({
  segments,
  onChange,
  canEdit,
  errors,
}: {
  segments: SegmentDraft[];
  onChange: (next: SegmentDraft[]) => void;
  canEdit: boolean;
  errors?: Record<string, string>;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const current = segments.find((s) => s.id === selected) ?? segments[0] ?? null;
  const patch = (id: string, p: Partial<SegmentDraft>) => onChange(segments.map((s) => (s.id === id ? { ...s, ...p } : s)));

  const add = () => {
    const seg = blankSegment(segments.length === 0 ? "Primary" : "New segment");
    const next = segments.length === 0 ? [{ ...seg, is_primary: true }] : [...segments, seg];
    onChange(next);
    setSelected(seg.id);
  };

  return (
    <Section
      id="bp-segments"
      title="Who you want to reach"
      hint="Your ideal customer, as one primary audience and any named segments. The reply bot checks how well a lead fits, and the booking bot offers the meeting type that suits the segment."
      actions={
        canEdit && (
          <Button type="button" size="sm" variant="outline" onClick={add} disabled={segments.length >= MAX_SEGMENTS}>
            <PlusIcon /> Add segment
          </Button>
        )
      }
    >
      {segments.length === 0 || !current ? (
        <div className="rounded-lg border border-dashed bg-muted/30 px-4 py-6 text-center text-sm text-muted-foreground">
          <p className="font-medium text-foreground">No audience yet</p>
          <p className="mt-0.5">Describe who you sell to. Start with one segment, add more when different buyers need a different angle.</p>
          {canEdit && (
            <Button type="button" size="sm" className="mt-3" onClick={add}>
              <PlusIcon /> Add your first segment
            </Button>
          )}
        </div>
      ) : (
        <>
          <div role="tablist" aria-label="Segments" className="flex flex-wrap gap-1.5">
            {segments.map((s) => {
              const active = s.id === current.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setSelected(s.id)}
                  className={cn(
                    "flex min-w-[9rem] max-w-[16rem] flex-col items-start gap-0.5 rounded-lg border px-3 py-2 text-left text-sm transition-colors",
                    active ? "border-primary bg-primary/5" : "hover:bg-muted",
                  )}
                >
                  <span className="flex w-full items-center gap-1.5 font-medium">
                    <span className="truncate">{s.name || "Unnamed"}</span>
                    {s.is_primary && (
                      <span title="The primary audience" className="inline-flex shrink-0 items-center gap-0.5 rounded bg-primary/10 px-1 text-[10px] font-semibold uppercase tracking-wide text-primary">
                        <StarIcon className="size-2.5" aria-hidden /> Primary
                      </span>
                    )}
                  </span>
                  <span className="w-full truncate text-xs text-muted-foreground">{segmentLine(s)}</span>
                </button>
              );
            })}
          </div>

          <div role="tabpanel" aria-label={current.name} className="space-y-4 rounded-lg border bg-background/50 p-4">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <Field id={`seg-name-${current.id}`} label="Segment name" className="min-w-[12rem] flex-1" error={errors?.[`segment:${current.id}:name`]}>
                <Input id={`seg-name-${current.id}`} value={current.name} maxLength={120} readOnly={!canEdit} onChange={(e) => patch(current.id, { name: e.target.value })} className="h-9 text-sm" />
              </Field>
              {canEdit && (
                <div className="flex flex-wrap items-center gap-2">
                  {!current.is_primary && (
                    <Button type="button" size="sm" variant="outline" onClick={() => onChange(setPrimary(segments, current.id))}>
                      <StarIcon /> Make primary
                    </Button>
                  )}
                  <Button type="button" size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={() => setConfirmRemove(true)}>
                    <Trash2Icon /> Remove
                  </Button>
                </div>
              )}
            </div>
            <Field id={`seg-summary-${current.id}`} label="In a sentence or two">
              <Textarea
                id={`seg-summary-${current.id}`}
                rows={2}
                maxLength={1000}
                readOnly={!canEdit}
                value={current.summary}
                onChange={(e) => patch(current.id, { summary: e.target.value })}
                placeholder="e.g. Heads of talent at 200 to 1000 person companies that hire in volume"
                className="resize-none text-sm"
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Job titles">
                <ChipInput ariaLabel="Job titles" disabled={!canEdit} values={current.titles} onChange={(titles) => patch(current.id, { titles })} placeholder="VP Sales, Founder" max={30} maxLength={200} />
              </Field>
              <Field label="Industries">
                <ChipInput ariaLabel="Industries" disabled={!canEdit} values={current.industries} onChange={(industries) => patch(current.id, { industries })} placeholder="SaaS, Fintech" max={30} maxLength={200} />
              </Field>
              <Field label="Company sizes">
                <ChipInput ariaLabel="Company sizes" disabled={!canEdit} values={current.company_sizes} onChange={(company_sizes) => patch(current.id, { company_sizes })} placeholder="50-200, 1000+" max={30} maxLength={60} />
              </Field>
              <Field label="Regions">
                <ChipInput ariaLabel="Regions" disabled={!canEdit} values={current.regions} onChange={(regions) => patch(current.id, { regions })} placeholder="DACH, UK" max={30} maxLength={80} />
              </Field>
              <Field label="Pains" hint="What they struggle with, in their words.">
                <ChipInput ariaLabel="Pains" disabled={!canEdit} values={current.pains} onChange={(pains) => patch(current.id, { pains })} placeholder="Slow time to hire" max={30} maxLength={300} />
              </Field>
              <Field label="Exclusions" hint="Anyone matching these is never a fit for this segment.">
                <ChipInput ariaLabel="Exclusions" disabled={!canEdit} values={current.exclusions} onChange={(exclusions) => patch(current.id, { exclusions })} placeholder="Interns, Staffing agencies" max={30} maxLength={200} />
              </Field>
            </div>
            <Field id={`seg-angle-${current.id}`} label="Angle" hint="What to lead with for this kind of buyer.">
              <Textarea
                id={`seg-angle-${current.id}`}
                rows={2}
                maxLength={1000}
                readOnly={!canEdit}
                value={current.angle}
                onChange={(e) => patch(current.id, { angle: e.target.value })}
                placeholder="e.g. A first shortlist in two weeks without adding headcount"
                className="resize-none text-sm"
              />
            </Field>
          </div>
          <ConfirmDialog
            open={confirmRemove}
            onOpenChange={setConfirmRemove}
            title={`Remove ${current.name || "this segment"}?`}
            description={
              <>
                The segment goes when you save. Meeting types and bots that used it fall back to the default.
                {current.is_primary && segments.length > 1 ? " The next segment becomes the primary audience." : ""}
              </>
            }
            confirmLabel="Remove segment"
            destructive
            onConfirm={() => {
              const next = removeSegment(segments, current.id);
              onChange(next);
              setSelected(next[0]?.id ?? null);
              setConfirmRemove(false);
            }}
          />
        </>
      )}
    </Section>
  );
}
