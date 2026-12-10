/**
 * The job (requisition) form, for a new job and for a job's Details tab. Must-haves are short and checkable ("Go", "5+ years of PostgreSQL"): the fit
 * check reads them against every candidate. The LinkedIn account decides which searches the job can use and is the sender of its sequences.
 */
import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { SaveBar, SectionCard } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useMeetingTypes } from "@/hooks/useBooking";
import { useWorkspaceMembers } from "@/hooks/useWorkspaceMembers";
import type { EmploymentType, Job, JobInput, JobSeniority, JobStatus, LocationRef, Workplace } from "@/lib/api/recruit-api";
import { EMPLOYMENT_LABEL, JOB_SENIORITY_LABEL, JOB_STATUS_LABEL, SEARCH_LABEL, WORKPLACE_LABEL } from "@/lib/recruit";
import { ChipsInput } from "./RecruitBits";
import { LocationPicker } from "./LocationPicker";
import { useRecruitAccounts } from "./recruit-hooks";
import { ClientPicker } from "./agency/AgencyBits";

const NONE = "__none__";

interface FormState {
  title: string;
  status: JobStatus;
  location_text: string;
  locations: LocationRef[];
  workplace: Workplace | null;
  employment_type: EmploymentType | null;
  seniority: JobSeniority | null;
  min_years: string;
  max_years: string;
  description: string;
  must_haves: string[];
  nice_to_haves: string[];
  salary_min: string;
  salary_max: string;
  salary_currency: string;
  salary_period: "year" | "month" | "hour" | null;
  hiring_manager_id: string | null;
  hiring_manager_name: string;
  linkedin_account_id: string | null;
  meeting_type_id: string | null;
  /** agency mode only */
  client_id?: string | null;
}

const stateOf = (j?: Job | null, clientId: string | null = null): FormState => ({
  title: j?.title ?? "",
  status: j?.status ?? "draft",
  location_text: j?.location_text ?? "",
  locations: j?.locations ?? [],
  workplace: j?.workplace ?? null,
  employment_type: j?.employment_type ?? "full_time",
  seniority: j?.seniority ?? null,
  min_years: j?.min_years === null || j?.min_years === undefined ? "" : String(j.min_years),
  max_years: j?.max_years === null || j?.max_years === undefined ? "" : String(j.max_years),
  description: j?.description ?? "",
  must_haves: j?.must_haves ?? [],
  nice_to_haves: j?.nice_to_haves ?? [],
  salary_min: j?.salary?.min === null || j?.salary?.min === undefined ? "" : String(j.salary.min),
  salary_max: j?.salary?.max === null || j?.salary?.max === undefined ? "" : String(j.salary.max),
  salary_currency: j?.salary?.currency ?? "",
  salary_period: (j?.salary?.period as FormState["salary_period"]) ?? "year",
  hiring_manager_id: j?.hiring_manager?.id ?? null,
  hiring_manager_name: j?.hiring_manager?.name ?? "",
  linkedin_account_id: j?.linkedin_account_id ?? null,
  meeting_type_id: j?.meeting_type_id ?? null,
  client_id: j?.client?.id ?? clientId,
});

const num = (s: string) => (s.trim() === "" ? null : Number(s));
/** `agency`: the client goes with the job (agency mode only; in-house the field is not sent at all, so the request is as before). */
export function bodyOf(f: FormState, agency = false): JobInput {
  return {
    ...(agency ? { client_id: f.client_id ?? null } : {}),
    title: f.title.trim(),
    status: f.status,
    location_text: f.location_text.trim() || null,
    locations: f.locations,
    workplace: f.workplace,
    employment_type: f.employment_type,
    seniority: f.seniority,
    min_years: num(f.min_years),
    max_years: num(f.max_years),
    description: f.description.trim() || null,
    must_haves: f.must_haves,
    nice_to_haves: f.nice_to_haves,
    salary_min: num(f.salary_min),
    salary_max: num(f.salary_max),
    salary_currency: f.salary_currency.trim() ? f.salary_currency.trim().toUpperCase() : null,
    salary_period: f.salary_min || f.salary_max ? f.salary_period : null,
    hiring_manager_id: f.hiring_manager_id,
    hiring_manager_name: f.hiring_manager_id ? null : f.hiring_manager_name.trim() || null,
    linkedin_account_id: f.linkedin_account_id,
    meeting_type_id: f.meeting_type_id,
  };
}

/** What is wrong with the form, by field, in plain words (empty when it can be saved). */
export function problemsOf(f: FormState): Partial<Record<keyof FormState, string>> {
  const p: Partial<Record<keyof FormState, string>> = {};
  if (!f.title.trim()) p.title = "Give the job a title";
  const years = (s: string) => s.trim() !== "" && (!/^\d{1,2}$/.test(s.trim()) || Number(s) > 50);
  if (years(f.min_years)) p.min_years = "A whole number from 0 to 50";
  if (years(f.max_years)) p.max_years = "A whole number from 0 to 50";
  if (!p.min_years && !p.max_years && f.min_years && f.max_years && Number(f.min_years) > Number(f.max_years)) p.max_years = "More than the minimum, please";
  const money = (s: string) => s.trim() !== "" && !/^\d{1,9}$/.test(s.trim());
  if (money(f.salary_min)) p.salary_min = "Digits only, no commas";
  if (money(f.salary_max)) p.salary_max = "Digits only, no commas";
  if (!p.salary_min && !p.salary_max && f.salary_min && f.salary_max && Number(f.salary_min) > Number(f.salary_max)) p.salary_max = "More than the lowest, please";
  if (f.salary_currency.trim() && !/^[A-Za-z]{3}$/.test(f.salary_currency.trim())) p.salary_currency = "Three letters, like EUR or INR";
  return p;
}

function Field({ id, label, hint, error, children, className }: { id: string; label: string; hint?: ReactNode; error?: string; children: ReactNode; className?: string }) {
  return (
    <div className={className}>
      <Label htmlFor={id} className="mb-1.5 block">{label}</Label>
      {children}
      {error ? <p id={`${id}-error`} className="mt-1 text-xs text-danger-fg" role="alert">{error}</p> : hint ? <p className="mt-1 text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

function Choice<T extends string>({ id, value, onChange, options, placeholder, allowNone = true, disabled }: { id: string; value: T | null; onChange: (v: T | null) => void; options: Array<[T, string]>; placeholder: string; allowNone?: boolean; disabled?: boolean }) {
  return (
    <Select disabled={disabled} value={value ?? NONE} onValueChange={(v) => onChange(v === NONE ? null : (v as T))}>
      <SelectTrigger id={id} className="max-sm:h-11"><SelectValue placeholder={placeholder} /></SelectTrigger>
      <SelectContent>
        {allowNone && <SelectItem value={NONE}>{placeholder}</SelectItem>}
        {options.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

export function JobForm({ job, saving, canWrite, onSubmit, submitLabel, onCancel, agency = false, clientId = null }: { job?: Job | null; saving: boolean; canWrite: boolean; onSubmit: (body: JobInput) => void; submitLabel: string; onCancel?: () => void; agency?: boolean; clientId?: string | null }) {
  const initial = useMemo(() => stateOf(job, clientId), [job, clientId]);
  const [f, setF] = useState<FormState>(initial);
  const [tried, setTried] = useState(false);
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF((s) => ({ ...s, [k]: v }));
  const accounts = useRecruitAccounts();
  const members = useWorkspaceMembers();
  const meetingTypes = useMeetingTypes();
  const problems = problemsOf(f);
  const show = (k: keyof FormState) => (tried || k !== "title" ? problems[k] : undefined);
  const dirty = JSON.stringify(f) !== JSON.stringify(initial);
  const account = accounts.data?.find((a) => a.id === f.linkedin_account_id) ?? null;

  const submit = () => {
    setTried(true);
    if (Object.keys(problems).length) return;
    onSubmit(bodyOf(f, agency));
  };
  const ro = !canWrite;

  return (
    <form className="space-y-6" onSubmit={(e) => { e.preventDefault(); submit(); }} noValidate>
      {ro && <p className="text-sm text-muted-foreground" role="status">You can view this job. Ask an owner or member to change it.</p>}
      <SectionCard title="The role" description="What you are hiring for. The title also seeds the first candidate search.">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="job-title" label="Job title" error={show("title")} className="sm:col-span-2">
            <Input id="job-title" value={f.title} disabled={ro} onChange={(e) => set("title", e.target.value)} maxLength={200} placeholder="Senior Backend Engineer" aria-invalid={!!show("title")} aria-describedby={show("title") ? "job-title-error" : undefined} className="max-sm:h-11" />
          </Field>
          {agency && (
            <Field id="job-client" label="Client" hint="The company you are hiring for. Its fee terms are used when you place someone." className="sm:col-span-2">
              <ClientPicker id="job-client" value={f.client_id ?? null} onChange={(v) => set("client_id", v)} disabled={ro} />
            </Field>
          )}
          {job && (
            <Field id="job-status" label="Status" hint="Open jobs come first in the list.">
              <Choice disabled={ro} id="job-status" value={f.status} onChange={(v) => set("status", v ?? "draft")} options={Object.entries(JOB_STATUS_LABEL) as Array<[JobStatus, string]>} placeholder="Draft" allowNone={false} />
            </Field>
          )}
          <Field id="job-type" label="Employment type">
            <Choice disabled={ro} id="job-type" value={f.employment_type} onChange={(v) => set("employment_type", v)} options={Object.entries(EMPLOYMENT_LABEL) as Array<[EmploymentType, string]>} placeholder="Not set" />
          </Field>
          <Field id="job-seniority" label="Seniority">
            <Choice disabled={ro} id="job-seniority" value={f.seniority} onChange={(v) => set("seniority", v)} options={Object.entries(JOB_SENIORITY_LABEL) as Array<[JobSeniority, string]>} placeholder="Not set" />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field id="job-min" label="Min years" error={show("min_years")}>
              <Input id="job-min" inputMode="numeric" value={f.min_years} disabled={ro} onChange={(e) => set("min_years", e.target.value)} placeholder="Any" className="max-sm:h-11" />
            </Field>
            <Field id="job-max" label="Max years" error={show("max_years")}>
              <Input id="job-max" inputMode="numeric" value={f.max_years} disabled={ro} onChange={(e) => set("max_years", e.target.value)} placeholder="Any" className="max-sm:h-11" />
            </Field>
          </div>
        </div>
      </SectionCard>

      <SectionCard title="Requirements" description="Short, checkable items. Every candidate is checked against them, and the board shows what is met and what is missing.">
        <div className="grid gap-4">
          <Field id="job-must" label="Must-haves" hint="Press Enter after each one. For example: Go, Kubernetes, 5+ years of PostgreSQL.">
            <ChipsInput id="job-must" label="Add a must-have" value={f.must_haves} onChange={(v) => set("must_haves", v)} placeholder="Add a must-have" disabled={ro} />
          </Field>
          <Field id="job-nice" label="Nice to have">
            <ChipsInput id="job-nice" label="Add a nice-to-have" value={f.nice_to_haves} onChange={(v) => set("nice_to_haves", v)} placeholder="Add a nice-to-have" disabled={ro} />
          </Field>
          <Field id="job-desc" label="Description" hint="Shown on the LinkedIn posting if you post the job. At least 100 characters to post.">
            <Textarea id="job-desc" value={f.description} disabled={ro} onChange={(e) => set("description", e.target.value)} rows={8} maxLength={20000} placeholder="What the team does, what this person will own, how you work." />
          </Field>
        </div>
      </SectionCard>

      <SectionCard title="People and tools" description="The LinkedIn account searches, posts the job and sends the sequences; choose it first so locations can be looked up. The meeting type is used for interview links.">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="job-account" label="LinkedIn account" hint={account ? `Searches with: ${account.searches.map((s) => SEARCH_LABEL[s]).join(", ")}.` : accounts.data && !accounts.data.length ? <>No LinkedIn account yet. <Link to="/accounts" className="underline underline-offset-2">Connect one</Link>.</> : "Needed to search, post and send."}>
            <Choice disabled={ro} id="job-account" value={f.linkedin_account_id} onChange={(v) => set("linkedin_account_id", v)} options={(accounts.data ?? []).map((a) => [a.id, `${a.name} (${SEARCH_LABEL[a.type]})`] as [string, string])} placeholder={accounts.isLoading ? "Loading accounts" : "Choose an account"} />
          </Field>
          <Field id="job-mt" label="Interview meeting type" hint={meetingTypes.data && !meetingTypes.data.length ? <>No meeting types yet. <Link to="/calendar" className="underline underline-offset-2">Create one in Calendar</Link>.</> : "Candidates book a time through its booking page."}>
            <Choice disabled={ro} id="job-mt" value={f.meeting_type_id} onChange={(v) => set("meeting_type_id", v)} options={(meetingTypes.data ?? []).filter((m: any) => m.is_active !== false).map((m) => [m.id, `${m.name} (${m.duration_min} min)`] as [string, string])} placeholder="None" />
          </Field>
          <Field id="job-hm" label="Hiring manager">
            <Choice disabled={ro} id="job-hm" value={f.hiring_manager_id} onChange={(v) => set("hiring_manager_id", v)} options={(members.data ?? []).map((m) => [m.user_id, m.name] as [string, string])} placeholder="Someone outside the workspace" />
          </Field>
          {!f.hiring_manager_id && (
            <Field id="job-hm-name" label="Hiring manager name" hint="When they are not a member of this workspace.">
              <Input id="job-hm-name" value={f.hiring_manager_name} disabled={ro} onChange={(e) => set("hiring_manager_name", e.target.value)} maxLength={120} className="max-sm:h-11" />
            </Field>
          )}
        </div>
      </SectionCard>

      <SectionCard title="Location and pay">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="job-loc" label="Location" hint="As you would say it, for example Berlin or Bengaluru.">
            <Input id="job-loc" value={f.location_text} disabled={ro} onChange={(e) => set("location_text", e.target.value)} maxLength={200} className="max-sm:h-11" />
          </Field>
          <Field id="job-workplace" label="Workplace">
            <Choice disabled={ro} id="job-workplace" value={f.workplace} onChange={(v) => set("workplace", v)} options={Object.entries(WORKPLACE_LABEL) as Array<[Workplace, string]>} placeholder="Not set" />
          </Field>
          <Field id="job-li-loc" label="LinkedIn locations" hint="Used by the candidate search and the LinkedIn posting." className="sm:col-span-2">
            <LocationPicker accountId={f.linkedin_account_id} value={f.locations} onChange={(v) => set("locations", v)} disabled={ro} />
          </Field>
          <div className="grid grid-cols-2 gap-3 sm:col-span-2 sm:grid-cols-4">
            <Field id="job-sal-min" label="Salary from" error={show("salary_min")}>
              <Input id="job-sal-min" inputMode="numeric" value={f.salary_min} disabled={ro} onChange={(e) => set("salary_min", e.target.value)} className="max-sm:h-11" />
            </Field>
            <Field id="job-sal-max" label="Salary to" error={show("salary_max")}>
              <Input id="job-sal-max" inputMode="numeric" value={f.salary_max} disabled={ro} onChange={(e) => set("salary_max", e.target.value)} className="max-sm:h-11" />
            </Field>
            <Field id="job-cur" label="Currency" error={show("salary_currency")}>
              <Input id="job-cur" value={f.salary_currency} disabled={ro} onChange={(e) => set("salary_currency", e.target.value)} maxLength={3} placeholder="EUR" className="uppercase max-sm:h-11" />
            </Field>
            <Field id="job-period" label="Per">
              <Choice disabled={ro} id="job-period" value={f.salary_period} onChange={(v) => set("salary_period", v)} options={[["year", "Year"], ["month", "Month"], ["hour", "Hour"]]} placeholder="Year" allowNone={false} />
            </Field>
          </div>
        </div>
      </SectionCard>

      {canWrite && (job ? (
        <SaveBar dirty={dirty} saving={saving} onSave={submit} onDiscard={() => { setF(initial); setTried(false); }} />
      ) : (
        <div className="flex flex-wrap justify-end gap-2 pb-4">
          {onCancel && <Button type="button" variant="ghost" onClick={onCancel} className="max-sm:h-11">Cancel</Button>}
          <Button type="submit" disabled={saving} className="max-sm:h-11">{saving ? "Saving..." : submitLabel}</Button>
        </div>
      ))}
    </form>
  );
}
