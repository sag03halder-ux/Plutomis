import { useEffect, useMemo, useState } from "react";
import { LockIcon } from "lucide-react";
import { SaveBar, SectionCard } from "@/components/ds";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { SENIORITIES, WORK_MODES, type CareerProfile, type ProfilePatch, type Seniority, type WorkMode } from "@/lib/api/career-api";
import { ChipToggles } from "./ChipToggles";
import { ChipsInput } from "./ChipsInput";
import { SENIORITY_LABEL, WORK_MODE_LABEL } from "./career-format";
import { useSaveProfile } from "./career-hooks";
import { CareerNotice } from "./CareerStates";

type Form = { target_titles: string[]; target_locations: string[]; seniority: Seniority[]; work_modes: WorkMode[]; min_salary: string; salary_currency: string; resume_text: string; highlights: string };
const formOf = (p: CareerProfile): Form => ({
  target_titles: p.target_titles, target_locations: p.target_locations, seniority: p.seniority, work_modes: p.work_modes,
  min_salary: p.min_salary?.toString() ?? "", salary_currency: p.salary_currency ?? "", resume_text: p.resume_text, highlights: p.highlights,
});
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Only what changed, in the shape the server takes. */
export function profileChanges(before: Form, after: Form): ProfilePatch {
  const p: ProfilePatch = {};
  for (const k of ["target_titles", "target_locations", "seniority", "work_modes"] as const) if (!same(before[k], after[k])) (p as any)[k] = after[k];
  if (before.min_salary !== after.min_salary) p.min_salary = after.min_salary.trim() ? Math.max(0, Math.round(Number(after.min_salary.replace(/[^\d.]/g, "")))) : null;
  if (before.salary_currency !== after.salary_currency) p.salary_currency = after.salary_currency.trim().toUpperCase() || null;
  if (before.resume_text !== after.resume_text) p.resume_text = after.resume_text;
  if (before.highlights !== after.highlights) p.highlights = after.highlights;
  return p;
}

/** What the person wants and their resume text. The checks and the AI only use facts from here and from their own LinkedIn profile. */
export function ProfileForm({ profile, canWrite }: { profile: CareerProfile; canWrite: boolean }) {
  const base = useMemo(() => formOf(profile), [profile]);
  const [f, setF] = useState<Form>(base);
  useEffect(() => setF(base), [base]);
  const save = useSaveProfile();
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }));
  const changes = profileChanges(base, f);
  const dirty = Object.keys(changes).length > 0;
  const curBad = !!f.salary_currency.trim() && !/^[A-Za-z]{3}$/.test(f.salary_currency.trim());
  const ro = !canWrite;
  return (
    <div className="space-y-4">
      <SectionCard title="What you are looking for" description="Used for the profile tips and to keep drafts on target.">
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 [&>*]:min-w-0">
          <ChipsInput label="Target roles" value={f.target_titles} onChange={(v) => set("target_titles", v)} max={10} placeholder="Product designer" disabled={ro} />
          <ChipsInput label="Places" value={f.target_locations} onChange={(v) => set("target_locations", v)} max={10} placeholder="Berlin, Remote in Europe" disabled={ro} />
          {ro ? (
            <p className="text-sm text-muted-foreground">Experience level: {f.seniority.map((s) => SENIORITY_LABEL[s]).join(", ") || "Not set"}. Work mode: {f.work_modes.map((s) => WORK_MODE_LABEL[s]).join(", ") || "Not set"}.</p>
          ) : (
            <>
              <ChipToggles label="Experience level" options={SENIORITIES.map((s) => ({ value: s, label: SENIORITY_LABEL[s] }))} value={f.seniority} onChange={(v) => set("seniority", v)} />
              <ChipToggles label="Work mode" options={WORK_MODES.map((s) => ({ value: s, label: WORK_MODE_LABEL[s] }))} value={f.work_modes} onChange={(v) => set("work_modes", v)} />
            </>
          )}
          <fieldset className="space-y-1.5">
            <legend className="text-sm font-medium">Lowest salary you would take</legend>
            <div className="grid grid-cols-[1fr_5.5rem] gap-2">
              <div><Label htmlFor="p-sal" className="sr-only">Amount per year</Label><Input id="p-sal" inputMode="numeric" placeholder="Per year" value={f.min_salary} disabled={ro} onChange={(e) => set("min_salary", e.target.value)} className="max-sm:h-11" /></div>
              <div><Label htmlFor="p-cur" className="sr-only">Currency</Label><Input id="p-cur" placeholder="USD" maxLength={3} value={f.salary_currency} disabled={ro} onChange={(e) => set("salary_currency", e.target.value.toUpperCase())} aria-invalid={curBad || undefined} className="max-sm:h-11" /></div>
            </div>
            {curBad && <p className="text-xs text-danger-fg">Use a three letter currency code, for example USD or EUR.</p>}
          </fieldset>
        </div>
      </SectionCard>
      <SectionCard
        title="Your resume"
        description={<span className="inline-flex items-center gap-1.5"><LockIcon className="size-3.5" aria-hidden /> Only you can see this. The AI never adds facts that are not here or on your LinkedIn profile.</span>}
      >
        <div className="space-y-4">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2"><Label htmlFor="p-resume">Resume text</Label><span className="text-xs tabular-nums text-muted-foreground">{f.resume_text.length.toLocaleString()} / 30,000</span></div>
            <Textarea id="p-resume" value={f.resume_text} maxLength={30000} rows={14} disabled={ro} placeholder="Paste your resume as plain text: roles, dates, what you did and the results." onChange={(e) => set("resume_text", e.target.value)} className="font-mono text-xs leading-relaxed sm:text-sm" />
          </div>
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2"><Label htmlFor="p-high">Highlights</Label><span className="text-xs tabular-nums text-muted-foreground">{f.highlights.length.toLocaleString()} / 3,000</span></div>
            <Textarea id="p-high" value={f.highlights} maxLength={3000} rows={4} disabled={ro} placeholder="Wins you want letters and notes to be able to use" onChange={(e) => set("highlights", e.target.value)} />
          </div>
        </div>
      </SectionCard>
      <CareerNotice error={save.error} onDismiss={() => save.reset()} />
      {canWrite && <SaveBar dirty={dirty} saving={save.isPending} onSave={() => { if (!curBad) save.mutate(changes); }} onDiscard={() => setF(base)} saveLabel="Save profile" />}
    </div>
  );
}
