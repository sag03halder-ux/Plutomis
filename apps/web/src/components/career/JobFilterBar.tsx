import { useState } from "react";
import { ChevronDown, SearchIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { JOB_TYPES, SALARY_STEPS, SENIORITIES, WORK_MODES, type JobFilters } from "@/lib/api/career-api";
import { cn } from "@/lib/utils";
import { ChipToggles } from "./ChipToggles";
import { JOB_TYPE_LABEL, SENIORITY_LABEL, WORK_MODE_LABEL } from "./career-format";
import { LookupField } from "./LookupField";

const selectClass = "h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:h-11";

/** How many filters beyond the keywords and places are set (the "More filters" button shows it). */
export function extraFilterCount(f: JobFilters): number {
  return [f.posted_within_days, f.sort === "date" ? 1 : 0, f.seniority?.length, f.job_types?.length, f.work_modes?.length, f.companies?.length, f.easy_apply, f.under_10_applicants, f.in_your_network, f.min_salary].filter(Boolean).length;
}

/** Drops empty lists and false switches so the filters that are sent are only the ones the person set. */
export function cleanFilters(f: JobFilters): JobFilters {
  const out: JobFilters = { keywords: f.keywords.trim() };
  if (f.locations?.length) out.locations = f.locations;
  if (f.posted_within_days) out.posted_within_days = f.posted_within_days;
  if (f.sort) out.sort = f.sort;
  if (f.seniority?.length) out.seniority = f.seniority;
  if (f.job_types?.length) out.job_types = f.job_types;
  if (f.work_modes?.length) out.work_modes = f.work_modes;
  if (f.companies?.length) out.companies = f.companies;
  if (f.easy_apply) out.easy_apply = true;
  if (f.under_10_applicants) out.under_10_applicants = true;
  if (f.in_your_network) out.in_your_network = true;
  if (f.min_salary) out.min_salary = f.min_salary;
  return out;
}

/**
 * The job search form. Nothing is searched while typing: each search is a LinkedIn call through the person's own account, so it runs on Search only.
 */
export function JobFilterBar({ value, onChange, onSearch, busy }: { value: JobFilters; onChange: (f: JobFilters) => void; onSearch: (f: JobFilters) => void; busy: boolean }) {
  const [more, setMore] = useState(extraFilterCount(value) > 0);
  const set = <K extends keyof JobFilters>(k: K, v: JobFilters[K]) => onChange({ ...value, [k]: v });
  const n = extraFilterCount(value);
  const currency = value.min_salary?.currency ?? "USD";
  return (
    <form
      role="search"
      aria-label="Search LinkedIn jobs"
      onSubmit={(e) => { e.preventDefault(); if (value.keywords.trim()) onSearch(cleanFilters(value)); }}
      className="space-y-4 rounded-xl border bg-card p-4"
    >
      <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_auto] md:items-end [&>*]:min-w-0">
        <div className="space-y-1.5">
          <Label htmlFor="job-keywords">Job title or keywords</Label>
          <Input id="job-keywords" value={value.keywords} maxLength={200} placeholder="Product designer, data analyst..." onChange={(e) => set("keywords", e.target.value)} className="max-sm:h-11" />
        </div>
        <LookupField type="location" label="Places" value={value.locations ?? []} onChange={(v) => set("locations", v)} max={5} />
        <Button type="submit" disabled={!value.keywords.trim() || busy} className="gap-1.5 max-sm:h-11 md:self-end">
          <SearchIcon className="size-4" aria-hidden /> {busy ? "Searching..." : "Search"}
        </Button>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={() => setMore((m) => !m)} aria-expanded={more} aria-controls="job-more-filters" className="-ml-2 gap-1 max-sm:h-11">
          More filters{n ? ` (${n})` : ""} <ChevronDown className={cn("size-4 transition-transform", more && "rotate-180")} aria-hidden />
        </Button>
        <p className="text-xs text-muted-foreground">Each search uses one of your account's safe daily LinkedIn lookups.</p>
      </div>
      {more && (
        <div id="job-more-filters" className="grid grid-cols-1 gap-4 border-t pt-4 md:grid-cols-2 xl:grid-cols-3 [&>*]:min-w-0">
          <div className="space-y-1.5">
            <Label htmlFor="job-posted">Posted</Label>
            <select id="job-posted" className={selectClass} value={value.posted_within_days ?? ""} onChange={(e) => set("posted_within_days", e.target.value ? (Number(e.target.value) as 1 | 7 | 30) : undefined)}>
              <option value="">Any time</option>
              <option value="1">Past 24 hours</option>
              <option value="7">Past week</option>
              <option value="30">Past month</option>
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="job-sort">Order</Label>
            <select id="job-sort" className={selectClass} value={value.sort ?? "relevance"} onChange={(e) => set("sort", e.target.value === "date" ? "date" : undefined)}>
              <option value="relevance">Best match</option>
              <option value="date">Newest first</option>
            </select>
          </div>
          <LookupField type="company" label="Companies" value={value.companies ?? []} onChange={(v) => set("companies", v)} max={10} />
          <ChipToggles label="Work mode" options={WORK_MODES.map((m) => ({ value: m, label: WORK_MODE_LABEL[m] }))} value={value.work_modes ?? []} onChange={(v) => set("work_modes", v)} />
          <ChipToggles label="Experience level" options={SENIORITIES.map((m) => ({ value: m, label: SENIORITY_LABEL[m] }))} value={value.seniority ?? []} onChange={(v) => set("seniority", v)} />
          <ChipToggles label="Job type" options={JOB_TYPES.map((m) => ({ value: m, label: JOB_TYPE_LABEL[m] }))} value={value.job_types ?? []} onChange={(v) => set("job_types", v)} />
          <fieldset className="space-y-1.5">
            <legend className="text-sm font-medium">Minimum salary</legend>
            <div className="flex gap-2">
              <label className="sr-only" htmlFor="job-sal-cur">Currency</label>
              <select id="job-sal-cur" className={cn(selectClass, "w-24")} value={currency} onChange={(e) => {
                const c = e.target.value as keyof typeof SALARY_STEPS;
                set("min_salary", value.min_salary ? { currency: c, value: SALARY_STEPS[c][0] } : undefined);
              }}>
                {Object.keys(SALARY_STEPS).map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
              <label className="sr-only" htmlFor="job-sal">Amount</label>
              <select id="job-sal" className={selectClass} value={value.min_salary?.value ?? ""} onChange={(e) => set("min_salary", e.target.value ? { currency, value: Number(e.target.value) } : undefined)}>
                <option value="">Any salary</option>
                {SALARY_STEPS[currency].map((s) => <option key={s} value={s}>{currency} {s},000 or more</option>)}
              </select>
            </div>
          </fieldset>
          <div className="space-y-3">
            {([["easy_apply", "Easy Apply only"], ["under_10_applicants", "Under 10 applicants"], ["in_your_network", "People in your network work there"]] as const).map(([k, l]) => (
              <div key={k} className="flex items-center justify-between gap-3">
                <Label htmlFor={`job-${k}`} className="font-normal">{l}</Label>
                <Switch id={`job-${k}`} checked={!!value[k]} onCheckedChange={(c) => set(k, c || undefined)} />
              </div>
            ))}
          </div>
        </div>
      )}
    </form>
  );
}
