/**
 * A client's form, in a dialog: the company, fee terms (a percentage of the first year's salary or a fixed fee), the guarantee, contacts and notes.
 * While the name or website is typed, clients that look the same are named with their owner (a warning: saving still works).
 */
import { useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { InlineNotice } from "@/components/campaigns/targeting";
import { timeAgo } from "@/components/crm/crm-format";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { agencyApi, type Client, type ClientInput, type ClientStatus, type Contact, type FeeType, type SimilarClient } from "@/lib/api/recruit-agency-api";
import { CLIENT_STATUS_LABEL } from "@/lib/recruit-agency";
import { useMemberNames, useSaveClient } from "./agency-hooks";

interface State { name: string; website: string; status: ClientStatus; fee_type: FeeType | "none"; fee_percent: string; fee_fixed: string; fee_currency: string; guarantee_days: string; notes: string; contacts: Contact[]; linkedin_company_id: string }

const stateOf = (c?: Partial<Client> | null): State => ({
  name: c?.name ?? "",
  website: c?.website ?? "",
  status: c?.status ?? "active",
  fee_type: c?.fee?.type ?? "none",
  fee_percent: c?.fee?.percent != null ? String(c.fee.percent) : "",
  fee_fixed: c?.fee?.fixed != null ? String(c.fee.fixed) : "",
  fee_currency: c?.fee?.currency ?? "",
  guarantee_days: c?.guarantee_days != null ? String(c.guarantee_days) : "",
  notes: c?.notes ?? "",
  contacts: c?.contacts ?? [],
  linkedin_company_id: c?.linkedin_company_id ?? "",
});

export function problemsOf(s: State): Partial<Record<keyof State, string>> {
  const p: Partial<Record<keyof State, string>> = {};
  if (!s.name.trim()) p.name = "Give the client a name";
  if (s.fee_type === "percent" && !(Number(s.fee_percent) > 0 && Number(s.fee_percent) <= 100)) p.fee_percent = "A percentage from 0.1 to 100";
  if (s.fee_type === "fixed" && !(/^\d{1,10}(\.\d{1,2})?$/.test(s.fee_fixed.trim()))) p.fee_fixed = "An amount, digits only";
  if (s.fee_currency.trim() && !/^[A-Za-z]{3}$/.test(s.fee_currency.trim())) p.fee_currency = "Three letters, like EUR or INR";
  if (s.guarantee_days.trim() && !(/^\d{1,3}$/.test(s.guarantee_days.trim()) && Number(s.guarantee_days) <= 730)) p.guarantee_days = "Days, from 0 to 730";
  s.contacts.forEach((c, i) => { if (c.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email)) p.contacts = `Check the email of contact ${i + 1}`; });
  return p;
}

export function bodyOf(s: State): ClientInput {
  const n = (v: string) => (v.trim() === "" ? null : Number(v));
  return {
    name: s.name.trim(),
    website: s.website.trim() || null,
    status: s.status,
    fee_type: s.fee_type === "none" ? null : s.fee_type,
    fee_percent: s.fee_type === "percent" ? n(s.fee_percent) : null,
    fee_fixed: s.fee_type === "fixed" ? n(s.fee_fixed) : null,
    fee_currency: s.fee_currency.trim() ? s.fee_currency.trim().toUpperCase() : null,
    guarantee_days: n(s.guarantee_days),
    notes: s.notes.trim() || null,
    contacts: s.contacts.filter((c) => c.name.trim()).map((c) => ({ name: c.name.trim(), title: c.title?.trim() || null, email: c.email?.trim() || null, phone: c.phone?.trim() || null })),
    ...(s.linkedin_company_id ? { linkedin_company_id: s.linkedin_company_id } : {}),
  };
}

function Field({ id, label, error, hint, children, className }: { id: string; label: string; error?: string; hint?: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={className}>
      <Label htmlFor={id} className="mb-1.5 block">{label}</Label>
      {children}
      {error ? <p className="mt-1 text-xs text-danger-fg" role="alert">{error}</p> : hint ? <p className="mt-1 text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

/** Clients that look the same as what is typed (asked 400 ms after the last key). */
function useSimilar(name: string, website: string, exclude?: string) {
  const [similar, setSimilar] = useState<SimilarClient[]>([]);
  useEffect(() => {
    if (name.trim().length < 2 && !website.trim()) { setSimilar([]); return; }
    const ac = new AbortController();
    const t = setTimeout(() => {
      agencyApi.checkClient({ name: name.trim() || undefined, website: website.trim() || undefined, exclude }, ac.signal).then((r) => setSimilar(r.similar)).catch(() => setSimilar([]));
    }, 400);
    return () => { clearTimeout(t); ac.abort(); };
  }, [name, website, exclude]);
  return similar;
}

export function ClientFormDialog({ open, onOpenChange, client, initial, onSaved }: { open: boolean; onOpenChange: (o: boolean) => void; client?: Client | null; initial?: Partial<Client>; onSaved?: (c: Client) => void }) {
  const [s, setS] = useState<State>(() => stateOf(client ?? initial ?? null));
  const [tried, setTried] = useState(false);
  const save = useSaveClient();
  const { nameOf } = useMemberNames();
  // the form starts again each time it opens (not on every render: `initial` may be a new object each time)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (open) { setS(stateOf(client ?? initial ?? null)); setTried(false); } }, [open, client?.id, client?.updated_at]);
  const set = <K extends keyof State>(k: K, v: State[K]) => setS((x) => ({ ...x, [k]: v }));
  const problems = problemsOf(s);
  const show = (k: keyof State) => (tried || k !== "name" ? problems[k] : undefined);
  const similar = useSimilar(open ? s.name : "", open ? s.website : "", client?.id);
  const setContact = (i: number, k: keyof Contact, v: string) => set("contacts", s.contacts.map((c, j) => (j === i ? { ...c, [k]: v } : c)));

  const submit = () => {
    setTried(true);
    if (Object.keys(problems).length) return;
    save.mutate({ id: client?.id, body: bodyOf(s) }, { onSuccess: (r) => { onOpenChange(false); onSaved?.(r.client); } });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{client ? `Edit ${client.name}` : "New client"}</DialogTitle>
          <DialogDescription>The company you recruit for. Fee terms work out each placement's fee for you.</DialogDescription>
        </DialogHeader>
        <form className="space-y-5" noValidate onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="cl-name" label="Company name" error={show("name")} className="sm:col-span-2">
              <Input id="cl-name" value={s.name} onChange={(e) => set("name", e.target.value)} maxLength={200} autoFocus placeholder="Acme" className="max-sm:h-11" />
            </Field>
            <Field id="cl-web" label="Website" hint="Used to spot the same company added twice.">
              <Input id="cl-web" value={s.website} onChange={(e) => set("website", e.target.value)} maxLength={500} placeholder="acme.com" className="max-sm:h-11" />
            </Field>
            <Field id="cl-status" label="Status">
              <Select value={s.status} onValueChange={(v) => set("status", v as ClientStatus)}>
                <SelectTrigger id="cl-status" className="max-sm:h-11"><SelectValue /></SelectTrigger>
                <SelectContent>{(Object.keys(CLIENT_STATUS_LABEL) as ClientStatus[]).map((k) => <SelectItem key={k} value={k}>{CLIENT_STATUS_LABEL[k]}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
          </div>
          {similar.length > 0 && (
            <InlineNotice tone="warning" title="This client may already exist">
              {similar.map((x) => `${x.name} (${nameOf(x.owner_id)}${x.last_touched_at ? `, last touched ${timeAgo(x.last_touched_at)}` : ""})`).join("; ")}. You can still save; talk to the owner first.
            </InlineNotice>
          )}
          <fieldset className="space-y-3 rounded-lg border p-4">
            <legend className="px-1 text-sm font-medium">Fee terms</legend>
            <div className="grid gap-4 sm:grid-cols-4">
              <Field id="cl-fee-type" label="Fee" className="sm:col-span-2">
                <Select value={s.fee_type} onValueChange={(v) => set("fee_type", v as State["fee_type"])}>
                  <SelectTrigger id="cl-fee-type" className="max-sm:h-11"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="percent">Percentage of first year salary</SelectItem>
                    <SelectItem value="fixed">Fixed fee per placement</SelectItem>
                    <SelectItem value="none">Not agreed yet</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
              {s.fee_type === "percent" && (
                <Field id="cl-pct" label="Percent" error={show("fee_percent")}>
                  <Input id="cl-pct" inputMode="decimal" value={s.fee_percent} onChange={(e) => set("fee_percent", e.target.value)} placeholder="20" className="max-sm:h-11" />
                </Field>
              )}
              {s.fee_type === "fixed" && (
                <Field id="cl-fixed" label="Amount" error={show("fee_fixed")}>
                  <Input id="cl-fixed" inputMode="decimal" value={s.fee_fixed} onChange={(e) => set("fee_fixed", e.target.value)} placeholder="15000" className="max-sm:h-11" />
                </Field>
              )}
              <Field id="cl-cur" label="Currency" error={show("fee_currency")}>
                <Input id="cl-cur" value={s.fee_currency} onChange={(e) => set("fee_currency", e.target.value)} maxLength={3} placeholder="EUR" className="uppercase max-sm:h-11" />
              </Field>
              <Field id="cl-guar" label="Guarantee (days)" error={show("guarantee_days")} hint="If the hire leaves within this time, you replace or refund." className="sm:col-span-2">
                <Input id="cl-guar" inputMode="numeric" value={s.guarantee_days} onChange={(e) => set("guarantee_days", e.target.value)} placeholder="90" className="max-sm:h-11" />
              </Field>
            </div>
          </fieldset>
          <fieldset className="space-y-3 rounded-lg border p-4">
            <legend className="px-1 text-sm font-medium">Contacts</legend>
            {s.contacts.length === 0 && <p className="text-sm text-muted-foreground">The people you work with at this client: hiring managers, talent team.</p>}
            {s.contacts.map((c, i) => (
              <div key={i} className="grid gap-2 rounded-md bg-muted/40 p-3 sm:grid-cols-[1fr_1fr_1fr_1fr_auto]">
                <Input aria-label={`Contact ${i + 1} name`} value={c.name} onChange={(e) => setContact(i, "name", e.target.value)} placeholder="Name" maxLength={120} className="max-sm:h-11" />
                <Input aria-label={`Contact ${i + 1} title`} value={c.title ?? ""} onChange={(e) => setContact(i, "title", e.target.value)} placeholder="Title" maxLength={120} className="max-sm:h-11" />
                <Input aria-label={`Contact ${i + 1} email`} type="email" value={c.email ?? ""} onChange={(e) => setContact(i, "email", e.target.value)} placeholder="Email" maxLength={200} className="max-sm:h-11" />
                <Input aria-label={`Contact ${i + 1} phone`} value={c.phone ?? ""} onChange={(e) => setContact(i, "phone", e.target.value)} placeholder="Phone" maxLength={40} className="max-sm:h-11" />
                <Button type="button" variant="ghost" size="icon" aria-label={`Remove contact ${i + 1}`} onClick={() => set("contacts", s.contacts.filter((_, j) => j !== i))} className="max-sm:size-11"><Trash2 aria-hidden /></Button>
              </div>
            ))}
            {show("contacts") && <p className="text-xs text-danger-fg" role="alert">{show("contacts")}</p>}
            {s.contacts.length < 10 && <Button type="button" variant="outline" size="sm" onClick={() => set("contacts", [...s.contacts, { name: "", title: null, email: null, phone: null }])} className="max-sm:h-11"><Plus aria-hidden /> Add contact</Button>}
          </fieldset>
          <Field id="cl-notes" label="Notes" hint="Only your team sees these.">
            <Textarea id="cl-notes" value={s.notes} onChange={(e) => set("notes", e.target.value)} rows={3} maxLength={10000} placeholder="How they like candidates presented, who signs off, payment terms" />
          </Field>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} className="max-sm:h-11">Cancel</Button>
            <Button type="submit" disabled={save.isPending} className="max-sm:h-11">{save.isPending ? "Saving..." : client ? "Save" : "Add client"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
