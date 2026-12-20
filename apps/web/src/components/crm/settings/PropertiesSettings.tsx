"use client";

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Loader2, Pencil, Plus, SlidersHorizontal, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ChipInput } from "@/components/content-automation/ChipInput";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { crmApi, type CrmObjectType, type PropertyDataType, type PropertyDefinition } from "@/lib/api/crm-api";
import { queryKeys } from "@/lib/query";
import { cn } from "@/lib/utils";

const MAX_PER_TYPE = 50;
const OBJECTS: { value: CrmObjectType; label: string }[] = [
  { value: "person", label: "People" },
  { value: "company", label: "Companies" },
  { value: "deal", label: "Deals" },
];
const TYPE_LABELS: Record<PropertyDataType, string> = {
  text: "Text", number: "Number", boolean: "Yes or no", date: "Date", select: "Single select", multi_select: "Multi select", link: "Link", user: "Team member",
};

export function PropertiesSettings() {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const [objectType, setObjectType] = useState<CrmObjectType>("person");
  const [editing, setEditing] = useState<PropertyDefinition | "new" | null>(null);
  const [deleting, setDeleting] = useState<PropertyDefinition | null>(null);

  const defs = useQuery({
    queryKey: queryKeys.crm.properties(workspaceId, objectType),
    queryFn: ({ signal }) => crmApi.listProperties(objectType, signal),
    enabled: !!workspaceId,
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ["crm", workspaceId, "properties"] });
  const remove = useMutation({
    mutationFn: (id: string) => crmApi.deleteProperty(id),
    onSuccess: () => { refresh(); setDeleting(null); toast.success("Property deleted"); },
    onError: (e: Error) => toast.error("Could not delete the property", { description: e.message }),
  });
  const count = defs.data?.length ?? 0;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="tablist" aria-label="Object type" className="flex gap-1">
          {OBJECTS.map((o) => (
            <button key={o.value} type="button" role="tab" aria-selected={objectType === o.value} onClick={() => setObjectType(o.value)}
              className={cn("rounded-full px-3 py-1.5 text-sm font-medium transition-colors", objectType === o.value ? "bg-foreground text-background" : "text-muted-foreground hover:bg-muted hover:text-foreground")}>
              {o.label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-3">
          <span className="text-sm text-muted-foreground tabular-nums">{count} of {MAX_PER_TYPE}</span>
          <Button onClick={() => setEditing("new")} disabled={count >= MAX_PER_TYPE}><Plus /> Add property</Button>
        </div>
      </div>

      {defs.isLoading ? (
        <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-12 w-full rounded-lg" />)}</div>
      ) : defs.isError ? (
        <div className="flex items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
          <span className="flex items-center gap-2"><AlertCircle className="size-4" /> {(defs.error as Error).message}</span>
          <Button variant="outline" size="sm" onClick={() => defs.refetch()}>Retry</Button>
        </div>
      ) : count === 0 ? (
        <Empty className="rounded-xl border border-dashed py-14">
          <EmptyHeader>
            <EmptyMedia variant="icon"><SlidersHorizontal /></EmptyMedia>
            <EmptyTitle>No custom properties yet</EmptyTitle>
            <EmptyDescription>Add the fields your team wants on {OBJECTS.find((o) => o.value === objectType)!.label.toLowerCase()}, such as a fit score, a segment or a renewal date.</EmptyDescription>
          </EmptyHeader>
          <EmptyContent><Button onClick={() => setEditing("new")}><Plus /> Add a property</Button></EmptyContent>
        </Empty>
      ) : (
        <div className="overflow-hidden rounded-xl border bg-card">
          <Table>
            <TableHeader><TableRow className="hover:bg-transparent"><TableHead>Label</TableHead><TableHead>Type</TableHead><TableHead>Options</TableHead><TableHead className="w-24"><span className="sr-only">Actions</span></TableHead></TableRow></TableHeader>
            <TableBody>
              {defs.data!.map((d) => (
                <TableRow key={d.id}>
                  <TableCell className="font-medium">{d.label}{d.agent_writable && <Badge variant="outline" className="ml-2 font-normal">Agent can edit</Badge>}</TableCell>
                  <TableCell className="text-muted-foreground">{TYPE_LABELS[d.data_type]}</TableCell>
                  <TableCell className="max-w-[18rem] truncate text-muted-foreground">{d.options.map((o) => o.label).join(", ")}</TableCell>
                  <TableCell>
                    <div className="flex justify-end gap-1">
                      <Button variant="ghost" size="icon" className="size-8" aria-label={`Edit ${d.label}`} onClick={() => setEditing(d)}><Pencil /></Button>
                      <Button variant="ghost" size="icon" className="size-8" aria-label={`Delete ${d.label}`} onClick={() => setDeleting(d)}><Trash2 /></Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {editing && <PropertyDialog objectType={objectType} def={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={refresh} />}

      <AlertDialog open={!!deleting} onOpenChange={(o) => { if (!o) setDeleting(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete "{deleting?.label}"?</AlertDialogTitle>
            <AlertDialogDescription>Every value stored in this property is deleted with it, and saved views that filter on it stop matching. This cannot be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep property</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive hover:bg-destructive/90" onClick={() => deleting && remove.mutate(deleting.id)}>Delete property</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function PropertyDialog({ objectType, def, onClose, onSaved }: { objectType: CrmObjectType; def: PropertyDefinition | null; onClose: () => void; onSaved: () => void }) {
  const [label, setLabel] = useState(def?.label ?? "");
  const [dataType, setDataType] = useState<PropertyDataType>(def?.data_type ?? "text");
  const [options, setOptions] = useState<string[]>(def?.options.map((o) => o.label) ?? []);
  const [agent, setAgent] = useState(def?.agent_writable ?? false);
  const [error, setError] = useState<string | null>(null);
  const hasOptions = dataType === "select" || dataType === "multi_select";
  useEffect(() => setError(null), [label, options]);

  const save = useMutation({
    mutationFn: async () => {
      if (!def) {
        return crmApi.createProperty({ object_type: objectType, label: label.trim(), data_type: dataType, options: hasOptions ? options.map((o) => ({ label: o })) : undefined, agent_writable: agent });
      }
      // keep the ids of options that were only renamed in place; new labels become new options
      const kept = def.options.map((o) => ({ id: o.id, label: o.label, color: o.color }));
      const next = options.map((lbl) => {
        const existing = kept.find((k) => k.label.toLowerCase() === lbl.toLowerCase());
        return existing ? { id: existing.id, label: lbl, color: existing.color } : { label: lbl };
      });
      return crmApi.updateProperty(def.id, { label: label.trim(), agent_writable: agent, ...(hasOptions ? { options: next } : {}) });
    },
    onSuccess: () => { onSaved(); onClose(); toast.success(def ? "Property saved" : "Property added"); },
    onError: (e: Error) => setError(e.message),
  });

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{def ? "Edit property" : "Add a property"}</DialogTitle>
          <DialogDescription>Properties appear on every record of this type and can be used as columns and filters.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="prop-label">Label</Label>
            <Input id="prop-label" value={label} maxLength={100} onChange={(e) => setLabel(e.target.value)} placeholder="For example, Fit score" autoFocus />
          </div>
          <div className="space-y-1.5">
            <Label>Type</Label>
            <Select value={dataType} onValueChange={(v) => setDataType(v as PropertyDataType)} disabled={!!def}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{(Object.keys(TYPE_LABELS) as PropertyDataType[]).map((t) => <SelectItem key={t} value={t}>{TYPE_LABELS[t]}</SelectItem>)}</SelectContent>
            </Select>
            {def && <p className="text-xs text-muted-foreground">The type cannot be changed after the property is created.</p>}
          </div>
          {hasOptions && (
            <div className="space-y-1.5">
              <Label>Options</Label>
              <ChipInput values={options} onChange={setOptions} placeholder="Type an option and press Enter" max={100} maxLength={100} ariaLabel="Options" />
            </div>
          )}
          <label className="flex items-center justify-between gap-3 rounded-lg border p-3">
            <span className="text-sm"><span className="block font-medium">Let Pluto fill this in</span><span className="text-xs text-muted-foreground">Pluto may write values here when you ask it to.</span></span>
            <Switch checked={agent} onCheckedChange={setAgent} />
          </label>
          <p className="text-xs text-muted-foreground">Properties cannot hold sensitive personal details such as health, religion, politics, family, sexual orientation or ethnicity.</p>
          {error && <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!label.trim() || (hasOptions && options.length === 0) || save.isPending} onClick={() => save.mutate()}>{save.isPending && <Loader2 className="animate-spin" />}{def ? "Save" : "Add property"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
