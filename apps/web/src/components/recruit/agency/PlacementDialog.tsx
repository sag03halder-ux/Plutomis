/**
 * Recording a placement (agency mode): start date, first year's salary, the fee (worked out from the client's terms, or typed), the guarantee end
 * (start date plus the client's guarantee days, or typed) and the invoice status. Saving moves the candidate to Placed. No invoice is made.
 */
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { InvoiceStatus, Placement } from "@/lib/api/recruit-agency-api";
import type { Job } from "@/lib/api/recruit-api";
import { INVOICE_LABEL, amountText, feeTermsText } from "@/lib/recruit-agency";
import { useClient, useMemberNames, useSavePlacement } from "./agency-hooks";

const today = () => new Date().toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export function PlacementDialog({ open, onOpenChange, candidate, job, existing }: { open: boolean; onOpenChange: (o: boolean) => void; candidate: { id: string; name: string } | null; job: Job; existing?: Placement | null }) {
  const client = useClient(job.client?.id);
  const save = useSavePlacement();
  const { members, me } = useMemberNames();
  const terms = client.data?.fee ?? null;
  const [start, setStart] = useState(today());
  const [salary, setSalary] = useState("");
  const [currency, setCurrency] = useState("");
  const [fee, setFee] = useState("");
  const [gEnd, setGEnd] = useState("");
  const [invoice, setInvoice] = useState<InvoiceStatus>("not_sent");
  const [recruiter, setRecruiter] = useState<string>(me ?? "");
  const [notes, setNotes] = useState("");
  const [tried, setTried] = useState(false);

  useEffect(() => {
    if (!open) return;
    setStart(existing?.start_date ?? today());
    setSalary(existing?.salary != null ? String(existing.salary) : job.salary?.max != null ? String(job.salary.max) : "");
    setCurrency(existing?.currency ?? terms?.currency ?? job.salary?.currency ?? "");
    setFee(existing?.fee_edited && existing.fee_amount != null ? String(existing.fee_amount) : "");
    setGEnd("");
    setInvoice(existing?.invoice_status ?? "not_sent");
    setRecruiter(existing?.recruiter_id ?? me ?? "");
    setNotes(existing?.notes ?? "");
    setTried(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, existing?.id]);

  const fromTerms = useMemo(() => {
    if (!terms?.type) return null;
    if (terms.type === "fixed") return terms.fixed;
    const s = Number(salary);
    return salary.trim() && Number.isFinite(s) && terms.percent != null ? Math.round(s * terms.percent) / 100 : null;
  }, [terms, salary]);
  const autoEnd = client.data?.guarantee_days && /^\d{4}-\d{2}-\d{2}$/.test(start) ? addDays(start, client.data.guarantee_days) : null;
  const problems: Record<string, string> = {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) problems.start = "Choose the start date";
  if (salary.trim() && !/^\d{1,10}(\.\d{1,2})?$/.test(salary.trim())) problems.salary = "Digits only";
  if (fee.trim() && !/^\d{1,10}(\.\d{1,2})?$/.test(fee.trim())) problems.fee = "Digits only";
  if (currency.trim() && !/^[A-Za-z]{3}$/.test(currency.trim())) problems.currency = "Three letters";
  if (gEnd && gEnd < start) problems.gEnd = "After the start date, please";

  const submit = () => {
    setTried(true);
    if (!candidate || Object.keys(problems).length) return;
    save.mutate({
      candidateId: candidate.id,
      body: {
        start_date: start,
        salary: salary.trim() ? Number(salary) : null,
        currency: currency.trim() ? currency.trim().toUpperCase() : null,
        fee_amount: fee.trim() ? Number(fee) : null,
        ...(gEnd ? { guarantee_end: gEnd } : {}),
        invoice_status: invoice,
        recruiter_id: recruiter || null,
        notes: notes.trim() || null,
      },
    }, { onSuccess: () => onOpenChange(false) });
  };
  const err = (k: string) => (tried && problems[k] ? <p className="mt-1 text-xs text-danger-fg" role="alert">{problems[k]}</p> : null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{existing ? "Edit the placement" : `Place ${candidate?.name ?? "the candidate"}`}</DialogTitle>
          <DialogDescription>{job.client ? `With ${job.client.name}. ${terms ? feeTermsText(terms) : "Loading the fee terms"}${client.data?.guarantee_days ? `, ${client.data.guarantee_days} day guarantee` : ""}.` : "This job has no client, so the fee is what you type."}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4 sm:grid-cols-2" noValidate onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <div><Label htmlFor="pl-start" className="mb-1.5 block">Start date</Label><Input id="pl-start" type="date" value={start} onChange={(e) => setStart(e.target.value)} className="max-sm:h-11" />{err("start")}</div>
          <div className="grid grid-cols-[1fr_5rem] gap-2">
            <div><Label htmlFor="pl-salary" className="mb-1.5 block">First year salary</Label><Input id="pl-salary" inputMode="decimal" value={salary} onChange={(e) => setSalary(e.target.value)} className="max-sm:h-11" />{err("salary")}</div>
            <div><Label htmlFor="pl-cur" className="mb-1.5 block">Currency</Label><Input id="pl-cur" value={currency} onChange={(e) => setCurrency(e.target.value)} maxLength={3} placeholder="EUR" className="uppercase max-sm:h-11" />{err("currency")}</div>
          </div>
          <div>
            <Label htmlFor="pl-fee" className="mb-1.5 block">Fee</Label>
            <Input id="pl-fee" inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} placeholder={fromTerms != null ? String(fromTerms) : "Type the fee"} className="max-sm:h-11" />
            {err("fee") ?? <p className="mt-1 text-xs text-muted-foreground">{fee.trim() ? "Your amount is used." : fromTerms != null ? `From the client's terms: ${amountText(fromTerms, currency.toUpperCase() || null)}. Type to change it.` : "Add a salary to work it out, or type it."}</p>}
          </div>
          <div>
            <Label htmlFor="pl-gend" className="mb-1.5 block">Guarantee ends</Label>
            <Input id="pl-gend" type="date" value={gEnd} onChange={(e) => setGEnd(e.target.value)} className="max-sm:h-11" />
            {err("gEnd") ?? <p className="mt-1 text-xs text-muted-foreground">{gEnd ? "Your date is used." : autoEnd ? `From the client's terms: ${autoEnd}.` : existing?.guarantee_end ? `Now ${existing.guarantee_end}.` : "No guarantee in the client's terms."}</p>}
          </div>
          <div>
            <Label htmlFor="pl-inv" className="mb-1.5 block">Invoice</Label>
            <Select value={invoice} onValueChange={(v) => setInvoice(v as InvoiceStatus)}><SelectTrigger id="pl-inv" className="max-sm:h-11"><SelectValue /></SelectTrigger><SelectContent>{(Object.keys(INVOICE_LABEL) as InvoiceStatus[]).map((k) => <SelectItem key={k} value={k}>{INVOICE_LABEL[k]}</SelectItem>)}</SelectContent></Select>
          </div>
          <div>
            <Label htmlFor="pl-rec" className="mb-1.5 block">Recruiter</Label>
            <Select value={recruiter} onValueChange={setRecruiter}><SelectTrigger id="pl-rec" className="max-sm:h-11"><SelectValue placeholder="Who gets the credit" /></SelectTrigger><SelectContent>{members.map((m) => <SelectItem key={m.user_id} value={m.user_id}>{m.user_id === me ? "You" : m.name}</SelectItem>)}</SelectContent></Select>
          </div>
          <div className="sm:col-span-2"><Label htmlFor="pl-notes" className="mb-1.5 block">Notes</Label><Textarea id="pl-notes" value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} maxLength={5000} placeholder="Purchase order number, payment terms" /></div>
          <DialogFooter className="sm:col-span-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} className="max-sm:h-11">Cancel</Button>
            <Button type="submit" disabled={save.isPending} className="max-sm:h-11">{save.isPending ? "Saving..." : existing ? "Save" : "Mark as placed"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
