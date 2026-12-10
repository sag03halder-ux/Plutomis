"use client";

import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { MemberPicker } from "@/components/members/MemberPicker";
import { PropertiesPanel } from "@/components/crm/PropertiesPanel";
import { RecordPicker } from "@/components/crm/RecordPicker";
import { TagChip } from "@/components/crm/TagChip";
import { TagPicker } from "@/components/crm/TagPicker";
import { MeetingsAndNotes } from "@/components/meeting-notes/MeetingsAndNotes";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { crmApi, type Deal, type Pipeline, type PropertyValues } from "@/lib/api/crm-api";
import { useTags, useWorkspaceRole } from "@/hooks/useCrm";
import { useWorkspaceMembers } from "@/hooks/useWorkspaceMembers";
import { deadDealRefs } from "@/lib/dead-reference";

const CURRENCIES = ["USD", "EUR", "GBP", "INR", "CAD", "AUD", "CHF", "SEK", "JPY", "AED"];

interface Props {
  /** The deal to edit, or null to create one. */
  deal: Deal | null;
  pipeline: Pipeline;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  /** Prefill for a new deal. */
  initialStageId?: string;
  initialPerson?: { id: string; name: string } | null;
  initialCompany?: { id: string; name: string } | null;
}

export function DealSheet({ deal, pipeline, open, onOpenChange, initialStageId, initialPerson, initialCompany }: Props) {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const { canWrite } = useWorkspaceRole();
  const { data: allTags = [] } = useTags();

  const [title, setTitle] = useState("");
  const [stageId, setStageId] = useState("");
  const [person, setPerson] = useState<{ id: string | null; label: string | null }>({ id: null, label: null });
  const [company, setCompany] = useState<{ id: string | null; label: string | null }>({ id: null, label: null });
  const [value, setValue] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [close, setClose] = useState("");
  const [owner, setOwner] = useState<string[]>([]);
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [props, setProps] = useState<PropertyValues>({});
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTitle(deal?.title ?? "");
    setStageId(deal?.stage_id ?? initialStageId ?? pipeline.stages.find((s) => s.kind === "open")?.id ?? pipeline.stages[0]?.id ?? "");
    setPerson(deal ? { id: deal.person_id, label: deal.person_name } : { id: initialPerson?.id ?? null, label: initialPerson?.name ?? null });
    setCompany(deal ? { id: deal.company_id, label: deal.company_name } : { id: initialCompany?.id ?? null, label: initialCompany?.name ?? null });
    setValue(deal?.value !== null && deal?.value !== undefined ? String(deal.value) : "");
    setCurrency(deal?.currency ?? "USD");
    setClose(deal?.expected_close ?? "");
    setOwner(deal?.owner_user_id ? [deal.owner_user_id] : []);
    setTagIds(deal?.tags.map((t) => t.id) ?? []);
    setProps(deal?.properties ?? {});
  }, [open, deal, pipeline, initialStageId, initialPerson, initialCompany]);

  // A person, company or owner the deal stored that no longer exists is not sent back on save (the server answers 404 "Person not
  // found", "Company not found" or "Member not found" for it, every time). The sheet says what is missing and the person chooses.
  const { data: members = [], isSuccess: membersOk } = useWorkspaceMembers();
  const gone = deadDealRefs(deal, { personId: person.id, companyId: company.id, ownerId: owner[0] ?? null }, members.map((m) => m.user_id), membersOk && members.length > 0);
  const anyGone = gone.person || gone.company || gone.owner;
  const goneNames = [gone.person && "person", gone.company && "company", gone.owner && "owner"].filter(Boolean) as string[];
  const goneText = { subject: goneNames.map((n, i) => (i === 0 ? `The ${n}` : n)).join(goneNames.length > 2 ? ", " : " and ").replace(/, ([^,]*)$/, " and $1") };

  const refresh = () => qc.invalidateQueries({ queryKey: ["crm", workspaceId] });
  const numeric = value.trim() === "" ? null : Number(value);
  const valid = title.trim().length > 0 && (numeric === null || Number.isFinite(numeric));

  const save = useMutation({
    mutationFn: async () => {
      const body = {
        title: title.trim(),
        ...(gone.person ? {} : { person_id: person.id }),
        ...(gone.company ? {} : { company_id: company.id }),
        value: numeric,
        currency,
        expected_close: close || null,
        ...(gone.owner ? {} : { owner_user_id: owner[0] ?? null }),
        tag_ids: tagIds,
      };
      if (!deal) return crmApi.createDeal({ ...body, pipeline_id: pipeline.id, stage_id: stageId, properties: props });
      let saved = await crmApi.updateDeal(deal.id, { ...body, properties: props });
      if (stageId !== deal.stage_id) saved = await crmApi.moveDeal(deal.id, { stage_id: stageId });
      return saved;
    },
    onSuccess: () => {
      refresh();
      onOpenChange(false);
      toast.success(deal ? "Deal saved" : "Deal created");
    },
    onError: (e: Error) => toast.error("Could not save the deal", { description: e.message }),
  });
  const remove = useMutation({
    mutationFn: () => crmApi.deleteDeal(deal!.id),
    onSuccess: () => { refresh(); setConfirmDelete(false); onOpenChange(false); toast.success("Deal deleted"); },
    onError: (e: Error) => toast.error("Could not delete the deal", { description: e.message }),
  });

  const selectedTags = allTags.filter((t) => tagIds.includes(t.id));

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent className="flex w-full flex-col gap-0 overflow-y-auto sm:max-w-lg">
          <SheetHeader>
            <SheetTitle>{deal ? "Deal" : "New deal"}</SheetTitle>
            <SheetDescription>{deal ? `In ${pipeline.name}` : `Added to ${pipeline.name}`}</SheetDescription>
          </SheetHeader>
          <form className="mt-4 flex-1 space-y-4" onSubmit={(e) => { e.preventDefault(); if (valid && canWrite) save.mutate(); }}>
            {anyGone && (
              <Alert className="border-amber-300 bg-amber-50" data-testid="deal-refs-gone">
                <AlertDescription className="space-y-2 text-amber-900">
                  <p>
                    <strong>{goneText.subject} of this deal {goneNames.length > 1 ? "are" : "is"} no longer available.</strong>{" "}
                    Saving leaves {goneNames.length > 1 ? "them as they are" : "it as it is"} until you choose another or clear {goneNames.length > 1 ? "them" : "it"}.
                  </p>
                  {canWrite && (
                    <div className="flex flex-wrap gap-2">
                      {gone.person && <Button type="button" variant="outline" size="sm" onClick={() => setPerson({ id: null, label: null })}>Clear person</Button>}
                      {gone.company && <Button type="button" variant="outline" size="sm" onClick={() => setCompany({ id: null, label: null })}>Clear company</Button>}
                      {gone.owner && <Button type="button" variant="outline" size="sm" onClick={() => setOwner([])}>Clear owner</Button>}
                    </div>
                  )}
                </AlertDescription>
              </Alert>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="deal-title">Title</Label>
              <Input id="deal-title" value={title} maxLength={255} onChange={(e) => setTitle(e.target.value)} placeholder="For example, Acme annual plan" disabled={!canWrite} autoFocus={!deal} />
            </div>
            <div className="space-y-1.5">
              <Label>Stage</Label>
              <Select value={stageId} onValueChange={setStageId} disabled={!canWrite}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{pipeline.stages.map((s) => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-[1fr_6.5rem] gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="deal-value">Value</Label>
                <Input id="deal-value" type="number" inputMode="decimal" min={0} value={value} onChange={(e) => setValue(e.target.value)} placeholder="0" disabled={!canWrite} />
              </div>
              <div className="space-y-1.5">
                <Label>Currency</Label>
                <Select value={currency} onValueChange={setCurrency} disabled={!canWrite}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{(CURRENCIES.includes(currency) ? CURRENCIES : [currency, ...CURRENCIES]).map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="deal-close">Expected close</Label>
              <Input id="deal-close" type="date" value={close} onChange={(e) => setClose(e.target.value)} disabled={!canWrite} />
            </div>
            <div className="space-y-1.5"><Label>Person</Label><RecordPicker kind="person" value={person.id} label={gone.person ? "Person no longer available" : person.label} onChange={(id, label) => setPerson({ id, label })} disabled={!canWrite} /></div>
            <div className="space-y-1.5"><Label>Company</Label><RecordPicker kind="company" value={company.id} label={gone.company ? "Company no longer available" : company.label} onChange={(id, label) => setCompany({ id, label })} disabled={!canWrite} /></div>
            <div className="space-y-1.5"><Label>Owner</Label><MemberPicker value={owner} onChange={setOwner} placeholder={gone.owner ? "Owner left the workspace" : "Unassigned"} disabled={!canWrite} /></div>
            <div className="space-y-1.5">
              <Label>Tags</Label>
              <div className="flex flex-wrap items-center gap-1.5">
                {selectedTags.map((t) => <TagChip key={t.id} tag={t} onRemove={canWrite ? () => setTagIds(tagIds.filter((x) => x !== t.id)) : undefined} />)}
                {canWrite && <TagPicker value={tagIds} onChange={setTagIds}><Button type="button" variant="ghost" size="sm" className="h-6 px-2 text-xs">{tagIds.length ? "Edit" : "Add tag"}</Button></TagPicker>}
              </div>
            </div>
            <div className="space-y-2 border-t pt-4">
              <h3 className="text-sm font-medium">Properties</h3>
              <PropertiesPanel objectType="deal" values={props} readOnly={!canWrite} onChange={(id, v) => setProps((p) => ({ ...p, [id]: v }))} />
            </div>
            {deal && deal.person_id && deal.person_name !== null && (
              <div className="space-y-2 border-t pt-4" data-testid="deal-meetings">
                <h3 className="text-sm font-medium">Meetings and notes</h3>
                <p className="text-xs text-muted-foreground">Calls with {deal.person_name ?? "this person"}, from the person's record.</p>
                <MeetingsAndNotes personId={deal.person_id} dealId={deal.id} canWrite={canWrite} />
              </div>
            )}
            {deal?.status === "lost" && deal.lost_reason && <p className="text-sm text-muted-foreground">Lost: {deal.lost_reason}</p>}
          </form>
          <SheetFooter className="mt-6 gap-2 sm:justify-between">
            {deal && canWrite ? (
              <Button type="button" variant="ghost" className="text-red-600 hover:text-red-600 dark:text-red-400" onClick={() => setConfirmDelete(true)}><Trash2 /> Delete</Button>
            ) : <span />}
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
              {canWrite && <Button type="button" disabled={!valid || save.isPending} onClick={() => save.mutate()}>{save.isPending && <Loader2 className="animate-spin" />}{deal ? "Save" : "Create deal"}</Button>}
            </div>
          </SheetFooter>
        </SheetContent>
      </Sheet>
      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this deal?</AlertDialogTitle>
            <AlertDialogDescription>It is removed for everyone in the workspace. This cannot be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep deal</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive hover:bg-destructive/90" onClick={() => remove.mutate()}>Delete deal</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
