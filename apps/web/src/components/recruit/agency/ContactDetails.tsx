/**
 * A candidate's email addresses and phone numbers (agency mode), in the candidate panel and the talent pool panel. One set per person: editing it here
 * changes it in every job they are in, and the primary email is the one campaign email steps send to. Each value says where it came from and when.
 * Members and up edit; viewers read. "Remove contact details" (the person's owner or a workspace admin) clears them everywhere and is logged.
 * The client's shortlist page never shows any of this.
 */
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Mail, Pencil, Phone, Plus, ShieldOff, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog, Tag } from "@/components/ds";
import { timeAgo } from "@/components/crm/crm-format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { agencyApi, type ContactEntry, type ContactOwner, type ContactSource, type Contacts } from "@/lib/api/recruit-agency-api";
import { cn } from "@/lib/utils";
import { useMemberNames } from "./agency-hooks";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE = /^\+?[0-9 ()./-]+$/;
export const emailProblem = (v: string) => (EMAIL.test(v.trim()) ? null : "Check this email address");
export const phoneProblem = (v: string) => {
  const t = v.trim();
  const digits = t.replace(/\D/g, "").length;
  return PHONE.test(t) && digits >= 6 && digits <= 20 ? null : "Use digits, spaces and + ( ) - only";
};

export function sourceText(e: ContactEntry, nameOf: (id: string | null) => string): string {
  const when = e.at ? `, ${timeAgo(e.at)}` : "";
  const words: Record<ContactSource, string> = {
    manual: e.by ? `Typed by ${nameOf(e.by)}` : "Typed by hand",
    linkedin: "From LinkedIn",
    csv: "From an import",
    reply: "Confirmed by the candidate in a reply",
  };
  return `${words[e.source] ?? "Added"}${when}`;
}

type Row = { value: string; primary: boolean };
const rowsOf = (list: ContactEntry[]): Row[] => list.map((e) => ({ value: e.value, primary: e.primary }));

function Editor({ label, kind, rows, onChange, max }: { label: string; kind: "email" | "phone"; rows: Row[]; onChange: (r: Row[]) => void; max: number }) {
  const problem = kind === "email" ? emailProblem : phoneProblem;
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1 text-xs font-medium text-muted-foreground">{label}</legend>
      {rows.map((r, i) => (
        <div key={i} className="space-y-1">
          <div className="flex items-center gap-2">
            <Input
              value={r.value}
              onChange={(e) => onChange(rows.map((x, k) => (k === i ? { ...x, value: e.target.value } : x)))}
              type={kind === "email" ? "email" : "tel"}
              inputMode={kind === "email" ? "email" : "tel"}
              aria-label={`${kind === "email" ? "Email" : "Phone"} ${i + 1}`}
              aria-invalid={!!(r.value.trim() && problem(r.value))}
              className="h-9 min-w-0 flex-1 max-sm:h-11"
              maxLength={kind === "email" ? 254 : 40}
            />
            {rows.length > 1 && (
              <label className="flex shrink-0 items-center gap-1 text-xs">
                <input type="radio" name={`primary-${kind}`} checked={r.primary} onChange={() => onChange(rows.map((x, k) => ({ ...x, primary: k === i })))} className="size-4 accent-primary" />
                Primary
              </label>
            )}
            <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${kind} ${i + 1}`} onClick={() => onChange(rows.filter((_, k) => k !== i))} className="size-9 shrink-0 max-sm:size-11"><Trash2 className="size-4" aria-hidden /></Button>
          </div>
          {r.value.trim() && problem(r.value) && <p className="text-xs text-danger-fg" role="alert">{problem(r.value)}</p>}
        </div>
      ))}
      {rows.length < max && (
        <Button type="button" size="sm" variant="ghost" onClick={() => onChange([...rows, { value: "", primary: rows.length === 0 }])} className="h-8 px-2 max-sm:h-11"><Plus aria-hidden /> Add {kind === "email" ? "an email" : "a phone number"}</Button>
      )}
    </fieldset>
  );
}

function List({ icon: Icon, list, empty, nameOf }: { icon: typeof Mail; list: ContactEntry[]; empty: string; nameOf: (id: string | null) => string }) {
  if (!list.length) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <ul className="space-y-2">
      {list.map((e) => (
        <li key={e.value} className="flex items-start gap-2 text-sm">
          <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0">
            <span className="flex flex-wrap items-center gap-1.5">
              {Icon === Mail ? <a href={`mailto:${e.value}`} className="break-all hover:underline">{e.value}</a> : <a href={`tel:${e.value.replace(/[^\d+]/g, "")}`} className="hover:underline">{e.value}</a>}
              {e.primary && list.length > 1 && <Tag>Primary</Tag>}
            </span>
            <span className="block text-xs text-muted-foreground">{sourceText(e, nameOf)}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

export function ContactDetails({ owner, className }: { owner: ContactOwner; className?: string }) {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const { nameOf } = useMemberNames();
  const key = ["recruit", workspaceId, "contacts", owner.kind, owner.id];
  const q = useQuery({ queryKey: key, queryFn: ({ signal }) => agencyApi.contacts(owner, signal), enabled: !!workspaceId, retry: false });
  const [editing, setEditing] = useState(false);
  const [emails, setEmails] = useState<Row[]>([]);
  const [phones, setPhones] = useState<Row[]>([]);
  const [confirm, setConfirm] = useState(false);
  useEffect(() => { if (q.data && !editing) { setEmails(rowsOf(q.data.emails)); setPhones(rowsOf(q.data.phones)); } }, [q.data, editing]);
  const done = (c: Contacts, msg: string, description?: string) => {
    qc.setQueryData(key, c);
    void qc.invalidateQueries({ queryKey: ["recruit", workspaceId, "contacts"] });
    toast.success(msg, { description });
  };
  const save = useMutation({
    mutationFn: () => agencyApi.setContacts(owner, { emails: emails.filter((r) => r.value.trim()).map((r) => ({ value: r.value.trim(), primary: r.primary })), phones: phones.filter((r) => r.value.trim()).map((r) => ({ value: r.value.trim(), primary: r.primary })) }),
    onSuccess: (c) => { setEditing(false); done(c, "Contact details saved", c.leads ? "The primary email is now on this person's job lists, so email steps reach it." : undefined); },
    onError: (e: Error) => toast.error("Could not save the contact details", { description: e.message }),
  });
  const remove = useMutation({
    mutationFn: () => agencyApi.removeContacts(owner),
    onSuccess: (c) => done(c, "Contact details removed", "Removed everywhere in this workspace. This is logged."),
    onError: (e: Error) => toast.error("Could not remove the contact details", { description: e.message }),
  });
  const invalid = [...emails.filter((r) => r.value.trim() && emailProblem(r.value)), ...phones.filter((r) => r.value.trim() && phoneProblem(r.value))].length > 0;

  return (
    <section className={cn("space-y-3 border-t px-6 py-4", className)} data-testid="contact-details" aria-labelledby={`contacts-${owner.id}`}>
      <div className="flex items-center justify-between gap-2">
        <h3 id={`contacts-${owner.id}`} className="text-sm font-semibold">Contact details</h3>
        {q.data?.can_edit && !editing && <Button size="sm" variant="ghost" onClick={() => setEditing(true)} className="h-8 px-2 max-sm:h-11"><Pencil aria-hidden /> {q.data.emails.length || q.data.phones.length ? "Edit" : "Add"}</Button>}
      </div>
      {q.isLoading ? (
        <div className="space-y-2" aria-busy="true" aria-label="Loading contact details"><Skeleton className="h-4 w-2/3" /><Skeleton className="h-4 w-1/2" /></div>
      ) : q.isError || !q.data ? (
        <p className="text-sm text-muted-foreground">Could not load the contact details.</p>
      ) : editing ? (
        <form className="space-y-3" noValidate onSubmit={(e) => { e.preventDefault(); if (!invalid) save.mutate(); }}>
          <Editor label="Email" kind="email" rows={emails} onChange={setEmails} max={5} />
          <Editor label="Phone" kind="phone" rows={phones} onChange={setPhones} max={3} />
          <p className="text-xs text-muted-foreground">One set for this person: it changes in every job they are in. The primary email is the one email steps send to. Clients never see these.</p>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={invalid || save.isPending} className="max-sm:h-11">Save</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)} className="max-sm:h-11">Cancel</Button>
          </div>
        </form>
      ) : (
        <>
          <List icon={Mail} list={q.data.emails} empty="No email yet." nameOf={nameOf} />
          <List icon={Phone} list={q.data.phones} empty="No phone number yet." nameOf={nameOf} />
          {q.data.removed && <p className="text-xs text-muted-foreground">Contact details were removed by {nameOf(q.data.removed.by)}, {timeAgo(q.data.removed.at)}. LinkedIn will not fill them again.</p>}
          {q.data.can_remove && (q.data.emails.length > 0 || q.data.phones.length > 0) && (
            <Button size="sm" variant="ghost" className="h-8 px-2 text-danger-fg max-sm:h-11" onClick={() => setConfirm(true)}><ShieldOff aria-hidden /> Remove contact details</Button>
          )}
        </>
      )}
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title="Remove this person's contact details?"
        description="Their email addresses and phone numbers are deleted everywhere in this workspace, including on every list they are on, so no email step can reach them. Nothing else about them changes. This is logged with your name."
        confirmLabel="Remove contact details"
        destructive
        onConfirm={() => remove.mutateAsync().then(() => setConfirm(false))}
      />
    </section>
  );
}
