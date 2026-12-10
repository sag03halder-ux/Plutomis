"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Bookmark, ChevronDown, Lock, Plus, Users } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { crmApi, type CrmObjectType, type ListFilters, type ListSort, type SavedView } from "@/lib/api/crm-api";
import { queryKeys } from "@/lib/query";
import { useViews, useWorkspaceRole } from "@/hooks/useCrm";

interface Props {
  kind: Exclude<CrmObjectType, "deal">;
  activeViewId: string | null;
  onSelect: (view: SavedView | null) => void;
  /** What "save" stores: the current filters, columns and sort. */
  current: { filters: ListFilters; columns: string[]; sort: ListSort };
  dirty: boolean;
}

/** Sentinel for the unsaved default view in the radio group. */
const ALL = "__all__";

/** The saved views of a list, as a compact menu next to the Columns picker. Selecting one loads its filters, columns and sort. */
export function SavedViewsMenu({ kind, activeViewId, onSelect, current, dirty }: Props) {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const { data: views, isLoading, isError } = useViews(kind);
  const { canWrite } = useWorkspaceRole();
  const [saveOpen, setSaveOpen] = useState(false);
  const [name, setName] = useState("");
  const [visibility, setVisibility] = useState<"workspace" | "private">("workspace");
  const active = views?.find((v) => v.id === activeViewId) ?? null;

  const refresh = () => qc.invalidateQueries({ queryKey: queryKeys.crm.views(workspaceId, kind) });
  const create = useMutation({
    mutationFn: () => crmApi.createView({ object_type: kind, name: name.trim(), visibility, filters: current.filters, columns: current.columns, sort: current.sort }),
    onSuccess: (v) => {
      refresh();
      setSaveOpen(false);
      setName("");
      onSelect(v);
      toast.success("View saved");
    },
    onError: (e: Error) => toast.error("Could not save the view", { description: e.message }),
  });
  const update = useMutation({
    mutationFn: (id: string) => crmApi.updateView(id, { filters: current.filters, columns: current.columns, sort: current.sort }),
    onSuccess: () => { refresh(); toast.success("View updated"); },
    onError: (e: Error) => toast.error("Could not update the view", { description: e.message }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => crmApi.deleteView(id),
    onSuccess: (_d, id) => { refresh(); if (id === activeViewId) onSelect(null); toast.success("View deleted"); },
    onError: (e: Error) => toast.error("Could not delete the view", { description: e.message }),
  });

  const allLabel = kind === "person" ? "All people" : "All companies";
  const editable = !!active && active.editable;

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="sm" className="h-9 max-w-[14rem]" aria-label={active ? `Saved views, ${active.name} selected` : "Saved views"}>
            {active?.visibility === "private" ? <Lock /> : <Bookmark />}
            <span className="truncate">{active ? active.name : "Views"}</span>
            {active && dirty && <span className="size-1.5 shrink-0 rounded-full bg-primary" title="Filters changed since this view was saved" aria-hidden="true" />}
            <ChevronDown className="opacity-60" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-h-96 w-64 overflow-y-auto">
          <DropdownMenuLabel className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Saved views</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={activeViewId ?? ALL} onValueChange={(id) => onSelect(id === ALL ? null : views?.find((v) => v.id === id) ?? null)}>
            <DropdownMenuRadioItem value={ALL}>
              <Users className="mr-2 size-4 shrink-0 text-muted-foreground" />
              {allLabel}
            </DropdownMenuRadioItem>
            {views?.map((v) => (
              <DropdownMenuRadioItem key={v.id} value={v.id}>
                {v.visibility === "private" ? <Lock className="mr-2 size-4 shrink-0 text-muted-foreground" /> : <Bookmark className="mr-2 size-4 shrink-0 text-muted-foreground" />}
                <span className="truncate">{v.name}</span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          {isLoading && (
            <div className="space-y-1.5 px-2 py-1.5">
              <Skeleton className="h-5 w-full" />
              <Skeleton className="h-5 w-4/5" />
            </div>
          )}
          {isError && <p className="px-2 py-1.5 text-xs text-muted-foreground">Could not load views.</p>}
          {views && views.length === 0 && <p className="px-2 py-1.5 text-xs text-muted-foreground">Save the filters you use often as a view.</p>}
          {active && dirty && canWrite && active.editable && <p className="px-2 py-1.5 text-xs text-muted-foreground">Filters changed since this view was saved.</p>}
          {canWrite && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => setSaveOpen(true)}>
                <Plus /> Save current filters as a view
              </DropdownMenuItem>
              {editable && (
                <>
                  <DropdownMenuItem disabled={!dirty} onSelect={() => update.mutate(active!.id)}>
                    <span className="truncate">Update &ldquo;{active!.name}&rdquo; with current filters</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem className="text-red-600 focus:text-red-600 dark:text-red-400" onSelect={() => remove.mutate(active!.id)}>
                    <span className="truncate">Delete &ldquo;{active!.name}&rdquo;</span>
                  </DropdownMenuItem>
                </>
              )}
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={saveOpen} onOpenChange={setSaveOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Save view</DialogTitle>
            <DialogDescription>Keeps the current filters, columns and sort so you can come back to them.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="view-name">Name</Label>
              <Input id="view-name" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} placeholder="For example, Warm leads at SaaS companies" />
            </div>
            <div className="space-y-1.5">
              <Label>Who can see it</Label>
              <Select value={visibility} onValueChange={(v) => setVisibility(v as "workspace" | "private")}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="workspace">Everyone in the workspace</SelectItem>
                  <SelectItem value="private">Only me</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSaveOpen(false)}>Cancel</Button>
            <Button disabled={!name.trim() || create.isPending} onClick={() => create.mutate()}>Save view</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
