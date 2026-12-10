/**
 * Sourcing for a job: criteria the job suggests (title, must-haves, locations, years), the search the job's LinkedIn account can run, and results with
 * the fit already worked out. Each press of Search or Show more is one LinkedIn call, counted against the account's daily budget (shown). People already
 * in this job are marked and cannot be added twice. Adding never contacts anyone.
 */
import { safeLinkedInUrl } from "@/lib/safe-link";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Info, Loader2, Search, UserPlus } from "lucide-react";
import { InlineNotice } from "@/components/campaigns/targeting";
import { EmptyState, PersonAvatar, SectionCard, Tag } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import type { Job, SearchApi, SearchCriteria, SearchPerson, SearchResult, Seniority } from "@/lib/api/recruit-api";
import { SEARCH_HINT, SEARCH_LABEL, SENIORITY_LABEL } from "@/lib/recruit";
import { cn } from "@/lib/utils";
import { ChipsInput, FitBadge } from "./RecruitBits";
import { LocationPicker } from "./LocationPicker";
import { useAddCandidates, useRecruitAccounts, useSearchCandidates } from "./recruit-hooks";
import { PoolOwnerTag } from "./agency/AgencyBits";

const SENIORITIES = Object.keys(SENIORITY_LABEL) as Seniority[];

function Row({ p, checked, onCheck, canWrite }: { p: SearchPerson; checked: boolean; onCheck: () => void; canWrite: boolean }) {
  const disabled = p.in_this_job;
  return (
    <li className={cn("flex gap-3 rounded-xl border bg-card p-3", checked && "border-primary/60 bg-primary/5")} data-testid="search-row">
      {canWrite && <Checkbox className="mt-1" checked={checked} disabled={disabled} onCheckedChange={onCheck} aria-label={disabled ? `${p.name} is already in this job` : `Select ${p.name}`} />}
      <PersonAvatar name={p.name} src={p.picture_url} className="size-10 shrink-0" />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          {safeLinkedInUrl(p.profile_url) ? <a href={safeLinkedInUrl(p.profile_url) ?? undefined} target="_blank" rel="noreferrer noopener" className="font-medium hover:underline">{p.name}</a> : <span className="font-medium">{p.name}</span>}
          <FitBadge fit={p.fit} />
          {p.open_to_work && <Tag>Open to work</Tag>}
          {p.in_this_job && <Tag>In this job</Tag>}
          {p.in_other_jobs > 0 && <Tag>{p.in_other_jobs === 1 ? "In 1 other job" : `In ${p.in_other_jobs} other jobs`}</Tag>}
          {p.pool !== undefined && <PoolOwnerTag pool={p.pool} />}
        </div>
        <p className="line-clamp-2 break-words text-sm text-muted-foreground">{p.headline || [p.current_title, p.current_company].filter(Boolean).join(" at ")}</p>
        {p.location && <p className="text-xs text-muted-foreground">{p.location}</p>}
        <p className="text-xs">{p.fit.line}</p>
      </div>
    </li>
  );
}

export function SourcingPanel({ job, canWrite }: { job: Job; canWrite: boolean }) {
  const accounts = useRecruitAccounts(true);
  const account = accounts.data?.find((a) => a.id === job.linkedin_account_id) ?? null;
  const start = job.starting_criteria ?? job.search ?? {};
  const [c, setC] = useState<SearchCriteria>(start);
  const [api, setApi] = useState<SearchApi | null>(null);
  const [result, setResult] = useState<SearchResult | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const search = useSearchCandidates(job.id);
  const add = useAddCandidates(job.id);
  const chosenApi: SearchApi = api ?? account?.default_search ?? "classic";
  const set = <K extends keyof SearchCriteria>(k: K, v: SearchCriteria[K]) => setC((s) => ({ ...s, [k]: v }));
  const recruiterOnly = chosenApi !== "recruiter";
  const empty = !(c.keywords || c.titles?.length || c.skills?.length || c.required_skills?.length || c.locations?.length || c.seniority?.length || c.min_years != null || c.max_years != null || c.open_to_work);

  const run = (cursor?: string | null) =>
    search.mutate({ criteria: c, api: chosenApi, cursor: cursor ?? null }, {
      onSuccess: (r) => {
        setResult((prev) => (cursor && prev ? { ...r, items: [...prev.items, ...r.items.filter((x) => !prev.items.some((y) => y.profile_id === x.profile_id))] } : r));
        if (!cursor) setSelected(new Set());
      },
    });
  const items = result?.items ?? [];
  const addable = useMemo(() => items.filter((p) => !p.in_this_job), [items]);
  const pick = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const addSelected = () => {
    const people = items.filter((p) => selected.has(p.profile_id));
    add.mutate({ people, api: result?.api ?? chosenApi }, {
      onSuccess: () => {
        setResult((r) => (r ? { ...r, items: r.items.map((p) => (selected.has(p.profile_id) ? { ...p, in_this_job: true } : p)) } : r));
        setSelected(new Set());
      },
    });
  };

  if (!job.linkedin_account_id) {
    return (
      <EmptyState icon={Search} title="Choose a LinkedIn account for this job" description="Searching runs through one of your connected LinkedIn accounts. Pick it in the job's details." action={canWrite ? { label: "Open details", href: `/recruit/jobs/${job.id}?tab=details` } : undefined} className="rounded-xl border border-dashed py-14" />
    );
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
      <SectionCard title="Who are you looking for?" description="Starts from the job. Change anything; it is kept for next time.">
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); run(); }}>
          <div>
            <Label htmlFor="src-api" className="mb-1.5 block">Search with</Label>
            <Select value={chosenApi} onValueChange={(v) => setApi(v as SearchApi)}>
              <SelectTrigger id="src-api" className="max-sm:h-11"><SelectValue /></SelectTrigger>
              <SelectContent>{(account?.searches ?? ["classic"]).map((s) => <SelectItem key={s} value={s}>{SEARCH_LABEL[s]}</SelectItem>)}</SelectContent>
            </Select>
            <p className="mt-1 text-xs text-muted-foreground">{SEARCH_HINT[chosenApi]}{account && account.type === "classic" ? " This account has no Sales Navigator or Recruiter seat." : ""}</p>
          </div>
          <div><Label htmlFor="src-titles" className="mb-1.5 block">Job titles</Label><ChipsInput id="src-titles" label="Add a job title" value={c.titles ?? []} max={10} onChange={(v) => set("titles", v)} placeholder="Backend Engineer" /></div>
          <div><Label htmlFor="src-skills" className="mb-1.5 block">Skills</Label><ChipsInput id="src-skills" label="Add a skill" value={c.skills ?? []} onChange={(v) => set("skills", v)} placeholder="Kubernetes" /></div>
          {!recruiterOnly && <div><Label htmlFor="src-req" className="mb-1.5 block">Skills they must list</Label><ChipsInput id="src-req" label="Add a required skill" value={c.required_skills ?? []} max={8} onChange={(v) => set("required_skills", v)} placeholder="Go" /></div>}
          <div><Label htmlFor="src-kw" className="mb-1.5 block">Keywords</Label><Input id="src-kw" value={c.keywords ?? ""} onChange={(e) => set("keywords", e.target.value)} maxLength={300} placeholder="fintech OR payments" className="max-sm:h-11" /></div>
          <div><Label className="mb-1.5 block">Locations</Label><LocationPicker accountId={job.linkedin_account_id} value={c.locations ?? []} onChange={(v) => set("locations", v)} /></div>
          {chosenApi !== "classic" && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div><Label htmlFor="src-min" className="mb-1.5 block">Min years</Label><Input id="src-min" inputMode="numeric" value={c.min_years ?? ""} onChange={(e) => set("min_years", e.target.value === "" ? null : Math.max(0, Math.min(50, Number(e.target.value) || 0)))} className="max-sm:h-11" /></div>
                <div><Label htmlFor="src-max" className="mb-1.5 block">Max years</Label><Input id="src-max" inputMode="numeric" value={c.max_years ?? ""} onChange={(e) => set("max_years", e.target.value === "" ? null : Math.max(0, Math.min(50, Number(e.target.value) || 0)))} className="max-sm:h-11" /></div>
              </div>
              <fieldset>
                <legend className="mb-1.5 text-sm font-medium">Seniority</legend>
                <div className="flex flex-wrap gap-1.5">
                  {SENIORITIES.map((s) => {
                    const on = c.seniority?.includes(s) ?? false;
                    return <button key={s} type="button" aria-pressed={on} onClick={() => set("seniority", on ? (c.seniority ?? []).filter((x) => x !== s) : [...(c.seniority ?? []), s])} className={cn("rounded-full border px-3 py-1 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:py-2", on ? "border-primary bg-primary/10 font-medium" : "hover:bg-muted")}>{SENIORITY_LABEL[s]}</button>;
                  })}
                </div>
              </fieldset>
            </>
          )}
          {chosenApi === "recruiter" && (
            <>
              <div className="flex items-center justify-between gap-3"><Label htmlFor="src-otw">Only people open to work</Label><Switch id="src-otw" checked={!!c.open_to_work} onCheckedChange={(v) => set("open_to_work", v)} /></div>
              <div><Label htmlFor="src-ex" className="mb-1.5 block">Leave out people at</Label><ChipsInput id="src-ex" label="Add a company to leave out" value={c.exclude_companies ?? []} max={10} onChange={(v) => set("exclude_companies", v)} placeholder="Your own company" /></div>
              <div className="flex items-center justify-between gap-3"><Label htmlFor="src-hide">Hide people this seat viewed in the last 30 days</Label><Switch id="src-hide" checked={!!c.hide_viewed_days} onCheckedChange={(v) => set("hide_viewed_days", v ? 30 : null)} /></div>
            </>
          )}
          {!canWrite && <p className="text-sm text-muted-foreground" role="status">Your role can view this job. Ask an owner or member to search LinkedIn.</p>}
          <Button type="submit" className="w-full max-sm:h-11" disabled={!canWrite || empty || search.isPending || account?.calls_left === 0}>
            {search.isPending && !search.variables?.cursor ? <Loader2 className="animate-spin" aria-hidden /> : <Search aria-hidden />} Search LinkedIn
          </Button>
          <p className="text-xs text-muted-foreground" aria-live="polite">
            {account?.calls_left === 0 ? "This account used today's Recruit budget. It resets at 00:00 UTC." : account?.calls_left != null ? `About ${result?.calls_left ?? account.calls_left} searches left today on ${account.name}. Each page is one.` : ""}
          </p>
        </form>
      </SectionCard>

      <div className="min-w-0 space-y-3">
        {result?.unused.length ? (
          <InlineNotice tone="info" title={`${SEARCH_LABEL[result.api]} cannot use some of this`}>
            Not used: {result.unused.join(", ")}. The fit check still reads them on every result.
          </InlineNotice>
        ) : null}
        {search.isPending && !search.variables?.cursor && !result ? (
          <div className="space-y-3" aria-busy="true" aria-label="Searching LinkedIn">{[0, 1, 2].map((i) => <div key={i} className="h-24 animate-pulse rounded-xl border bg-muted/40" />)}</div>
        ) : !result ? (
          <EmptyState icon={Search} title="Search to see candidates" description="Results show the fit for this job at once: the must-haves each person meets and what is missing." className="rounded-xl border border-dashed py-16" />
        ) : !items.length ? (
          <EmptyState variant="no-results" title="Nobody matched" description="Remove a location or a skill, or use fewer job titles." className="rounded-xl border border-dashed py-16" />
        ) : (
          <>
            <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-background/95 px-3 py-2 backdrop-blur">
              <p className="text-sm" aria-live="polite">
                {result.total ? `About ${result.total.toLocaleString("en-US")} people. ` : ""}Showing {items.length}{selected.size ? `, ${selected.size} selected` : ""}.
              </p>
              {canWrite && (
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="ghost" className="max-sm:h-11" onClick={() => setSelected(new Set(addable.filter((p) => p.fit.tier === "strong" || p.fit.tier === "good").map((p) => p.profile_id)))}>Select good fits</Button>
                  <Button size="sm" className="max-sm:h-11" disabled={!selected.size || add.isPending} onClick={addSelected}><UserPlus aria-hidden /> Add {selected.size || ""} to pipeline</Button>
                </div>
              )}
            </div>
            <ul className="space-y-2" aria-label="Search results">
              {items.map((p) => <Row key={p.profile_id} p={p} checked={selected.has(p.profile_id)} onCheck={() => pick(p.profile_id)} canWrite={canWrite} />)}
            </ul>
            {result.cursor && (
              <div className="flex justify-center"><Button variant="outline" className="max-sm:h-11" disabled={search.isPending} onClick={() => run(result.cursor)}>{search.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null} Show more</Button></div>
            )}
            <p className="flex items-start gap-1.5 text-xs text-muted-foreground"><Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />Adding saves people to this job and its list. Nobody is contacted until you start a sequence in <Link className="underline underline-offset-2" to={`/recruit/jobs/${job.id}?tab=outreach`}>Outreach</Link>.</p>
          </>
        )}
      </div>
    </div>
  );
}
