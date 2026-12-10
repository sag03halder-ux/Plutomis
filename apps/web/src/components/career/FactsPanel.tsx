import { useEffect, useMemo, useState } from "react";
import { ChevronDown } from "lucide-react";
import { SaveBar, SectionCard } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { Application, ApplicationPatch } from "@/lib/api/career-api";
import { cn } from "@/lib/utils";
import { fromLocalInput, noDashes, toLocalInput } from "./career-format";
import { usePatchApplication } from "./career-hooks";
import { CareerNotice } from "./CareerStates";

type Form = { title: string; company_name: string; location: string; url: string; description: string; applied_at: string; salary_min: string; salary_max: string; salary_currency: string; next_step: string; reminder_at: string; notes: string };

const formOf = (a: Application, description: string | null): Form => ({
  title: a.title, company_name: a.company_name, location: a.location ?? "", url: a.url ?? "", description: description ?? "",
  applied_at: a.applied_at ?? "", salary_min: a.salary_min?.toString() ?? "", salary_max: a.salary_max?.toString() ?? "", salary_currency: a.salary_currency ?? "",
  next_step: a.next_step ?? "", reminder_at: toLocalInput(a.reminder_at), notes: a.notes ?? "",
});

const num = (s: string) => (s.trim() === "" ? null : Math.max(0, Math.round(Number(s.replace(/[^\d.]/g, "")))));

/** Only the fields that changed. A LinkedIn job keeps the posting's title, company and description. */
export function diffPatch(before: Form, after: Form, handAdded: boolean): ApplicationPatch {
  const p: ApplicationPatch = {};
  const ch = (k: keyof Form) => before[k] !== after[k];
  if (handAdded) {
    if (ch("title") && after.title.trim()) p.title = after.title.trim();
    if (ch("company_name")) p.company_name = after.company_name.trim();
    if (ch("location")) p.location = after.location.trim() || null;
    if (ch("url")) p.url = after.url.trim() || null;
    if (ch("description")) p.description = after.description.trim() || null;
  }
  if (ch("applied_at")) p.applied_at = after.applied_at || null;
  if (ch("salary_min")) p.salary_min = num(after.salary_min);
  if (ch("salary_max")) p.salary_max = num(after.salary_max);
  if (ch("salary_currency")) p.salary_currency = after.salary_currency.trim().toUpperCase() || null;
  if (ch("next_step")) p.next_step = after.next_step.trim() || null;
  if (ch("reminder_at")) p.reminder_at = fromLocalInput(after.reminder_at);
  if (ch("notes")) p.notes = after.notes.trim() || null;
  return p;
}

/** The card's facts, editable in place, with the job description (folded on a phone, editable for a job added by hand). */
export function FactsPanel({ app, description, canWrite }: { app: Application; description: string | null; canWrite: boolean }) {
  const handAdded = !app.job_id;
  const base = useMemo(() => formOf(app, description), [app, description]);
  const [f, setF] = useState<Form>(base);
  const [openDesc, setOpenDesc] = useState(false);
  useEffect(() => setF(base), [base]);
  const patch = usePatchApplication();
  const set = (k: keyof Form, v: string) => setF((x) => ({ ...x, [k]: v }));
  const changes = diffPatch(base, f, handAdded);
  const dirty = Object.keys(changes).length > 0;
  const curBad = !!f.salary_currency.trim() && !/^[A-Za-z]{3}$/.test(f.salary_currency.trim());
  const urlBad = handAdded && !!f.url.trim() && !/^https:\/\/\S+\.\S+/i.test(f.url.trim());
  const rangeBad = num(f.salary_min) !== null && num(f.salary_max) !== null && (num(f.salary_min) as number) > (num(f.salary_max) as number);
  const save = () => { if (!curBad && !urlBad && !rangeBad) patch.mutate({ id: app.id, patch: changes }); };
  const ro = !canWrite;
  const field = "max-sm:h-11";

  return (
    <div className="space-y-4">
      <SectionCard title="Details" description={ro ? "Your workspace role can view these but not change them." : "Change anything and save."}>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 [&>*]:min-w-0">
          {handAdded && (
            <>
              <div className="space-y-1.5"><Label htmlFor="f-title">Job title</Label><Input id="f-title" value={f.title} maxLength={300} disabled={ro} onChange={(e) => set("title", e.target.value)} className={field} /></div>
              <div className="space-y-1.5"><Label htmlFor="f-company">Company</Label><Input id="f-company" value={f.company_name} maxLength={255} disabled={ro} onChange={(e) => set("company_name", e.target.value)} className={field} /></div>
              <div className="space-y-1.5"><Label htmlFor="f-place">Place</Label><Input id="f-place" value={f.location} maxLength={255} disabled={ro} onChange={(e) => set("location", e.target.value)} className={field} /></div>
              <div className="space-y-1.5">
                <Label htmlFor="f-url">Link to the job</Label>
                <Input id="f-url" value={f.url} disabled={ro} placeholder="https://" onChange={(e) => set("url", e.target.value)} aria-invalid={urlBad || undefined} className={field} />
                {urlBad && <p className="text-xs text-danger-fg">Use a full link that starts with https://</p>}
              </div>
            </>
          )}
          <div className="space-y-1.5"><Label htmlFor="f-applied">Applied on</Label><Input id="f-applied" type="date" value={f.applied_at} disabled={ro} onChange={(e) => set("applied_at", e.target.value)} className={field} /></div>
          <div className="space-y-1.5"><Label htmlFor="f-reminder">Reminder</Label><Input id="f-reminder" type="datetime-local" value={f.reminder_at} disabled={ro} onChange={(e) => set("reminder_at", e.target.value)} className={field} /></div>
          <fieldset className="space-y-1.5 md:col-span-2">
            <legend className="text-sm font-medium">Salary</legend>
            <div className="grid grid-cols-[1fr_1fr_5.5rem] gap-2">
              <div><Label htmlFor="f-smin" className="sr-only">Lowest</Label><Input id="f-smin" inputMode="numeric" placeholder="From" value={f.salary_min} disabled={ro} onChange={(e) => set("salary_min", e.target.value)} className={field} /></div>
              <div><Label htmlFor="f-smax" className="sr-only">Highest</Label><Input id="f-smax" inputMode="numeric" placeholder="To" value={f.salary_max} disabled={ro} onChange={(e) => set("salary_max", e.target.value)} className={field} /></div>
              <div><Label htmlFor="f-cur" className="sr-only">Currency</Label><Input id="f-cur" placeholder="USD" maxLength={3} value={f.salary_currency} disabled={ro} onChange={(e) => set("salary_currency", e.target.value.toUpperCase())} aria-invalid={curBad || undefined} className={field} /></div>
            </div>
            {curBad && <p className="text-xs text-danger-fg">Use a three letter currency code, for example USD or EUR.</p>}
            {rangeBad && <p className="text-xs text-danger-fg">The lowest salary is above the highest.</p>}
          </fieldset>
          <div className="space-y-1.5 md:col-span-2"><Label htmlFor="f-next">Next step</Label><Input id="f-next" value={f.next_step} maxLength={300} disabled={ro} placeholder="Follow up with the recruiter on Friday" onChange={(e) => set("next_step", e.target.value)} className={field} /></div>
          <div className="space-y-1.5 md:col-span-2"><Label htmlFor="f-notes">Notes</Label><Textarea id="f-notes" value={f.notes} maxLength={10000} rows={4} disabled={ro} onChange={(e) => set("notes", e.target.value)} /></div>
        </div>
        <CareerNotice error={patch.error} onDismiss={() => patch.reset()} className="mt-3" />
      </SectionCard>
      {canWrite && <SaveBar dirty={dirty} saving={patch.isPending} onSave={save} onDiscard={() => setF(base)} />}

      <SectionCard
        title="Job description"
        description={handAdded ? "Pasted by you. The fit check and the drafts read it." : "From the LinkedIn posting."}
        actions={<Button variant="ghost" size="sm" onClick={() => setOpenDesc((o) => !o)} aria-expanded={openDesc} aria-controls="job-desc" className="gap-1 max-sm:h-11">{openDesc ? "Fold" : "Show all"} <ChevronDown className={cn("size-4 transition-transform", openDesc && "rotate-180")} aria-hidden /></Button>}
      >
        <div id="job-desc">
          {handAdded && canWrite ? (
            <Textarea aria-label="Job description" value={f.description} maxLength={20000} rows={openDesc ? 18 : 6} onChange={(e) => set("description", e.target.value)} placeholder="Paste the job description here" />
          ) : description ? (
            <p className={cn("whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground/90", !openDesc && "line-clamp-6")}>{noDashes(description)}</p>
          ) : (
            <p className="text-sm text-muted-foreground">No description yet. The keyword check reads it from LinkedIn the first time it runs.</p>
          )}
        </div>
      </SectionCard>
    </div>
  );
}
