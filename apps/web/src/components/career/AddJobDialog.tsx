import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { STAGES, type Stage } from "@/lib/api/career-api";
import { STAGE_LABEL } from "./career-format";
import { useCreateApplication } from "./career-hooks";
import { CareerNotice } from "./CareerStates";

/** "Add a job" by hand: a job found anywhere (a company site, a referral). The description can be pasted so the fit check and the AI can read it. */
export function AddJobDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const navigate = useNavigate();
  const create = useCreateApplication();
  const [f, setF] = useState({ title: "", company_name: "", location: "", url: "", description: "", stage: "saved" as Stage });
  const set = (k: keyof typeof f, v: string) => setF((x) => ({ ...x, [k]: v }));
  const urlBad = !!f.url.trim() && !/^https:\/\/\S+\.\S+/i.test(f.url.trim());
  const ready = f.title.trim() && f.company_name.trim() && !urlBad;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    try {
      const out = await create.mutateAsync({ title: f.title.trim(), company_name: f.company_name.trim(), location: f.location.trim() || null, url: f.url.trim() || null, description: f.description.trim() || null, stage: f.stage });
      toast.success(`${out.application.title} is in your tracker`);
      onOpenChange(false);
      setF({ title: "", company_name: "", location: "", url: "", description: "", stage: "saved" });
      navigate(`/career/applications/${out.application.id}`);
    } catch {
      /* shown below */
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) create.reset(); onOpenChange(o); }}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add a job</DialogTitle>
          <DialogDescription>For a job you found outside LinkedIn search. Paste the description so the fit check can read it.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4" aria-label="Add a job">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5"><Label htmlFor="aj-title">Job title</Label><Input id="aj-title" value={f.title} maxLength={300} onChange={(e) => set("title", e.target.value)} required className="max-sm:h-11" /></div>
            <div className="space-y-1.5"><Label htmlFor="aj-company">Company</Label><Input id="aj-company" value={f.company_name} maxLength={255} onChange={(e) => set("company_name", e.target.value)} required className="max-sm:h-11" /></div>
            <div className="space-y-1.5"><Label htmlFor="aj-place">Place</Label><Input id="aj-place" value={f.location} maxLength={255} placeholder="Berlin, Remote..." onChange={(e) => set("location", e.target.value)} className="max-sm:h-11" /></div>
            <div className="space-y-1.5">
              <Label htmlFor="aj-stage">Stage</Label>
              <select id="aj-stage" value={f.stage} onChange={(e) => set("stage", e.target.value)} className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:h-11">
                {STAGES.map((s) => <option key={s} value={s}>{STAGE_LABEL[s]}</option>)}
              </select>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="aj-url">Link to the job</Label>
            <Input id="aj-url" type="url" inputMode="url" value={f.url} placeholder="https://" onChange={(e) => set("url", e.target.value)} aria-invalid={urlBad || undefined} aria-describedby={urlBad ? "aj-url-err" : undefined} className="max-sm:h-11" />
            {urlBad && <p id="aj-url-err" className="text-xs text-danger-fg">Use a full link that starts with https://</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="aj-desc">Job description</Label>
            <Textarea id="aj-desc" value={f.description} maxLength={20000} rows={6} onChange={(e) => set("description", e.target.value)} placeholder="Paste the posting here" />
          </div>
          <CareerNotice error={create.error} />
          <DialogFooter className="gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} className="max-sm:h-11">Cancel</Button>
            <Button type="submit" disabled={!ready || create.isPending} className="max-sm:h-11">{create.isPending ? "Adding..." : "Add to tracker"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
